import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { planRelease, syncReleasePr } from '../.github/scripts/release-pr.mjs';

const manifest = (version) => `{\n  "name": "lemonpi",\n  "version": "${version}",\n  "private": true\n}\n`;

function checkout(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'lemonpi-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text));
  }
  return dir;
}

test('first release prepares v0.1.0 whatever the manifest says', (t) => {
  const dir = checkout(t, { 'package.json': manifest('0.0.0') });
  const plan = planRelease(dir);
  assert.equal(plan.version, '0.1.0');
  assert.equal(plan.files['package.json'], manifest('0.1.0'));
});

test('first release prepares v0.1.0 with a baseline summary and consumes pending decisions', (t) => {
  const dir = checkout(t, {
    'package.json': manifest('0.1.0'),
    '.changesets/ci-only.json': { bump: 'none' },
  });
  const plan = planRelease(dir);
  assert.equal(plan.version, '0.1.0');
  assert.equal(plan.title, 'Release v0.1.0');
  assert.match(plan.files['CHANGELOG.md'], /^# Changelog\n\n## 0\.1\.0\n\nFirst release of lemonpi\b/);
  assert.equal(plan.files['package.json'], manifest('0.1.0'));
  assert.deepEqual(plan.consumed, ['.changesets/ci-only.json']);
});

test('later release uses the largest pending bump once and lists each description once', (t) => {
  const dir = checkout(t, {
    'package.json': manifest('0.2.0'),
    'CHANGELOG.md': '# Changelog\n\n## 0.2.0\n\n- Older entry.\n',
    '.changesets/fix-a.json': { bump: 'patch', description: 'Fix A.' },
    '.changesets/fix-b.json': { bump: 'patch', description: 'Fix B.' },
    '.changesets/feature.json': { bump: 'minor', description: 'Add a feature.' },
    '.changesets/ci.json': { bump: 'none' },
  });
  const plan = planRelease(dir);
  assert.equal(plan.version, '0.3.0');
  assert.equal(plan.files['package.json'], manifest('0.3.0'));
  assert.equal(plan.files['CHANGELOG.md'],
    '# Changelog\n\n## 0.3.0\n\n- Add a feature.\n- Fix A.\n- Fix B.\n\n## 0.2.0\n\n- Older entry.\n');
  assert.deepEqual(plan.consumed, [
    '.changesets/ci.json', '.changesets/feature.json', '.changesets/fix-a.json', '.changesets/fix-b.json',
  ]);
});

for (const [bump, expected] of [['patch', '0.2.1'], ['minor', '0.3.0'], ['major', '1.0.0']]) {
  test(`a ${bump} bump after v0.2.0 prepares v${expected}`, (t) => {
    const dir = checkout(t, {
      'package.json': manifest('0.2.0'),
      'CHANGELOG.md': '# Changelog\n\n## 0.2.0\n\n- Older entry.\n',
      '.changesets/change.json': { bump, description: 'A change.' },
    });
    assert.equal(planRelease(dir).version, expected);
  });
}

test('no-release decisions alone do not prepare another release after the baseline', (t) => {
  const dir = checkout(t, {
    'package.json': manifest('0.1.0'),
    'CHANGELOG.md': '# Changelog\n\n## 0.1.0\n\nFirst release.\n',
    '.changesets/ci.json': { bump: 'none' },
  });
  assert.equal(planRelease(dir), null);
});

test('nothing pending after the baseline prepares no release', (t) => {
  const dir = checkout(t, {
    'package.json': manifest('0.1.0'),
    'CHANGELOG.md': '# Changelog\n\n## 0.1.0\n\nFirst release.\n',
  });
  assert.equal(planRelease(dir), null);
});

test('an invalid pending decision stops preparation', (t) => {
  const dir = checkout(t, {
    'package.json': manifest('0.1.0'),
    'CHANGELOG.md': '# Changelog\n',
    '.changesets/bad.json': { bump: 'feature', description: 'X' },
  });
  assert.throws(() => planRelease(dir), /bad\.json/);
});

// A fake of the REST endpoints the release app may call. Anything else fails the test.
function fakeGitHub({ openPr = null, branchExists = Boolean(openPr), mainSha = 'base1' } = {}) {
  const calls = [];
  const state = { openPr, branchExists, commits: [], ref: null };
  const api = async (method, path, body) => {
    calls.push({ method, path, body });
    const route = `${method} ${path.replace(/\?.*$/u, '')}`;
    if (route === 'GET /repos/o/r/pulls') return state.openPr ? [state.openPr] : [];
    if (route === 'GET /repos/o/r/git/ref/heads/main') return { object: { sha: mainSha } };
    if (route === 'GET /repos/o/r/git/commits/base2') return { tree: { sha: 'tree-base2' } };
    if (route === 'GET /repos/o/r/git/commits/base1') return { tree: { sha: 'tree-base1' } };
    if (route === 'POST /repos/o/r/git/trees') return { sha: `tree-${calls.length}` };
    if (route === 'POST /repos/o/r/git/commits') {
      const sha = `commit-${state.commits.length + 1}`;
      state.commits.push({ sha, ...body });
      return { sha };
    }
    if (route === 'GET /repos/o/r/git/matching-refs/heads/release/lemonpi') {
      return state.branchExists ? [{ ref: 'refs/heads/release/lemonpi' }] : [];
    }
    if (route === 'POST /repos/o/r/git/refs' || route === 'PATCH /repos/o/r/git/refs/heads/release/lemonpi') {
      state.branchExists = true;
      state.ref = body.sha;
      return {};
    }
    if (route === 'POST /repos/o/r/pulls') {
      state.openPr = { number: 7, ...body };
      return { number: 7 };
    }
    if (route === `PATCH /repos/o/r/pulls/${state.openPr?.number}`) {
      Object.assign(state.openPr, body);
      if (body.state === 'closed') state.openPr = null;
      return {};
    }
    throw new Error(`Unexpected GitHub call: ${method} ${path}`);
  };
  return { api, calls, state };
}

const plan = (version, consumed) => ({
  version, title: `Release v${version}`, body: `Body ${version}`, consumed,
  files: { 'package.json': `v${version}`, 'CHANGELOG.md': `## ${version}` },
});

test('dispatch opens one release PR from a signed-by-GitHub commit on main', async () => {
  const github = fakeGitHub();
  const number = await syncReleasePr({
    api: github.api, repo: 'o/r', baseSha: 'base1', plan: plan('0.1.0', []), mode: 'dispatch', log() {},
  });
  assert.equal(number, 7);
  assert.deepEqual(github.state.commits, [{ sha: 'commit-1', message: 'Release v0.1.0', tree: github.state.commits[0].tree, parents: ['base1'] }]);
  assert.equal(github.state.ref, 'commit-1');
  assert.equal(github.state.openPr.head, 'release/lemonpi');
  assert.equal(github.state.openPr.base, 'main');
  assert.equal(github.state.openPr.title, 'Release v0.1.0');
});

test('base advance refreshes the same PR on the new base with the newly included work', async () => {
  const github = fakeGitHub({ openPr: { number: 7, title: 'Release v0.1.0' }, mainSha: 'base2' });
  const number = await syncReleasePr({
    api: github.api, repo: 'o/r', baseSha: 'base2', plan: plan('0.2.0', ['.changesets/new.json']), mode: 'refresh', log() {},
  });
  assert.equal(number, 7);
  const [commit] = github.state.commits;
  assert.deepEqual(commit.parents, ['base2']);
  assert.equal(github.state.ref, commit.sha);
  assert.equal(github.state.openPr.title, 'Release v0.2.0');
  const tree = github.calls.find(({ path }) => path === '/repos/o/r/git/trees').body;
  assert.equal(tree.base_tree, 'tree-base2');
  assert.deepEqual(tree.tree.find(({ path }) => path === '.changesets/new.json'), {
    path: '.changesets/new.json', mode: '100644', type: 'blob', sha: null,
  });
  assert.ok(!github.calls.some(({ method, path }) => method === 'POST' && path === '/repos/o/r/pulls'));
});

test('base advance without an open release PR opens none', async () => {
  const github = fakeGitHub({ mainSha: 'base2' });
  const number = await syncReleasePr({
    api: github.api, repo: 'o/r', baseSha: 'base2', plan: plan('0.2.0', []), mode: 'refresh', log() {},
  });
  assert.equal(number, null);
  assert.ok(github.calls.every(({ method }) => method === 'GET'));
});

test('dispatch reuses a leftover release branch instead of failing', async () => {
  const github = fakeGitHub({ branchExists: true });
  await syncReleasePr({
    api: github.api, repo: 'o/r', baseSha: 'base1', plan: plan('0.1.0', []), mode: 'dispatch', log() {},
  });
  assert.ok(github.calls.some(({ method, path, body }) => method === 'PATCH'
    && path === '/repos/o/r/git/refs/heads/release/lemonpi' && body.force === true));
  assert.equal(github.state.openPr.number, 7);
});

test('dispatch with nothing to release opens no PR', async () => {
  const github = fakeGitHub();
  assert.equal(await syncReleasePr({
    api: github.api, repo: 'o/r', baseSha: 'base1', plan: null, mode: 'dispatch', log() {},
  }), null);
  assert.ok(github.calls.every(({ method }) => method === 'GET'));
});

test('a refresh for an older main leaves the refreshed release PR alone', async () => {
  const github = fakeGitHub({ openPr: { number: 7, title: 'Release v0.2.0' }, mainSha: 'base2' });
  const number = await syncReleasePr({
    api: github.api, repo: 'o/r', baseSha: 'base1', plan: plan('0.1.0', []), mode: 'refresh', log() {},
  });
  assert.equal(number, null);
  assert.equal(github.state.ref, null);
  assert.equal(github.state.openPr.title, 'Release v0.2.0');
});

test('a dispatch for an older main fails instead of silently opening nothing', async () => {
  const github = fakeGitHub({ mainSha: 'base2' });
  await assert.rejects(syncReleasePr({
    api: github.api, repo: 'o/r', baseSha: 'base1', plan: plan('0.1.0', []), mode: 'dispatch', log() {},
  }), /main moved/);
  assert.equal(github.state.ref, null);
  assert.equal(github.state.openPr, null);
});
