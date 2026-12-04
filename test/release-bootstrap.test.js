import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  assetName, candidateVersion, cleanMachine, packCandidate, publishCandidate, read, run,
} from './helpers/release-machine.js';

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
