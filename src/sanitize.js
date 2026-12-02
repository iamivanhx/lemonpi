const DIAGNOSTIC_WITHHELD = '[diagnostic withheld]';
const MIN_ENV_SECRET_LENGTH = 8;
const JSON_PUNCTUATION = `[]{}:,+'"-`;
const ORG_ID_NAME = String.raw`(?:organization|org)[_\s-]*id`;
const orgIdName = new RegExp(`^${ORG_ID_NAME}$`, 'i');
const GIT_SSH_REMOTE = String.raw`(?<![A-Z0-9._%+-])git@[A-Z0-9.-]+:[\w.-]+\/[\w.-]+`;
const emailOrOrgId = new RegExp(
  String.raw`(${GIT_SSH_REMOTE})|([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})|\borg[-_][A-Za-z0-9_-]+`,
  'gi',
);

function withoutJsonSource(diagnostic) {
  // V8 may include an excerpt that starts inside a secret value, with no field
  // name to identify it. Keep the error category and safe punctuation, not the excerpt.
  return diagnostic.replace(
    /^(can't parse .+?: )?(?:Unexpected token '(.)', .*|".*") is not valid JSON$/gm,
    (_match, context, token) => (context ?? '') + (token === undefined
      ? 'Invalid JSON'
      : `Unexpected token${JSON_PUNCTUATION.includes(token) ? ` '${token}'` : ''}`),
  );
}

export function jsonParseReason(message) {
  // In a single JSON.parse error, a newline can only come from echoed input.
  // Flatten it here, not in arbitrary multi-line subprocess output.
  return withoutJsonSource(message.replace(/[\r\n\u2028\u2029]/g, ' '));
}

function hasAmbiguousCredential(line) {
  // Exempt only the known safe phrases; a credential elsewhere on the same
  // line must still be detected, including one immediately before the phrase.
  const probe = line
    .replace(/\bUnexpected token '(.)'$/i, (phrase, token) => JSON_PUNCTUATION.includes(token) ? 'JSON syntax error' : phrase)
    .replace(/\bneed auth This command requires you to be logged in\.(?=\s|$)/gi, 'npm login required');
  return /\b(?:credential|token|password|secret|api[\s_-]?key|auth(?:orization)?)\b(?!\s*[:=])\s+\S+/i.test(probe);
}

// Names that contain a credential keyword but hold no credential.
const NON_SECRET_NAMES = new Set(['SSH_AUTH_SOCK']);

function isSecretName(name) {
  if (NON_SECRET_NAMES.has(name.toUpperCase())) return false;
  // Match keywords anywhere in the name, so one-word names such as `_authtoken`
  // or `GITHUBTOKEN` are caught. "author" is the one keyword-bearing word that
  // names no credential, unless it continues as "authorization".
  return /credential|token|password|secret|api[\s._-]*key|auth(?!or(?!i[sz]ation))/i.test(name);
}

function redactFields(diagnostic) {
  const fields = new RegExp(
    String.raw`${GIT_SSH_REMOTE}|(?<![A-Za-z0-9._-])["']?((?:${ORG_ID_NAME}|api\s+keys?)(?![A-Za-z0-9._-])|[A-Za-z0-9._-]+)["']?\s*[:=]\s*`,
    'gi',
  );
  const quoted = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/y;
  let redacted = '';
  let end = 0;
  for (let field; (field = fields.exec(diagnostic));) {
    const name = field[1];
    if (name === undefined || (!isSecretName(name) && !orgIdName.test(name))) continue;

    redacted += diagnostic.slice(end, field.index) + field[0];
    quoted.lastIndex = fields.lastIndex;
    // Only a complete quoted scalar has a reliable end. For unquoted, structured,
    // or truncated values, withhold the rest rather than guessing a delimiter.
    if (!quoted.test(diagnostic)) return redacted + DIAGNOSTIC_WITHHELD;
    redacted += '[redacted]';
    fields.lastIndex = end = quoted.lastIndex;
  }
  return redacted + diagnostic.slice(end);
}

export function sanitizeDiagnostic(value, env = {}) {
  const secrets = Object.entries(env)
    .filter(([key, secret]) => isSecretName(key) && typeof secret === 'string' && secret.length >= MIN_ENV_SECRET_LENGTH)
    .map(([, secret]) => secret)
    .sort((left, right) => right.length - left.length);

  let diagnostic = withoutJsonSource(String(value))
    .replace(/-----BEGIN ([A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?)-----[\s\S]*?(?:-----END \1-----|$)/gi, DIAGNOSTIC_WITHHELD);
  for (const secret of secrets) diagnostic = diagnostic.split(secret).join('[redacted]');

  return redactFields(diagnostic).split(/\r?\n/).map((originalLine) => {
    if (/\bprivate key\b|-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/i.test(originalLine)) {
      return DIAGNOSTIC_WITHHELD;
    }

    let line = originalLine
      .replace(/(https?:\/\/)[^/@\s]+@/gi, '$1[redacted]@')
      // SSH coordinates disambiguate emails and org IDs, but not actual tokens.
      .replace(emailOrOrgId, (_match, remote, email) => remote ?? (email ? '[redacted email]' : '[redacted org ID]'))
      .replace(/\bauthorization\s*:\s*[^\r\n]*/gi, 'Authorization: [redacted]')
      .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
      .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|sk[-_](?:live[-_])?[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g, '[redacted token]')
      .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted token]');

    return hasAmbiguousCredential(line) ? DIAGNOSTIC_WITHHELD : line;
  }).join('\n');
}
