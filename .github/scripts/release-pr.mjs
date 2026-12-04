// Prepare or refresh the one release PR from `main`. Never merges, tags, or publishes.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { bumps, decisionPath, directory, parseDecision } from './changesets.mjs';

export const releaseBranch = 'release/lemonpi';
const baseBranch = 'main';
const baselineVersion = '0.1.0';
const heading = '# Changelog\n\n';
const baselineSummary = 'First release of lemonpi: the CLI and the Pi setup it declares, '
  + 'now versioned and released from a reviewed release PR.';

function bumpVersion(version, bump) {
  const parts = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version)?.slice(1).map(Number);
  if (!parts) throw new Error(`package.json version ${JSON.stringify(version)} is not X.Y.Z.`);
  const [major, minor, patch] = parts;
  if (bump === 'major') return `${major + 1}.0.0`;
  if (bump === 'minor') return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

// Reads a checkout of `main` and returns the release to propose, or null when nothing needs one.
export function planRelease(dir) {
  const manifestText = readFileSync(join(dir, 'package.json'), 'utf8');
  const { version: current } = JSON.parse(manifestText);
  const changelogPath = join(dir, 'CHANGELOG.md');
  const baseline = !existsSync(changelogPath);

  const changesetDir = join(dir, directory);
  const consumed = existsSync(changesetDir)
    ? readdirSync(changesetDir).map((name) => `${directory}${name}`).sort()
    : [];
  const decisions = consumed.map((path) => {
    if (!decisionPath.test(path)) throw new Error(`Invalid changeset path ${JSON.stringify(path)}.`);
    return parseDecision(readFileSync(join(dir, path)), path);
  });
  const released = decisions.filter(({ bump }) => bump !== 'none');
  if (!baseline && released.length === 0) return null;

  const largest = bumps.findLast((bump) => released.some((decision) => decision.bump === bump));
  const version = baseline ? baselineVersion : bumpVersion(current, largest);
  const descriptions = [...new Set(released.map(({ description }) => description))].sort();
  const notes = [
    ...(baseline ? [baselineSummary] : []),
    ...(descriptions.length ? [descriptions.map((text) => `- ${text}`).join('\n')] : []),
  ].join('\n\n');
  const section = `## ${version}\n\n${notes}\n`;

  let changelog;
  if (baseline) {
    changelog = `${heading}${section}`;
  } else {
    const previous = readFileSync(changelogPath, 'utf8');
    if (!previous.startsWith(heading)) throw new Error('CHANGELOG.md must start with "# Changelog".');
    const rest = previous.slice(heading.length);
    changelog = `${heading}${section}${rest ? `\n${rest}` : ''}`;
  }

  const manifest = manifestText.replace(/("version"\s*:\s*)"[^"]*"/u, `$1"${version}"`);
  const title = `Release v${version}`;
  const body = [
    `Proposes lemonpi **v${version}**.`,
    'Merging this PR is the maintainer\'s decision. Preparing or refreshing it does not merge, tag, or publish anything.',
    `### Changelog\n\n${section}`,
    `### Consumed changesets\n\n${consumed.length ? consumed.map((path) => `- \`${path}\``).join('\n') : 'None.'}`,
  ].join('\n\n');
  return { version, title, body, consumed, files: { 'package.json': manifest, 'CHANGELOG.md': changelog } };
}

// `api(method, path, body)` calls the GitHub REST API as the release app.
// mode 'dispatch' opens or refreshes the PR; mode 'refresh' only refreshes an open one.
export async function syncReleasePr({ api, repo, baseSha, plan, mode, log = console.log }) {
  // A rerun of an older run must not move the release PR back onto a stale main.
  const main = await api('GET', `/repos/${repo}/git/ref/heads/${baseBranch}`);
  if (main.object.sha !== baseSha) {
    if (mode === 'dispatch') throw new Error(`${baseBranch} moved past ${baseSha}; start the workflow again.`);
    log(`Skipped: ${baseBranch} has moved past ${baseSha}; its own run refreshes the release PR.`);
    return null;
  }
  const [owner] = repo.split('/');
  const open = await api('GET',
    `/repos/${repo}/pulls?state=open&base=${baseBranch}&head=${encodeURIComponent(`${owner}:${releaseBranch}`)}`);
  const pr = open[0];

  if (!plan) {
    if (pr) {
      await api('PATCH', `/repos/${repo}/pulls/${pr.number}`, { state: 'closed' });
      log(`Closed release PR #${pr.number}: ${baseBranch} has nothing left to release.`);
    } else {
      log('Nothing to release.');
    }
    return null;
  }
  if (!pr && mode !== 'dispatch') {
    log('No open release PR to refresh.');
    return null;
  }

  const base = await api('GET', `/repos/${repo}/git/commits/${baseSha}`);
  const tree = await api('POST', `/repos/${repo}/git/trees`, {
    base_tree: base.tree.sha,
    tree: [
      ...Object.entries(plan.files).map(([path, content]) => ({ path, mode: '100644', type: 'blob', content })),
      ...plan.consumed.map((path) => ({ path, mode: '100644', type: 'blob', sha: null })),
    ],
  });
  // No author, committer, or signature: GitHub signs the commit as the app, so it shows as verified.
  const commit = await api('POST', `/repos/${repo}/git/commits`, {
    message: plan.title, tree: tree.sha, parents: [baseSha],
  });

  const ref = `heads/${releaseBranch}`;
  if (pr) {
    await api('PATCH', `/repos/${repo}/git/refs/${ref}`, { sha: commit.sha, force: true });
    await api('PATCH', `/repos/${repo}/pulls/${pr.number}`, { title: plan.title, body: plan.body });
    log(`Refreshed release PR #${pr.number} for v${plan.version} on ${baseSha}.`);
    return pr.number;
  }
  const existing = await api('GET', `/repos/${repo}/git/matching-refs/${ref}`);
  if (existing.some((entry) => entry.ref === `refs/${ref}`)) {
    await api('PATCH', `/repos/${repo}/git/refs/${ref}`, { sha: commit.sha, force: true });
  } else {
    await api('POST', `/repos/${repo}/git/refs`, { ref: `refs/${ref}`, sha: commit.sha });
  }
  const created = await api('POST', `/repos/${repo}/pulls`, {
    title: plan.title, body: plan.body, head: releaseBranch, base: baseBranch, maintainer_can_modify: false,
  });
  log(`Opened release PR #${created.number} for v${plan.version}.`);
  return created.number;
}

function githubApi(token) {
  const root = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  return async (method, path, body) => {
    const response = await fetch(`${root}${path}`, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw new Error(`${method} ${path} failed: ${response.status} ${await response.text()}`);
    return response.status === 204 ? null : response.json();
  };
}

async function main() {
  const { GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: event, LEMONPI_RELEASE_TOKEN: token } = process.env;
  const baseSha = process.env.LEMONPI_BASE_SHA ?? '';
  if (!/^[a-f0-9]{40}$/u.test(baseSha)) throw new Error('Expected the checked-out main commit.');
  if (!token) throw new Error('Expected the release app token.');
  const mode = event === 'workflow_dispatch' ? 'dispatch' : 'refresh';
  await syncReleasePr({ api: githubApi(token), repo, baseSha, plan: planRelease('.'), mode });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`Release PR preparation failed: ${error.message}`);
    process.exitCode = 1;
  });
}
