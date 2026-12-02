import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeDiagnostic } from '../src/sanitize.js';

test('credential names match word parts, not ordinary words or the SSH agent socket', () => {
  const socket = '/tmp/ssh-agent-test/agent.42';
  const env = { GIT_AUTHOR_NAME: 'Jane Roe', SSH_AUTH_SOCK: socket };
  const diagnostic = ['author: Jane', 'commit by Jane Roe failed', `connect ENOENT ${socket}`].join('\n');

  assert.equal(sanitizeDiagnostic(diagnostic, env), diagnostic);
  assert.equal(sanitizeDiagnostic(`SSH_AUTH_SOCK=${socket}`, env), `SSH_AUTH_SOCK=${socket}`);
  assert.equal(
    sanitizeDiagnostic('{"vendorAccessToken":"x","APIKey":"y","db.credentials":"z"}'),
    '{"vendorAccessToken":[redacted],"APIKey":[redacted],"db.credentials":[redacted]}',
  );
});

test('one-word credential names in a single case are still redacted', () => {
  assert.equal(sanitizeDiagnostic('accesstoken=abc123'), 'accesstoken=[diagnostic withheld]');
  assert.equal(sanitizeDiagnostic('{"clientsecret": "zzz"}'), '{"clientsecret": [redacted]}');
  assert.equal(
    sanitizeDiagnostic('//registry.npmjs.org/:_authtoken=npm_abcdef'),
    '//registry.npmjs.org/:_authtoken=[diagnostic withheld]',
  );
  assert.equal(sanitizeDiagnostic('authtoken: xyz'), 'authtoken: [diagnostic withheld]');
  assert.equal(sanitizeDiagnostic('"authorization": "x"'), '"authorization": [redacted]');

  const env = { GITHUBTOKEN: 'fixture-github-value', NPM_CONFIG__AUTHTOKEN: 'fixture-npm-value' };
  assert.equal(
    sanitizeDiagnostic('fetch failed with fixture-github-value and fixture-npm-value', env),
    'fetch failed with [redacted] and [redacted]',
  );
});

test('only environment values of at least eight characters are scrubbed from unrelated text', () => {
  const env = { X_TOKEN_LIMIT: '1', APP_SECRET: 'seventh', SERVICE_API_KEY: 'eightchr' };
  const diagnostic = 'E401 after 1 retry on line 12 (seventh check): eightchr';

  assert.equal(sanitizeDiagnostic(diagnostic, env), 'E401 after 1 retry on line 12 (seventh check): [redacted]');
  assert.equal(sanitizeDiagnostic('token="1"', env), 'token=[redacted]');
});

test('Git SSH remotes are visible without disabling email or URL userinfo redaction', () => {
  const command = 'pi install git:git@github.com:earendil-works/pi-review --no-approve';

  assert.equal(sanitizeDiagnostic(command), command);
  assert.equal(sanitizeDiagnostic('Contact git@example.test: login required'), 'Contact [redacted email]: login required');
  assert.equal(sanitizeDiagnostic('Fetch https://fixture-user:fixture-pass@example.test/repo'), 'Fetch https://[redacted]@example.test/repo');
});

test('safe JSON and npm syntax survives without exposing bare credential dumps', () => {
  const parse = `can't parse settings.json: Unexpected token ']', ..."i-footer",]}" is not valid JSON`;
  const npm = 'npm error need auth This command requires you to be logged in.';

  assert.equal(sanitizeDiagnostic(parse), "can't parse settings.json: Unexpected token ']'");
  assert.equal(sanitizeDiagnostic(npm), npm);
  assert.equal(sanitizeDiagnostic('unstructured token output fixture-unstructured-token'), '[diagnostic withheld]');
  assert.equal(sanitizeDiagnostic('need auth fixture-bare-auth'), '[diagnostic withheld]');
});

test('npm login prose can have an ordinary suffix, but not a bare credential', () => {
  const login = 'npm error need auth This command requires you to be logged in.';
  const retry = `${login} (retrying)`;

  assert.equal(sanitizeDiagnostic(retry), retry);
  assert.equal(sanitizeDiagnostic(`${login} token fixture-bare-token`), '[diagnostic withheld]');
});

test('tab-separated credential names still protect unquoted and multiline values', () => {
  assert.equal(
    sanitizeDiagnostic('API\tKey:\n  fixture-first-line\n  fixture-second-line'),
    'API\tKey:\n  [diagnostic withheld]',
  );
  assert.equal(sanitizeDiagnostic('"organization\tid":"fixture-id"'), '"organization\tid":[redacted]');
});

test('Git SSH hosts and slugs are not mistaken for field names or organization IDs', () => {
  for (const host of ['github.com', 'auth.example.test']) {
    const remote = `git@${host}:org-tools/pi-review`;
    assert.equal(sanitizeDiagnostic(remote), remote);
  }
  assert.equal(
    sanitizeDiagnostic('git@github.com:org-tools/ghp_fixtureTokenValue123456789'),
    'git@github.com:org-tools/[redacted token]',
  );
});

test('removing a JSON source excerpt does not consume other diagnostic lines', () => {
  assert.equal(
    sanitizeDiagnostic('"starting install"\n"bad input" is not valid JSON'),
    '"starting install"\nInvalid JSON',
  );
  assert.equal(
    sanitizeDiagnostic(`Unexpected token ']', "[1,]" is not valid JSON\nRetrying\n"bad input" is not valid JSON`),
    "Unexpected token ']'\nRetrying\nInvalid JSON",
  );
});
