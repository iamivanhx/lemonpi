import assert from 'node:assert/strict';

export function frontMatterOf(contents, agent) {
  const frontMatter = contents.match(/^---\s*\n([\s\S]*?)\n---/);
  assert.ok(frontMatter, `${agent} has front matter`);
  return (key) => frontMatter[1].match(new RegExp(`^${key}:\\s*(.*?)\\s*$`, 'm'))?.[1];
}
