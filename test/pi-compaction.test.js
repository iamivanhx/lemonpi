import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { run } from '../src/cli.js';
import { catalog } from '../src/packages/catalog.js';
import { createFakeHost } from './helpers/fake-host.js';

const piSdk = process.env.LEMONPI_PI_SDK;

test('Pi compacts each shipped openai model just above 905,616 estimated tokens', {
  skip: !piSdk && 'Set LEMONPI_PI_SDK to an installed Pi SDK entry point',
}, async (t) => {
  const { SettingsManager, shouldCompact } = await import(pathToFileURL(resolve(piSdk)));
  const fake = createFakeHost(t);
  await fake.writeGlobalSettings({ packages: catalog.map(({ source }) => source) });
  assert.equal(await run(['install'], fake.host), 0, fake.stdout.text);

  const settings = SettingsManager.create(fake.cwd, fake.piCodingAgentDir);
  const models = JSON.parse(await readFile(join(fake.piCodingAgentDir, 'models.json'), 'utf8'));
  for (const id of ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']) {
    await t.test(`openai/${id}`, () => {
      const { contextWindow, maxTokens } = models.providers.openai.modelOverrides[id];
      const compaction = settings.getCompactionSettings({ provider: 'openai', id });
      assert.equal(contextWindow, 1050000);
      assert.equal(maxTokens, 128000);
      assert.equal(compaction.enabled, true);
      assert.equal(shouldCompact(905616, contextWindow, compaction), false);
      assert.equal(shouldCompact(905617, contextWindow, compaction), true);
    });
  }
});
