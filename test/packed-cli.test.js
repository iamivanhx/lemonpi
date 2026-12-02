import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { catalog } from '../src/packages/catalog.js';
import { shippedFiles } from './helpers/owned-config-fixture.js';

const exec = promisify(execFile);
const checkout = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const shippedRoot = 'src/owned-config/shipped-content';
const shippedPaths = new Set(shippedFiles.map((path) => `${shippedRoot}/${path}`));

function isReleaseFile(path) {
  if (path === 'package.json' || /^(?:readme|licen[cs]e)(?:\.[^/]+)?$/i.test(path)) return true;
  if (shippedPaths.has(path)) return true;
  return /^(?:bin|src)\/.+\.js$/.test(path)
    && !/\/(?:__tests__|tests?|docs|research)\//.test(path)
    && !/\.(?:test|spec)\.js$/.test(path);
}

async function run(command, args, options) {
  try {
    const { stdout } = await exec(command, args, { timeout: 15_000, ...options });
    return stdout;
  } catch (error) {
    throw new Error(`${error.message}\n${error.stdout ?? ''}`, { cause: error });
  }
}

test('the packed CLI runs and applies its shipped config outside the checkout', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'lemonpi-pack-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const consumer = join(scratch, 'consumer');
  const home = join(scratch, 'home');
  const agentDir = join(home, '.pi', 'agent');
  const fakeBin = join(scratch, 'bin');
  await mkdir(consumer);
  await mkdir(agentDir, { recursive: true });
  await mkdir(fakeBin);
  const npmFlags = ['--offline', '--cache', join(scratch, 'npm-cache')];

  const packReport = JSON.parse(await run('npm', [
    'pack', '--json', '--pack-destination', scratch, ...npmFlags,
  ], { cwd: checkout }));
  // npm 12 keys the report by package name; earlier versions return an array.
  const packages = Array.isArray(packReport) ? packReport : Object.values(packReport);
  assert.equal(packages.length, 1, 'npm pack must report exactly one tarball');
  const [{ filename, files }] = packages;
  const unexpectedFiles = files.map(({ path }) => path).filter((path) => !isReleaseFile(path));
  assert.deepEqual(unexpectedFiles, [], 'the tarball must not include development files');

  await run('npm', [
    'install', join(scratch, filename), '--prefix', consumer, '--global=false', '--bin-links',
    '--ignore-scripts', '--no-audit', '--no-fund', ...npmFlags,
  ], { cwd: consumer });

  // Packages are already declared; only the real lemonpi bin should change Pi state.
  await writeFile(join(agentDir, 'settings.json'), JSON.stringify({
    packages: catalog.map(({ source }) => source),
  }));
  await writeFile(join(fakeBin, 'pi'), '#!/bin/sh\n[ "$1" = "--version" ] || exit 1\nprintf "Pi 1.6.0\\n"\n', {
    mode: 0o755,
  });
  const cli = (...args) => run(join(consumer, 'node_modules', '.bin', 'lemonpi'), args, {
    cwd: consumer,
    env: {
      HOME: home,
      PI_CODING_AGENT_DIR: agentDir,
      PATH: [fakeBin, dirname(process.execPath)].join(delimiter),
    },
  });

  assert.equal(await cli('--version'), `${manifest.version}\n`);
  assert.match(await cli('--help'), /^Usage: lemonpi/);
  await cli('install', '--skip-skills');
  const status = await cli('status');
  assert.match(status, /^lemonpi status — Pi 1\.6\.0/m);
  assert.match(status, /^Result: ok — exit 0/m);

  for (const path of shippedFiles) {
    const packaged = join(consumer, 'node_modules', 'lemonpi', shippedRoot, path);
    assert.deepEqual(await readFile(join(agentDir, path)), await readFile(packaged), path);
  }
});
