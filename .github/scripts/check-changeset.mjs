import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const directory = '.changesets/';
const decisionPath = /^\.changesets\/[a-z0-9]+(?:-[a-z0-9]+)*\.json$/u;
const bumps = new Set(['patch', 'minor', 'major']);

function git(...args) {
  return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'] });
}

function changedPaths(base, merge) {
  const fields = git('diff', '--name-status', '-z', '--no-renames', '--no-ext-diff',
    '--ignore-submodules=none', base, merge, '--').toString('utf8').split('\0');
  fields.pop();
  const changes = [];
  for (let i = 0; i < fields.length; i += 2) changes.push([fields[i], fields[i + 1]]);
  return changes;
}

function validateDecision(merge, path) {
  const label = JSON.stringify(path);
  if (!decisionPath.test(path)) throw new Error(`Invalid changeset path ${label}; use .changesets/<lowercase-hyphenated-name>.json.`);

  const entry = git('ls-tree', merge, '--', path).toString('utf8');
  const blobId = /^(?:100644|100755) blob ([a-f0-9]+)\t/u.exec(entry)?.[1];
  if (!blobId) throw new Error(`Changeset ${label} must be a regular file.`);

  let decision;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(git('cat-file', 'blob', blobId));
    decision = JSON.parse(text);
  } catch {
    throw new Error(`Changeset ${label} must contain valid UTF-8 JSON.`);
  }
  if (decision && typeof decision === 'object' && !Array.isArray(decision)) {
    const { bump, description } = decision;
    const fieldCount = Object.keys(decision).length;
    if (bump === 'none' && fieldCount === 1) return;
    if (bumps.has(bump) && typeof description === 'string' && description.trim() && fieldCount === 2) return;
  }
  throw new Error(`Invalid changeset ${label}; use {"bump":"none"} or patch, minor, or major with a nonblank description.`);
}

function isReleasePr(pr) {
  const botId = process.env.LEMONPI_RELEASE_BOT_ID ?? '';
  if (!/^[1-9][0-9]*$/u.test(botId)) return false;

  return pr.user?.type === 'Bot'
    && String(pr.user.id) === botId
    && pr.base?.ref === 'main'
    && pr.head?.ref === 'release/lemonpi'
    && Number.isSafeInteger(pr.base.repo?.id)
    && pr.head.repo?.id === pr.base.repo.id;
}

function check() {
  const merge = process.env.LEMONPI_PR_MERGE_SHA ?? '';
  if (!/^[a-f0-9]{40}$/u.test(merge)) throw new Error('Expected the fetched pull request merge commit.');
  const base = git('rev-parse', '--verify', `${merge}^1`).toString('utf8').trim();
  const head = git('rev-parse', '--verify', `${merge}^2`).toString('utf8').trim();
  const pr = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).pull_request;
  if (pr?.base?.sha !== base || pr.head?.sha !== head) {
    throw new Error('Fetched merge does not match the pull request event; rerun against the current PR revision.');
  }
  const changes = changedPaths(base, merge);

  const decisions = changes.filter(([, path]) => path === '.changesets' || path.startsWith(directory));
  if (isReleasePr(pr)) {
    const changelogStatus = changes.find(([, path]) => path === 'CHANGELOG.md')?.[0];
    if (changelogStatus !== 'A' && changelogStatus !== 'M') {
      throw new Error('The generated release PR must update CHANGELOG.md.');
    }
    if (decisions.some(([status, path]) => status !== 'D' || !decisionPath.test(path))
        || git('ls-tree', '--name-only', merge, '--', '.changesets').length > 0) {
      throw new Error('The generated release PR must consume all pending changesets without adding or editing any.');
    }
    if (decisions.length === 0 && changelogStatus !== 'A') {
      throw new Error('A later release PR must consume pending changesets.');
    }
    console.log('Changeset check passed: generated release PR.');
    return;
  }
  for (const [status, path] of decisions) {
    if (status !== 'A') throw new Error(`Ordinary PRs cannot modify or remove existing changesets: ${JSON.stringify(path)}.`);
    validateDecision(merge, path);
  }
  if (decisions.length === 0) throw new Error('Add a new changeset under .changesets/ for this PR. See docs/changesets.md.');
  console.log(`Valid changesets: ${decisions.map(([, path]) => path).join(', ')}`);
}

try {
  check();
} catch (error) {
  console.error(`Changeset check failed: ${error.message}`);
  process.exitCode = 1;
}
