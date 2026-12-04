import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

export const candidateVersion = '1.4.2';
export const assetName = `lemonpi-${candidateVersion}.tgz`;
export const read = (path) => readFileSync(path, 'utf8');
const quickStart = read('README.md').match(/## Quick start\n[\s\S]*?```sh\n([\s\S]*?)\n```/)?.[1];
const helpers = String.raw`
const { copyFileSync, readFileSync, writeFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const env = process.env;
const args = process.argv.slice(2);
function stop(message) { console.error(message); process.exit(1); }
`;

export function run(command, args, options) {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout: 20_000, ...options });
  if (result.error) throw result.error;
  return result;
}

export function cleanMachine(t, { alias = false, shadow = false } = {}) {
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
    FAKE_GH_LOG: join(root, 'gh.log'),
    FAKE_PI_LOG: join(root, 'pi.log'),
  };
  const executable = (name, body) => writeFileSync(join(fakeBin, name),
    `#!/usr/bin/env node\n${helpers}${body}`, { mode: 0o755 });
  executable('gh', String.raw`
const { createHash } = require('node:crypto');
if (env.FAKE_GH_LOG) require('node:fs').appendFileSync(env.FAKE_GH_LOG, args.join(' ') + '\n');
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
if (env.FAKE_PI_LOG) require('node:fs').appendFileSync(env.FAKE_PI_LOG, args.join(' ') + '\n');
if (args[0] === '--version') { console.log('Pi 1.6.0'); process.exit(0); }
if (args[0] === 'update' && args.length === 3 && args[2] === '--no-approve') process.exit(0);
if (args[0] !== 'install' || args.length !== 3 || args[2] !== '--no-approve') {
  stop('unexpected pi operation: ' + args.join(' '));
}
if (args[1] === env.FAKE_PI_FAILURE) stop('simulated Pi package failure');
if (env.FAKE_PI_HANG) {
  writeFileSync(env.FAKE_PI_HANG, String(process.pid));
  setTimeout(() => {}, 15_000);
  return;
}
const dir = join(env.HOME, '.pi', 'agent');
const settingsPath = join(dir, 'settings.json');
mkdirSync(dir, { recursive: true });
let settings = { packages: [] };
try { settings = JSON.parse(readFileSync(settingsPath)); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
settings.packages.push(args[1]);
writeFileSync(settingsPath, JSON.stringify(settings));
`);
  const shellOptions = (extraEnv) => ({ cwd, env: { ...env, ...extraEnv } });
  const freshShell = (command, extraEnv) => run('/bin/sh', ['-c', command], { cwd, env: { ...env, ...extraEnv } });
  const log = (name) => (existsSync(env[name]) ? read(env[name]).split('\n').filter(Boolean) : []);
  const clearLogs = () => {
    rmSync(env.FAKE_GH_LOG, { force: true });
    rmSync(env.FAKE_PI_LOG, { force: true });
  };
  return {
    root, agentDir, prefix, release, freshShell, clearLogs, shellOptions,
    ghCalls: () => log('FAKE_GH_LOG'),
    piCalls: () => log('FAKE_PI_LOG'),
    bootstrap: (extraEnv) => freshShell(quickStart, extraEnv),
  };
}

export function packCandidate(root, damage = () => {}, version = candidateVersion) {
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

export function installOlder(machine, version = '0.1.0') {
  const asset = packCandidate(machine.root, undefined, version);
  const installed = run('npm', [
    'install', asset, '--global', '--prefix', machine.prefix, '--offline', '--ignore-scripts',
    '--cache', join(machine.root, 'install-cache'),
  ], { cwd: machine.root });
  assert.equal(installed.status, 0, installed.stderr);
  assert.equal(machine.freshShell('lemonpi --version').stdout, `${version}\n`);
}

export function publishCandidate(machine, asset, overrides) {
  const assets = asset ? [{
    name: assetName, state: 'uploaded',
    digest: `sha256:${createHash('sha256').update(readFileSync(asset)).digest('hex')}`,
  }] : [];
  writeFileSync(machine.release, JSON.stringify({
    tag_name: `v${candidateVersion}`, draft: false, prerelease: false, assets, ...overrides,
  }));
}

