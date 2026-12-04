// Standalone: publish this file as lemonpi-bootstrap.mjs alongside the npm tarball.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';

const repository = 'iamivanhx/lemonpi';
const host = 'github.com';
const cliBin = 'bin/lemonpi.js';
const tagPattern = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

function output(command, args, options) {
  return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

function github(args) {
  return output('gh', args, {
    env: { ...process.env, GH_HOST: host, GH_PROMPT_DISABLED: '1' },
  });
}

function step(message, operation) {
  try {
    return operation();
  } catch (cause) {
    throw new Error(message, { cause });
  }
}

function validateManifest(archive, version) {
  const manifest = JSON.parse(output('tar', ['-xOzf', archive, 'package/package.json']));
  if (manifest.name !== 'lemonpi' || manifest.version !== version || manifest.bin?.lemonpi !== cliBin) {
    throw new Error('Package name, version or CLI entry point does not match the release.');
  }
  for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies',
    'bundleDependencies', 'bundledDependencies']) {
    if (manifest[field] === true || Object.keys(manifest[field] ?? {}).length > 0) {
      throw new Error('The lemonpi package must be self-contained.');
    }
  }
}

function npmInstall(archive, prefix) {
  output('npm', [
    'install', archive, '--global', '--prefix', prefix, '--offline', '--omit=dev', '--cache', `${archive}-cache`,
    '--ignore-scripts', '--no-audit', '--no-fund', '--bin-links', '--engine-strict', '--force=false',
    '--userconfig', '/dev/null', '--globalconfig', `${archive}-npmrc`,
  ]);
}

/** Read the metadata of a stable release without downloading anything.
 * Pass `tag` to pin the release already selected by the quick start; omit it to resolve latest.
 */
export function selectRelease(tag) {
  if (tag !== undefined && !tagPattern.test(tag)) throw new Error('Invalid stable release tag.');
  const endpoint = tag === undefined ? 'latest' : `tags/${tag}`;
  const release = step('Could not read stable release metadata. Check GitHub access and that a stable release exists.', () => (
    JSON.parse(github(['api', `repos/${repository}/releases/${endpoint}`]))
  ));
  if (release?.draft !== false || release.prerelease !== false || !tagPattern.test(release.tag_name)
      || (tag !== undefined && release.tag_name !== tag)) {
    throw new Error('No matching stable release found.');
  }
  const version = release.tag_name.slice(1);
  const name = `lemonpi-${version}.tgz`;
  const asset = release.assets?.find((asset) => asset.name === name && asset.state === 'uploaded');
  if (!asset) throw new Error(`Missing package asset ${name} on release ${release.tag_name}.`);
  return { tag: release.tag_name, version, asset };
}

/** Download and validate a selected release without changing the installed CLI or Pi.
 * `directory` is an absolute, private scratch directory owned and cleaned up by the caller.
 */
export function downloadRelease(directory, { tag, version, asset }) {
  const { name } = asset;
  const archive = join(directory, name);
  step(`Could not download package asset ${name}.`, () => github([
    'release', 'download', tag, '--repo', `${host}/${repository}`,
    '--pattern', name, '--output', archive,
  ]));
  step(`Could not validate package ${name}. Check its digest, manifest, executable and bundled files.`, () => {
    const digest = `sha256:${createHash('sha256').update(readFileSync(archive)).digest('hex')}`;
    if (asset.digest !== digest) throw new Error('Package digest does not match GitHub.');
    validateManifest(archive, version);
    // Install and smoke-test into a disposable prefix before attempting any replacement.
    const stagingPrefix = join(directory, 'staging');
    npmInstall(archive, stagingPrefix);
    const bin = join(stagingPrefix, 'bin', 'lemonpi');
    const probe = {
      cwd: directory,
      env: { ...process.env, HOME: directory, PI_CODING_AGENT_DIR: join(directory, 'pi-state') },
    };
    if (output(bin, ['--version'], probe).trim() !== version) {
      throw new Error('The staged CLI does not identify the release.');
    }
    // Let the candidate check its own config manifest without invoking Pi or touching Pi state.
    const checker = join(dirname(realpathSync(bin)), 'lemonpi-bootstrap.js');
    output(process.execPath, [checker, '--check-bundled-files'], probe);
  });
  return { archive, version };
}

/** Select, download and validate a stable release without changing the installed CLI or Pi. */
export function acquireRelease(directory, tag) {
  return downloadRelease(directory, selectRelease(tag));
}

function samePath(left, right) {
  if (resolve(left) === resolve(right)) return true;
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    return false;
  }
}

function isExecutableFile(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function requireVisibleBin(binDir) {
  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    if (samePath(entry, binDir)) return;
    if (isExecutableFile(resolve(entry, 'lemonpi'))) {
      throw new Error('Another lemonpi is earlier on PATH. Put the npm global bin directory before it.');
    }
  }
  throw new Error('Put the user-writable npm global bin directory on PATH before installing lemonpi.');
}

export function installRelease({ archive }) {
  const prefix = step('Could not determine the npm global prefix. Check that npm is installed.', () => (
    output('npm', ['prefix', '--global']).trim()
  ));
  if (!isAbsolute(prefix)) throw new Error('npm did not report an absolute global prefix.');
  const binDir = join(prefix, 'bin');
  requireVisibleBin(binDir);
  step('Could not install lemonpi into the npm global prefix. Check that it is user-writable.', () => {
    npmInstall(archive, prefix);
  });
  return join(binDir, 'lemonpi');
}

function bootstrap(tag) {
  const directory = mkdtempSync(join(tmpdir(), 'lemonpi-release-'));
  try {
    const bin = installRelease(acquireRelease(directory, tag));
    const result = spawnSync(bin, ['install'], { stdio: 'inherit' });
    if (result.error) throw new Error('Installed lemonpi, but could not start Pi setup.', { cause: result.error });
    return result.status ?? (result.signal === 'SIGINT' ? 130 : result.signal === 'SIGTERM' ? 143 : 2);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function checkBundledFiles() {
  // The CLI loads these lazily, so prove they load before a candidate replaces a working CLI.
  await import('../src/cli.js');
  await import('../src/release-update.js');
  const { ownedConfig } = await import('../src/owned-config/manifest.js');
  for (const descriptor of ownedConfig) {
    if (descriptor.kind !== 'shipped-file') continue;
    const bytes = readFileSync(descriptor.source);
    if (descriptor.path.endsWith('.json')) JSON.parse(bytes.toString('utf8'));
  }
}

async function main() {
  try {
    if (process.argv[2] === '--check-bundled-files') await checkBundledFiles();
    else process.exitCode = bootstrap(process.argv[2]);
  } catch (error) {
    process.stderr.write(`lemonpi: ${error.message}\n`);
    process.exitCode = 2;
  }
}

// No top-level await: the bundled-file check imports modules that import this one.
if (process.argv[1] !== undefined && samePath(process.argv[1], import.meta.filename)) main();
