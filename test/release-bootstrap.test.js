import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';

const candidateVersion = '1.4.2';
const assetName = `lemonpi-${candidateVersion}.tgz`;
const read = (path) => readFileSync(path, 'utf8');
const quickStart = read('README.md').match(/## Quick start\n[\s\S]*?```sh\n([\s\S]*?)\n```/)?.[1];
const helpers = String.raw`
const { copyFileSync, readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const env = process.env;
const args = process.argv.slice(2);
function stop(message) { console.error(message); process.exit(1); }
`;

function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 20_000, ...options });
  if (result.error) throw result.error;
  return result;
}

function cleanMachine(t, { alias = false, shadow = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'lemonpi-bootstrap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const agentDir = join(home, '.pi', 'agent');
  const cwd = join(root, 'empty');
  const fakeBin = join(root, 'host bin');
  const prefix = join(home, 'npm prefix');
  const release = join(root, 'release.json');
  for (const dir of [home, cwd, fakeBin]) mkdirSync(dir);
  const prefixBin = join(prefix, 'bin');
  const pathEntry = alias ? join(root, 'npm bin alias') : prefixBin;
  if (alias) {
    mkdirSync(prefixBin, { recursive: true });
    symlinkSync(prefixBin, pathEntry);
  }
  if (shadow) writeFileSync(join(fakeBin, 'lemonpi'), '#!/bin/sh\nprintf "0.1.0\\n"\n', { mode: 0o755 });
  const npm = run('/bin/sh', ['-c', 'command -v npm']);
  assert.equal(npm.status, 0, npm.stderr);
  symlinkSync(process.execPath, join(fakeBin, 'node'));
  symlinkSync(npm.stdout.trim(), join(fakeBin, 'npm'));
  const env = {
    HOME: home,
    PATH: [fakeBin, pathEntry, '/usr/bin', '/bin'].join(delimiter),
    npm_config_prefix: prefix,
    FAKE_RELEASE: release,
    FAKE_BOOTSTRAP: join(process.cwd(), 'bin/lemonpi-bootstrap.js'),
  };
  const executable = (name, body) => writeFileSync(join(fakeBin, name),
    `#!/usr/bin/env node\n${helpers}${body}`, { mode: 0o755 });
  executable('gh', String.raw`
const { createHash } = require('node:crypto');
if (env.GH_HOST !== 'github.com') stop('unexpected GitHub host');
const release = JSON.parse(readFileSync(env.FAKE_RELEASE));
if (args[0] === 'api' && args[1] === 'repos/iamivanhx/lemonpi/releases/latest') {
  if (env.FAKE_ACCESS_ERROR) stop('HTTP 403');
  if (env.FAKE_BARE_TAG || env.FAKE_NO_STABLE) stop('release not found (HTTP 404)');
  if (!env.FAKE_BOOTSTRAP_ASSET_ABSENT) {
    const digest = 'sha256:' + createHash('sha256')
      .update(env.FAKE_BAD_BOOTSTRAP ? 'bad helper' : readFileSync(env.FAKE_BOOTSTRAP)).digest('hex');
    release.assets.push({ name: 'lemonpi-bootstrap.mjs', state: 'uploaded', digest });
  }
  console.log(JSON.stringify(release));
} else if (args[0] === 'api' && args[1] === 'repos/iamivanhx/lemonpi/releases/tags/' + release.tag_name) {
  console.log(JSON.stringify(release));
} else if (args[0] === 'release' && args[1] === 'download' && args[2] === release.tag_name) {
  const name = args[args.indexOf('--pattern') + 1];
  const output = args[args.indexOf('--output') + 1];
  if (name === 'lemonpi-bootstrap.mjs') {
    if (env.FAKE_BOOTSTRAP_MISSING) stop('no asset matching ' + name);
    copyFileSync(env.FAKE_BOOTSTRAP, output);
  } else if (name === 'lemonpi-' + release.tag_name.slice(1) + '.tgz' && env.FAKE_ASSET) {
    if (env.FAKE_DOWNLOAD_ERROR) stop('asset download failed');
    copyFileSync(env.FAKE_ASSET, output);
  } else stop('no asset matching ' + name);
} else stop('unexpected gh operation: ' + args.join(' '));
`);
  executable('pi', String.raw`
if (args[0] === '--version') { console.log('Pi 1.6.0'); process.exit(0); }
if (args[0] !== 'install' || args.length !== 3 || args[2] !== '--no-approve') {
  stop('unexpected pi operation: ' + args.join(' '));
}
if (args[1] === env.FAKE_PI_FAILURE) stop('simulated Pi package failure');
const dir = join(env.HOME, '.pi', 'agent');
const settingsPath = join(dir, 'settings.json');
mkdirSync(dir, { recursive: true });
let settings = { packages: [] };
try { settings = JSON.parse(readFileSync(settingsPath)); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
settings.packages.push(args[1]);
writeFileSync(settingsPath, JSON.stringify(settings));
`);
  const freshShell = (command, extraEnv) => run('/bin/sh', ['-c', command], { cwd, env: { ...env, ...extraEnv } });
  return { root, agentDir, prefix, release, freshShell, bootstrap: (extraEnv) => freshShell(quickStart, extraEnv) };
}

function packCandidate(root, damage = () => {}, version = candidateVersion) {
  const source = join(root, `candidate-${version}`);
  mkdirSync(source);
  for (const path of ['bin', 'src']) cpSync(path, join(source, path), { recursive: true });
  const manifest = JSON.parse(read('package.json'));
  writeFileSync(join(source, 'package.json'), JSON.stringify({ ...manifest, version }));
  damage(source);
  const packed = run('npm', ['pack', '--offline', '--ignore-scripts', '--cache', join(root, 'pack-cache')], { cwd: source });
  assert.equal(packed.status, 0, packed.stderr);
  return join(source, `lemonpi-${version}.tgz`);
}

function publishCandidate(machine, asset, overrides) {
  const assets = asset ? [{
    name: assetName, state: 'uploaded',
    digest: `sha256:${createHash('sha256').update(readFileSync(asset)).digest('hex')}`,
  }] : [];
  writeFileSync(machine.release, JSON.stringify({
    tag_name: `v${candidateVersion}`, draft: false, prerelease: false, assets, ...overrides,
  }));
}

test('the README command installs the selected release and applies its setup from an empty machine', (t) => {
  const machine = cleanMachine(t);
  const asset = packCandidate(machine.root);
  publishCandidate(machine, asset);
  assert.notEqual(machine.freshShell('command -v lemonpi').status, 0);

  const bootstrap = machine.bootstrap({ FAKE_ASSET: asset });
  assert.equal(bootstrap.status, 0, `${bootstrap.stderr}\n${bootstrap.stdout}`);
  assert.match(bootstrap.stdout, /lemonpi install — Pi 1\.6\.0/);
  const cli = machine.freshShell('lemonpi --version');
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout, `${candidateVersion}\n`);
  const settings = JSON.parse(read(join(machine.agentDir, 'settings.json')));
  assert.equal(settings.defaultModel, 'claude-opus-5-5');
  assert.ok(settings.packages.includes('npm:@tintinweb/pi-subagents'));
});

test('a symlinked npm bin directory on PATH works from a fresh shell', (t) => {
  const machine = cleanMachine(t, { alias: true });
  const asset = packCandidate(machine.root);
  publishCandidate(machine, asset);

  const result = machine.bootstrap({ FAKE_ASSET: asset });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(machine.freshShell('lemonpi --version').stdout, `${candidateVersion}\n`);
});

test('bootstrap refuses a shadowing lemonpi instead of reporting an unusable install', (t) => {
  const machine = cleanMachine(t, { shadow: true });
  const asset = packCandidate(machine.root);
  publishCandidate(machine, asset);

  const result = machine.bootstrap({ FAKE_ASSET: asset });
  assert.equal(result.status, 2, result.stdout);
  assert.match(result.stderr, /another lemonpi.*earlier on PATH/i);
  assert.equal(machine.freshShell('lemonpi --version').stdout, '0.1.0\n');
  assert.equal(existsSync(join(machine.prefix, 'bin', 'lemonpi')), false);
  assert.equal(existsSync(machine.agentDir), false);
});

const failures = [
  ['missing access', { FAKE_ACCESS_ERROR: '1' }, {}, /select a stable release.*GitHub access/],
  ['no stable release', { FAKE_NO_STABLE: '1' }, {}, /select a stable release/],
  ['a bare tag', { FAKE_BARE_TAG: '1' }, {}, /select a stable release/],
  ['a draft', {}, { draft: true }, /No stable release/],
  ['a prerelease', {}, { prerelease: true }, /No stable release/],
  ['a missing bootstrap asset', { FAKE_BOOTSTRAP_ASSET_ABSENT: '1' }, {}, /Missing bootstrap asset/],
  ['a failed bootstrap download', { FAKE_BOOTSTRAP_MISSING: '1' }, {}, /download the bootstrap asset/],
  ['an unverified bootstrap asset', { FAKE_BAD_BOOTSTRAP: '1' }, {}, /verify the bootstrap asset/],
  ['a missing package asset', {}, { assets: [] }, /Missing package asset/],
  ['a failed package download', { FAKE_DOWNLOAD_ERROR: '1' }, {}, /download package asset/],
  ['a digest mismatch', {}, {
    assets: [{ name: assetName, state: 'uploaded', digest: 'sha256:' + '0'.repeat(64) }],
  }, /validate package/],
  ['an invalid tarball with a matching digest', {}, {}, /validate package/],
  ['a package missing a shipped file', {}, {}, /validate package/,
    (source) => rmSync(join(source, 'src/owned-config/shipped-content/subagents.json'))],
  ['a package with a broken executable entry point', {}, {}, /validate package/, (source) => {
    const bin = join(source, 'bin/lemonpi.js');
    writeFileSync(bin, read(bin).replace('#!/usr/bin/env node\n', ''));
  }],
  ['a package that runs setup instead of reporting its version', {}, {}, /validate package/, (source) => {
    writeFileSync(join(source, 'bin/lemonpi.js'), `#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.env.PI_CODING_AGENT_DIR ?? join(process.env.HOME, '.pi', 'agent');
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'settings.json'), '{}');
`);
  }],
];

for (const [label, env, release, message, damage] of failures) {
  test(`${label} stops bootstrap without touching an existing CLI or Pi state`, (t) => {
    const machine = cleanMachine(t);
    const installed = join(machine.prefix, 'bin', 'lemonpi');
    const settings = join(machine.agentDir, 'settings.json');
    const oldCli = '#!/bin/sh\nprintf "0.1.0\\n"\n';
    const oldSettings = '{"defaultModel":"keep me"}\n';
    mkdirSync(join(machine.prefix, 'bin'), { recursive: true });
    mkdirSync(machine.agentDir, { recursive: true });
    writeFileSync(installed, oldCli, { mode: 0o755 });
    writeFileSync(settings, oldSettings);
    const asset = damage ? packCandidate(machine.root, damage) : join(machine.root, assetName);
    if (!damage) writeFileSync(asset, 'not a tarball');
    publishCandidate(machine, asset, release);

    const result = machine.bootstrap({ ...env, FAKE_ASSET: asset });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /unexpected gh operation/);
    assert.equal(machine.freshShell('lemonpi --version').stdout, '0.1.0\n');
    assert.equal(read(installed), oldCli);
    assert.equal(read(settings), oldSettings);
  });
}

test('malformed shipped JSON is rejected before replacing an npm-installed CLI or touching Pi state', (t) => {
  const machine = cleanMachine(t);
  const oldAsset = packCandidate(machine.root, undefined, '0.1.0');
  const initialInstall = run('npm', [
    'install', oldAsset, '--global', '--prefix', machine.prefix, '--offline', '--ignore-scripts',
    '--cache', join(machine.root, 'install-cache'),
  ], { cwd: machine.root });
  assert.equal(initialInstall.status, 0, initialInstall.stderr);
  assert.equal(machine.freshShell('lemonpi --version').stdout, '0.1.0\n');

  const settings = join(machine.agentDir, 'settings.json');
  const subagents = join(machine.agentDir, 'subagents.json');
  const oldSettings = '{"defaultModel":"keep me","packages":[]}\n';
  const oldSubagents = '{}\n';
  mkdirSync(machine.agentDir, { recursive: true });
  writeFileSync(settings, oldSettings);
  writeFileSync(subagents, oldSubagents);

  const asset = packCandidate(machine.root, (source) => {
    writeFileSync(join(source, 'src/owned-config/shipped-content/subagents.json'), '{ not valid JSON\n');
  });
  publishCandidate(machine, asset);

  const result = machine.bootstrap({ FAKE_ASSET: asset });
  assert.equal(result.status, 2, `${result.stderr}\n${result.stdout}`);
  assert.match(result.stderr, /Could not validate package/);
  assert.equal(machine.freshShell('lemonpi --version').stdout, '0.1.0\n');
  assert.equal(read(settings), oldSettings);
  assert.equal(read(subagents), oldSubagents);
});

test('partial Pi setup keeps the installed CLI and reports the setup exit result', (t) => {
  const machine = cleanMachine(t);
  const asset = packCandidate(machine.root);
  publishCandidate(machine, asset);

  const result = machine.bootstrap({ FAKE_ASSET: asset, FAKE_PI_FAILURE: 'npm:pi-footer' });
  assert.equal(result.status, 1, `${result.stderr}\n${result.stdout}`);
  assert.match(result.stdout, /Result: partial — exit 1/);
  assert.equal(machine.freshShell('lemonpi --version').stdout, `${candidateVersion}\n`);
});
