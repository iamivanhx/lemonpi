import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { mergeModelsConfig } from '../../src/owned-config/models-config.js';

// The expected owned-config inventory, written by hand on purpose: it must not be
// derived from src/owned-config/manifest.js, or the tests would confirm themselves.
// test/owned-config-inventory.test.js is the one place that checks it against production.

export const shippedFiles = Object.freeze([
  'agents/Explore.md',
  'agents/Plan.md',
  'agents/explorer.md',
  'agents/general-purpose.md',
  'extensions/pi-footer.json',
  'subagents.json',
  'tasks-config.json',
]);

export const skillsAgentFiles = Object.freeze([
  'agents/implementer.md',
  'agents/merger.md',
  'agents/researcher.md',
  'agents/reviewer.md',
  'agents/scout.md',
  'agents/skeptic.md',
  'agents/transcript-auditor.md',
  'agents/verifier.md',
]);

export const defaultModelItem = 'default model (claude-code/claude-opus-5-5)';
export const modelsConfigItem = 'OpenAI models (models.json)';
export const compactionItem = 'OpenAI compaction reserves (settings.json)';
export const shippedCompaction = {
  modelOverrides: {
    'openai/gpt-6.2-astra': { reserveTokens: 144384 },
    'openai/gpt-6.2-sol': { reserveTokens: 144384 },
    'openai/gpt-6.1-terra': { reserveTokens: 144384 },
    'openai/gpt-6-luna': { reserveTokens: 144384 },
  },
};

// Every owned item's display name, in manifest order.
export const ownedItems = Object.freeze([
  defaultModelItem,
  compactionItem,
  modelsConfigItem,
  ...shippedFiles,
]);

export async function seedOwnedConfigFixture(fake, { globalSettings = true } = {}) {
  if (globalSettings) {
    const settings = await fake.readGlobalSettings();
    await fake.writeGlobalSettings({
      ...settings,
      defaultProvider: 'claude-code',
      defaultModel: 'claude-opus-5-5',
      compaction: shippedCompaction,
    });
  }
  await writeFile(join(fake.piCodingAgentDir, 'models.json'), `${JSON.stringify(mergeModelsConfig({}), null, 2)}\n`);
  for (const path of shippedFiles) {
    const contents = await readFile(new URL(`../../src/owned-config/shipped-content/${path}`, import.meta.url));
    const target = join(fake.piCodingAgentDir, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents);
  }
}
