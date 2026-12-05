import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  assetName, candidateVersion, cleanMachine, installOlder, packCandidate, publishCandidate, read,
} from './helpers/release-machine.js';

const tasksConfig = 'src/owned-config/shipped-content/tasks-config.json';
// The candidate ships setup the older CLI does not, so its effect proves which version ran.
const markCandidate = (source) => {
  const path = join(source, tasksConfig);
  writeFileSync(path, JSON.stringify({ ...JSON.parse(read(path)), candidateMarker: candidateVersion }));
};
const candidateTasks = (machine) => JSON.parse(read(join(machine.agentDir, 'tasks-config.json')));
const latestCalls = (machine) => machine.ghCalls().filter((call) => call.endsWith('releases/latest'));
const downloads = (machine) => machine.ghCalls().filter((call) => call.startsWith('release download'));
const installedCli = (machine) => realpathSync(join(machine.prefix, 'bin', 'lemonpi'));

function snapshot(directory) {
  const files = {};
  const walk = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) walk(child);
      else files[child] = readFileSync(child, 'utf8');
    }
  };
  try {
    walk(directory);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return files;
}

function olderMachine(t, damage = markCandidate) {
  const machine = cleanMachine(t);
  installOlder(machine);
  const asset = packCandidate(machine.root, damage);
  publishCandidate(machine, asset);
  return { machine, asset };
}

test('update installs the latest release and applies its setup once, then reconciles drift while current', (t) => {
  const { machine, asset } = olderMachine(t);

  const first = machine.freshShell('lemonpi update', { FAKE_ASSET: asset });
  assert.equal(first.status, 0, `${first.stderr}\n${first.stdout}`);
  assert.equal(machine.freshShell('lemonpi --version').stdout, `${candidateVersion}\n`);
  assert.equal(candidateTasks(machine).candidateMarker, candidateVersion);
  assert.equal(latestCalls(machine).length, 1, 'the installed CLI must not update itself again');
  assert.equal(downloads(machine).length, 1);
  assert.equal(machine.piCalls().filter((call) => call === '--version').length, 1, 'setup runs once');
  assert.equal((first.stdout.match(/lemonpi update — Pi/g) ?? []).length, 1);
  assert.match(first.stdout, /0\.1\.0 → 1\.4\.2/);

  const cli = installedCli(machine);
  const installedAt = statSync(cli).mtimeMs;
  rmSync(join(machine.agentDir, 'tasks-config.json'));
  machine.clearLogs();

  const second = machine.freshShell('lemonpi update', { FAKE_ASSET: asset });
  assert.equal(second.status, 0, `${second.stderr}\n${second.stdout}`);
  assert.match(second.stdout, /1\.4\.2 is the latest stable release/);
  assert.equal(downloads(machine).length, 0, 'a current CLI is not downloaded again');
  assert.equal(statSync(cli).mtimeMs, installedAt);
  assert.equal(machine.freshShell('lemonpi --version').stdout, `${candidateVersion}\n`);
  assert.equal(candidateTasks(machine).candidateMarker, candidateVersion);
});

const failures = [
  ['missing access', { FAKE_ACCESS_ERROR: '1' }, {}, /release metadata.*GitHub access/],
  ['no stable release', { FAKE_NO_STABLE: '1' }, {}, /release metadata/],
  ['a bare tag', { FAKE_BARE_TAG: '1' }, {}, /release metadata/],
  ['a draft', {}, { draft: true }, /No matching stable release/],
  ['a prerelease', {}, { prerelease: true }, /No matching stable release/],
  ['a non-semver tag', {}, { tag_name: 'main' }, /No matching stable release/],
  ['a missing package asset', {}, { assets: [] }, /Missing package asset/],
  ['a failed download', { FAKE_DOWNLOAD_ERROR: '1' }, {}, /download package asset/],
  ['a digest mismatch', {}, {
    assets: [{ name: assetName, state: 'uploaded', digest: `sha256:${'0'.repeat(64)}` }],
  }, /validate package/],
];

for (const [label, env, release, message] of failures) {
  test(`${label} stops update without touching the CLI or Pi setup`, (t) => {
    const { machine, asset } = olderMachine(t);
    publishCandidate(machine, asset, release);
    const cli = installedCli(machine);
    const cliBytes = read(cli);
    mkdirSync(machine.agentDir, { recursive: true });
    writeFileSync(join(machine.agentDir, 'settings.json'), '{"defaultModel":"keep me"}\n');
    const before = snapshot(machine.agentDir);

    const result = machine.freshShell('lemonpi update', { ...env, FAKE_ASSET: asset });
    assert.equal(result.status, 2, `${result.stderr}\n${result.stdout}`);
    assert.match(result.stderr, message);
    assert.match(result.stderr, /CLI and Pi setup were not changed/);
    assert.doesNotMatch(result.stderr, /unexpected gh operation/);
    assert.equal(machine.freshShell('lemonpi --version').stdout, '0.1.0\n');
    assert.equal(read(cli), cliBytes);
    assert.deepEqual(snapshot(machine.agentDir), before);
    assert.deepEqual(machine.piCalls(), []);
  });
}

test('failed setup after replacement keeps the new CLI and a rerun retries setup', (t) => {
  const { machine, asset } = olderMachine(t);

  const failed = machine.freshShell('lemonpi update', { FAKE_ASSET: asset, FAKE_PI_FAILURE: 'npm:pi-footer' });
  assert.equal(failed.status, 1, `${failed.stderr}\n${failed.stdout}`);
  assert.match(failed.stdout, /Result: partial — exit 1/);
  assert.doesNotMatch(`${failed.stdout}${failed.stderr}`, /roll(ed)? ?back/i);
  assert.equal(machine.freshShell('lemonpi --version').stdout, `${candidateVersion}\n`);
  assert.equal(candidateTasks(machine).candidateMarker, candidateVersion);
  const footerInstalls = () => machine.piCalls().filter((call) => call === 'install npm:pi-footer --no-approve');
  assert.equal(footerInstalls().length, 1);
  machine.clearLogs();

  const retry = machine.freshShell('lemonpi update', { FAKE_ASSET: asset });
  assert.equal(retry.status, 0, `${retry.stderr}\n${retry.stdout}`);
  assert.equal(downloads(machine).length, 0);
  assert.equal(footerInstalls().length, 1);
  const settings = JSON.parse(read(join(machine.agentDir, 'settings.json')));
  assert.ok(settings.packages.includes('npm:pi-footer'));
});

test('update --dry-run replaces no CLI, writes no Pi state and acquires nothing', (t) => {
  const { machine, asset } = olderMachine(t);
  const cli = installedCli(machine);
  const cliBytes = read(cli);
  const before = snapshot(machine.agentDir);

  const result = machine.freshShell('lemonpi update --dry-run', { FAKE_ASSET: asset });
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.match(result.stdout, /dry run/i);
  assert.equal(machine.freshShell('lemonpi --version').stdout, '0.1.0\n');
  assert.equal(read(cli), cliBytes);
  assert.deepEqual(snapshot(machine.agentDir), before);
  assert.deepEqual(machine.ghCalls(), []);
});

test('update passes --skip and --skip-skills to the installed release setup', (t) => {
  const { machine, asset } = olderMachine(t);

  const result = machine.freshShell('lemonpi update --skip web-access,footer --skip-skills', { FAKE_ASSET: asset });
  assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
  assert.equal(machine.freshShell('lemonpi --version').stdout, `${candidateVersion}\n`);
  assert.match(result.stdout, /Skipped:/);
  const { packages } = JSON.parse(read(join(machine.agentDir, 'settings.json')));
  assert.ok(packages.includes('npm:@tintinweb/pi-subagents'), packages.join('\n'));
  assert.ok(!packages.includes('npm:pi-web-access'), packages.join('\n'));
  assert.ok(!packages.includes('npm:pi-footer'), packages.join('\n'));
  // Private skills are not implemented yet, so --skip-skills can only be shown to reach setup intact.
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /not valid for command|usage/i);
});

test('usage errors and local inspection commands never acquire a release', (t) => {
  const { machine, asset } = olderMachine(t);
  const env = { FAKE_ASSET: asset, FAKE_ACCESS_ERROR: '1' };
  const commands = [
    ['lemonpi update --bogus', 2],
    ['lemonpi update extra', 2],
    ['lemonpi update --skip nope', 2],
    ['lemonpi update --help', 0],
    ['lemonpi update --version', 0],
    ['lemonpi status', null],
    ['lemonpi doctor', null],
    ['lemonpi skills --dry-run', 0],
  ];
  for (const [command, status] of commands) {
    const result = machine.freshShell(command, env);
    if (status !== null) assert.equal(result.status, status, `${command}\n${result.stderr}`);
    assert.doesNotMatch(result.stderr, /release metadata/, command);
  }
  assert.deepEqual(machine.ghCalls(), []);
  assert.equal(machine.freshShell('lemonpi --version').stdout, '0.1.0\n');
});

for (const marker of ['', '9.9.9']) {
  test(`an inherited handoff marker '${marker}' does not skip the upgrade`, (t) => {
    const { machine, asset } = olderMachine(t);

    const result = machine.freshShell('lemonpi update', { FAKE_ASSET: asset, LEMONPI_INSTALLED_RELEASE: marker });
    assert.equal(result.status, 0, `${result.stderr}\n${result.stdout}`);
    assert.equal(machine.freshShell('lemonpi --version').stdout, `${candidateVersion}\n`);
    assert.equal(candidateTasks(machine).candidateMarker, candidateVersion);
  });
}

test('SIGTERM during the installed release setup stops it and exits 143', async (t) => {
  const { machine, asset } = olderMachine(t);
  const hang = join(machine.root, 'pi-hang.pid');
  const options = machine.shellOptions({ FAKE_ASSET: asset, FAKE_PI_HANG: hang });
  const parent = spawn(join(machine.prefix, 'bin', 'lemonpi'), ['update'], { ...options, stdio: 'ignore' });
  const exited = new Promise((resolve) => parent.once('exit', (code, signal) => resolve({ code, signal })));
  t.after(() => parent.kill('SIGKILL'));

  const deadline = Date.now() + 20_000;
  while (!existsSync(hang)) {
    assert.ok(Date.now() < deadline, 'setup never reached Pi');
    await sleep(50);
  }
  const piPid = Number(read(hang));
  parent.kill('SIGTERM');

  assert.deepEqual(await exited, { code: 143, signal: null });
  await sleep(1_000);
  assert.throws(() => process.kill(piPid, 0), { code: 'ESRCH' }, 'setup kept running after SIGTERM');
});

test('an unusable temporary directory stops update with exit 2 before any change', (t) => {
  const { machine, asset } = olderMachine(t);
  const before = snapshot(machine.agentDir);

  const result = machine.freshShell('lemonpi update', { FAKE_ASSET: asset, TMPDIR: join(machine.root, 'missing') });
  assert.equal(result.status, 2, `${result.stderr}\n${result.stdout}`);
  assert.match(result.stderr, /scratch directory.*CLI and Pi setup were not changed/);
  assert.equal(machine.freshShell('lemonpi --version').stdout, '0.1.0\n');
  assert.deepEqual(snapshot(machine.agentDir), before);
});

test('a candidate that cannot update itself is rejected before it replaces the CLI', (t) => {
  const { machine, asset } = olderMachine(t, (source) => {
    markCandidate(source);
    rmSync(join(source, 'src/release-update.js'));
  });
  const before = snapshot(machine.agentDir);

  const result = machine.freshShell('lemonpi update', { FAKE_ASSET: asset });
  assert.equal(result.status, 2, `${result.stderr}\n${result.stdout}`);
  assert.match(result.stderr, /validate package/);
  assert.equal(machine.freshShell('lemonpi --version').stdout, '0.1.0\n');
  assert.deepEqual(snapshot(machine.agentDir), before);
});
