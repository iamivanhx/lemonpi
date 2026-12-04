import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadRelease, installRelease, selectRelease } from '../bin/lemonpi-bootstrap.js';

// Set for the installed CLI that runs setup, so it never updates itself again.
export const INSTALLED_RELEASE_ENV = 'LEMONPI_INSTALLED_RELEASE';

function newer(candidate, current) {
  const left = candidate.split('.').map(Number);
  const right = current.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index];
  }
  return false;
}

function exitCodeOf(code, signal) {
  if (code !== null) return code;
  return signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 2;
}

function runInstalled(bin, argv, env, signal) {
  return new Promise((resolve) => {
    const child = spawn(bin, argv, { stdio: 'inherit', env });
    // The installed CLI owns setup now; pass an interruption on so it stops and reports it.
    const forward = () => child.kill(signal.reason === 'SIGINT' ? 'SIGINT' : 'SIGTERM');
    signal.addEventListener('abort', forward, { once: true });
    const settle = (code) => {
      signal.removeEventListener('abort', forward);
      resolve(code);
    };
    child.once('error', () => settle(null));
    child.once('close', (code, exitSignal) => settle(exitCodeOf(code, exitSignal)));
  });
}

/** Bring the CLI to the latest stable release before `lemonpi update` applies Pi setup.
 * Resolves to null when this process should apply setup itself (already current, or it is
 * the installed release), or to the exit code of the run that took over.
 */
export async function updateCli({ argv, version, env, tmpdir, stdout, stderr, signal }) {
  // Only the exact version the parent installed is trusted to skip release selection.
  if (env[INSTALLED_RELEASE_ENV] === version) return null;

  const refuse = (error) => {
    stderr.write(`lemonpi: ${error.message} The CLI and Pi setup were not changed.\n`);
    return 2;
  };
  let release;
  try {
    release = selectRelease();
  } catch (error) {
    return refuse(error);
  }
  if (!newer(release.version, version)) {
    stdout.write(release.version === version
      ? `lemonpi ${version} is the latest stable release; applying its setup.\n`
      : `lemonpi ${version} is newer than the latest stable release ${release.version}; applying its setup.\n`);
    return null;
  }

  let directory;
  try {
    directory = await mkdtemp(join(tmpdir, 'lemonpi-update-'));
  } catch {
    return refuse(new Error('Could not create a private scratch directory for the download.'));
  }
  try {
    let bin;
    try {
      bin = installRelease(downloadRelease(directory, release));
    } catch (error) {
      return refuse(error);
    }
    stdout.write(`lemonpi updated ${version} → ${release.version}; applying its setup.\n`);
    const code = await runInstalled(bin, argv, { ...env, [INSTALLED_RELEASE_ENV]: release.version }, signal);
    if (code === null) {
      stderr.write(`lemonpi: Installed lemonpi ${release.version}, but could not start its setup. `
        + 'Rerun `lemonpi update` to apply it.\n');
      return 2;
    }
    return code;
  } finally {
    // A leftover scratch directory must not change the reported update result.
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}
