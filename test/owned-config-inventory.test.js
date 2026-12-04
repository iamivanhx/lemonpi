import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import { test } from 'node:test';
import { ownedItems, shippedFiles } from './helpers/owned-config-fixture.js';
import { ownedConfig } from '../src/owned-config/manifest.js';

// The single deliberate comparison against production: the hand-written test inventory
// must list exactly what the manifest ships, in the same order.
test('the test inventory matches the shipped files and owned items in the manifest', async () => {
  assert.deepEqual(
    ownedConfig.filter(({ kind }) => kind === 'shipped-file').map(({ path }) => path),
    shippedFiles,
  );
  assert.deepEqual(ownedConfig.flatMap((entry) => entry.kind === 'settings-config'
    ? [entry.defaultModel.name, entry.compaction.name]
    : [entry.name]), ownedItems);
  for (const path of shippedFiles) {
    await access(new URL(`../src/owned-config/shipped-content/${path}`, import.meta.url));
  }
});
