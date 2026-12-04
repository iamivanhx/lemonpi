// Shared rules for one release decision file under .changesets/.
export const directory = '.changesets/';
export const decisionPath = /^\.changesets\/[a-z0-9]+(?:-[a-z0-9]+)*\.json$/u;
export const bumpsByIncreasingSeverity = ['patch', 'minor', 'major'];

// Returns { bump, description? } or throws, naming the file.
export function parseDecision(bytes, path) {
  const label = JSON.stringify(path);
  let decision;
  try {
    decision = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error(`Changeset ${label} must contain valid UTF-8 JSON.`);
  }
  if (decision && typeof decision === 'object' && !Array.isArray(decision)) {
    const { bump, description } = decision;
    const fieldCount = Object.keys(decision).length;
    if (bump === 'none' && fieldCount === 1) return { bump };
    if (bumpsByIncreasingSeverity.includes(bump) && typeof description === 'string' && description.trim() && fieldCount === 2) {
      return { bump, description: description.trim() };
    }
  }
  throw new Error(`Invalid changeset ${label}; use {"bump":"none"} or patch, minor, or major with a nonblank description.`);
}
