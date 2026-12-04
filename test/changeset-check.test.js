import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const check = fileURLToPath(new URL('../.github/scripts/check-changeset.mjs', import.meta.url));
const pending = '.changesets/already-on-main.json';
const note = '{"bump":"patch","description":"Keep local extensions enabled during updates."}';

function runCheckForPr(t, change, {
  author = { id: 17, type: 'User' }, branch = 'topic', headRepo = 11,
  botId = '42', base = 'main', hasPending = true, hasChangelog = false,
  baseAdvances = false, eventMatchesMerge = true,
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'lemonpi-changeset-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = (path, text) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const commit = (name) => {
    git('add', '-A');
    git('commit', '--allow-empty', '-qm', name);
  };
  git('init', '-qb', base);
  if (hasPending) write(pending, note);
  if (hasChangelog) write('CHANGELOG.md', 'Previous release');
  commit('Base');
  git('switch', '-qc', branch);
  write('CHANGELOG.md', 'New changelog');
  change({ write, git, dir });
  commit('Proposed change');
  const headSha = git('rev-parse', 'HEAD');
  git('switch', '-q', base);
  if (baseAdvances) {
    write('.changesets/base-advanced.json', note);
    commit('Another PR merged while the topic was open');
  }
  const baseSha = git('rev-parse', 'HEAD');
  git('merge', '-q', '--no-ff', '--no-edit', branch);
  const mergeSha = git('rev-parse', 'HEAD');

  const event = join(dir, 'event.json');
  writeFileSync(event, JSON.stringify({
    pull_request: {
      title: 'Release v0.1.0',
      user: author,
      base: { ref: base, repo: { id: 11 }, sha: baseSha },
      head: { ref: branch, repo: { id: headRepo }, sha: eventMatchesMerge ? headSha : baseSha },
    },
  }));
  const result = spawnSync(process.execPath, [check], {
    cwd: dir,
    env: {
      ...process.env,
      GITHUB_SHA: baseSha,
      GITHUB_EVENT_PATH: event,
      LEMONPI_PR_MERGE_SHA: mergeSha,
      LEMONPI_RELEASE_BOT_ID: botId,
    },
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  return { status: result.status, output: result.stdout + result.stderr };
}

test('PR check accepts a new release decision against the PR base', (t) => {
  const result = runCheckForPr(t, ({ write }) => write('.changesets/new-decision.json', note));
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /new-decision\.json/);
});

for (const bump of ['minor', 'major', 'none']) {
  test(`PR check accepts a new ${bump} decision`, (t) => {
    const decision = bump === 'none' ? { bump } : { bump, description: 'Support another installation flow.' };
    const result = runCheckForPr(t, ({ write }) => write('.changesets/new-decision.json', JSON.stringify(decision)));
    assert.equal(result.status, 0, result.output);
  });
}

test('PR check rejects a fetched merge that is not for the event revision', (t) => {
  const result = runCheckForPr(t, ({ write }) => write('.changesets/new-decision.json', note), { eventMatchesMerge: false });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /does not match the pull request event/);
});

test('PR check fails when all changesets came from the base, even after it advances', (t) => {
  const result = runCheckForPr(t, () => {}, { baseAdvances: true });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /Add a new changeset/);
});

test('PR check fails when a PR moves an existing decision to a new name', (t) => {
  const result = runCheckForPr(t, ({ git }) => git('mv', pending, '.changesets/renamed.json'));
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /cannot modify or remove existing changesets/);
});

for (const [label, invalid] of [
  ['unsupported bump', '{"bump":"feature","description":"A new feature."}'],
  ['blank description', '{"bump":"patch","description":"   "}'],
  ['missing description', '{"bump":"patch"}'],
  ['no-release with a description', '{"bump":"none","description":"A change."}'],
  ['malformed JSON', '{"bump":'],
]) {
  test(`PR check rejects ${label} even alongside a valid new decision`, (t) => {
    const result = runCheckForPr(t, ({ write }) => {
      write('.changesets/good-decision.json', note);
      write('.changesets/invalid-decision.json', invalid);
    });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /invalid-decision\.json/);
  });
}

test('PR check rejects a new changeset symlink to a valid decision', (t) => {
  const result = runCheckForPr(t, ({ dir }) => symlinkSync('already-on-main.json', join(dir, '.changesets/linked.json')));
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /must be a regular file/);
});

const release = { author: { id: 42, type: 'Bot' }, branch: 'release/lemonpi' };

for (const [label, overrides] of [
  ['a maintainer copying the release title and branch', { author: { id: 17, type: 'User' } }],
  ['a different bot', { author: { id: 43, type: 'Bot' } }],
  ['a fork with the release branch name', { headRepo: 21 }],
  ['a different branch', { branch: 'topic' }],
  ['a different base', { base: 'next' }],
  ['an unset release bot ID', { botId: '' }],
]) {
  test(`PR check does not exempt ${label}`, (t) => {
    const result = runCheckForPr(t, () => {}, { ...release, ...overrides, hasPending: false });
    assert.equal(result.status, 1, result.output);
    assert.match(result.output, /Add a new changeset/);
  });
}

test('PR check exempts the configured release bot consuming changesets', (t) => {
  const result = runCheckForPr(t, ({ git }) => git('rm', pending), release);
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /generated release PR/);
});

test('PR check exempts the first release when there are no pending changesets', (t) => {
  const result = runCheckForPr(t, () => {}, { ...release, hasPending: false });
  assert.equal(result.status, 0, result.output);
  assert.match(result.output, /generated release PR/);
});

test('PR check does not exempt a later release unless it consumes changesets', (t) => {
  const result = runCheckForPr(t, () => {}, { ...release, hasPending: false, hasChangelog: true });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /later release PR must consume/);
});

test('PR check does not exempt a stale release PR missing a newly merged changeset', (t) => {
  const result = runCheckForPr(t, ({ git }) => git('rm', pending), { ...release, baseAdvances: true });
  assert.equal(result.status, 1, result.output);
  assert.match(result.output, /release PR must consume/);
});
