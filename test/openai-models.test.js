import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../src/cli.js';
import { mergeModelsConfig } from '../src/owned-config/models-config.js';
import { openaiModels } from '../src/owned-config/openai-models.js';
import { createFakeHost } from './helpers/fake-host.js';
import { seedOwnedConfigFixture as seedFixture } from './helpers/owned-config-fixture.js';

async function seedOwnedConfigFixture(fake) {
  await fake.writeGlobalSettings({});
  await seedFixture(fake);
}

const name = 'OpenAI models (models.json)';
const backupStamp = '2026-10-26T12-00-00.000Z';

function model(provider, id) {
  const config = openaiModels.providers[provider];
  return config.modelOverrides[id];
}

test('OpenAI models use documented API limits, reasoning efforts, modalities and tiered Standard prices', () => {
  const expected = [
    ['gpt-6.2-astra', 8, 40, 0.4, 10, false],
    ['gpt-6.2-sol', 2, 10, 0.1, 2.5, false],
    ['gpt-6.1-terra', 1, 5, 0.05, 1.25, true],
    ['gpt-6-luna', 0.1, 0.5, 0.01, 0.125, true],
  ];
  for (const [id, input, output, cacheRead, cacheWrite, none] of expected) {
    const api = model('openai', id);
    assert.equal(api.contextWindow, 1050000, id);
    assert.equal(api.maxTokens, 128000);
    assert.deepEqual(api.input, ['text', 'image']);
    assert.equal(api.reasoning, true);
    assert.deepEqual(api.thinkingLevelMap, {
      off: none ? 'none' : null, minimal: null,
      low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max',
    });
    assert.deepEqual(api.cost, {
      input, output, cacheRead, cacheWrite,
      tiers: [{ inputTokensAbove: 272000, input: input * 2, output: output * 1.5, cacheRead: cacheRead * 2, cacheWrite: cacheWrite * 2 }],
    });
    assert.equal(model('openai-codex', id).contextWindow, ['gpt-6.2-sol', 'gpt-6.1-terra'].includes(id) ? 500000 : 272000);
  }
  for (const provider of Object.values(openaiModels.providers)) {
    assert.equal(provider.apiKey, undefined);
    assert.equal(provider.baseUrl, undefined);
    assert.equal(provider.models, undefined, 'Pi 1.6.0 bundles all four; overrides keep catalog transport and compat');
    for (const override of Object.values(provider.modelOverrides)) {
      assert.equal(override.api, undefined);
      assert.equal(override.compat, undefined);
    }
  }
});

test('merging removes the Terra definition an earlier lemonpi wrote, so the built-in model is not replaced', () => {
  const written = (subscription) => ({
    id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', reasoning: true, input: ['text', 'image'],
    contextWindow: subscription ? 272000 : 1050000, maxTokens: 128000, thinkingLevelMap: {}, cost: {},
    api: subscription ? 'openai-codex-responses' : 'openai-responses', compat: { supportsStrictMode: true },
  });
  const existing = {
    providers: {
      openai: { apiKey: '$KEY', models: [written(false), { id: 'private' }] },
      'openai-codex': { models: [written(true)] },
    },
  };
  const merged = mergeModelsConfig(existing);
  assert.deepEqual(merged.providers.openai.models, [{ id: 'private' }]);
  assert.equal(merged.providers.openai.apiKey, '$KEY');
  assert.equal(Object.hasOwn(merged.providers['openai-codex'], 'models'), false);
  assert.deepEqual(mergeModelsConfig(merged), merged);
  assert.equal(existing.providers.openai.models.length, 2, 'input must not be mutated');
});

test('merging owns only declared metadata, preserves user models, endpoints, credentials and extra fields', () => {
  const existing = {
    $schema: 'https://pi.dev/schemas/models.schema.json',
    providers: {
      other: { baseUrl: 'http://localhost:1234', models: [{ id: 'local' }] },
      openai: {
        apiKey: '$MY_OPENAI_KEY', baseUrl: 'https://proxy.example/v1', headers: { custom: 'keep' },
        models: [{ id: 'private' }, { id: 'gpt-6.1-terra', contextWindow: 1, headers: { extra: 'keep' } }],
        modelOverrides: { 'gpt-6.2-astra': { contextWindow: 1, compat: { supportsToolSearch: true } }, custom: { maxTokens: 100 } },
      },
    },
  };
  const snapshot = structuredClone(existing);
  const merged = mergeModelsConfig(existing);
  assert.deepEqual(existing, snapshot, 'input must not be mutated');
  assert.deepEqual(merged.providers.other, existing.providers.other);
  const api = merged.providers.openai;
  assert.equal(api.apiKey, '$MY_OPENAI_KEY');
  assert.equal(api.baseUrl, 'https://proxy.example/v1');
  assert.deepEqual(api.headers, { custom: 'keep' });
  assert.deepEqual(api.models, existing.providers.openai.models, 'a user-owned Terra definition is left alone');
  assert.deepEqual(api.modelOverrides['gpt-6.2-astra'].compat, { supportsToolSearch: true });
  assert.deepEqual(api.modelOverrides.custom, { maxTokens: 100 });
  assert.deepEqual(mergeModelsConfig(merged), merged);
});

for (const command of ['install', 'update']) {
  test(`${command} adds models.json, backs up changes privately, and is idempotent`, async (t) => {
    const fake = createFakeHost(t);
    const target = join(fake.piCodingAgentDir, 'models.json');
    assert.equal(await run([command], fake.host), 0, fake.stdout.text);
    const initial = await readFile(target);
    assert.deepEqual(JSON.parse(initial), openaiModels);
    const drifted = JSON.parse(initial);
    drifted.providers.openai.apiKey = '$CUSTOM_KEY';
    drifted.providers.openai.modelOverrides['gpt-6.2-astra'].contextWindow = 1;
    const before = `\uFEFF${JSON.stringify(drifted)}`;
    await writeFile(target, before);
    await chmod(target, 0o600);
    assert.equal(await run([command], fake.host), 0, fake.stdout.text);
    assert.equal((await stat(target)).mode & 0o777, 0o600);
    const backup = join(fake.piCodingAgentDir, 'lemonpi-backups', backupStamp, 'models.json');
    assert.equal(await readFile(backup, 'utf8'), before);
    assert.equal((await stat(backup)).mode & 0o777, 0o600);
    const corrected = JSON.parse(await readFile(target, 'utf8'));
    assert.equal(corrected.providers.openai.apiKey, '$CUSTOM_KEY');
    assert.equal(corrected.providers.openai.modelOverrides['gpt-6.2-astra'].contextWindow, 1050000);
    const mtime = (await stat(target)).mtimeMs;
    assert.equal(await run([command], fake.host), 0, fake.stdout.text);
    assert.equal((await stat(target)).mtimeMs, mtime);
    assert.ok(!fake.stdout.text.includes('$CUSTOM_KEY'));
  });
}

// The four overrides emitted by 669605b^, before #55 replaced these IDs.
const retiredModelIds = ['gpt-6-astra', 'gpt-6.1-sol'];
const openaiProviders = ['openai', 'openai-codex'];
function pre55Overrides(provider) {
  const metadata = {
    reasoning: true, input: ['text', 'image'], maxTokens: 128000,
    thinkingLevelMap: { off: null, minimal: null, low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' },
  };
  return {
    'gpt-6-astra': {
      ...metadata, name: 'GPT-6 Astra', contextWindow: provider === 'openai' ? 1050000 : 272000,
      cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5,
        tiers: [{ inputTokensAbove: 272000, input: 20, output: 75, cacheRead: 2, cacheWrite: 25 }] },
    },
    'gpt-6.1-sol': {
      ...metadata, name: 'GPT-6.1 Sol', contextWindow: provider === 'openai' ? 1050000 : 500000,
      cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5,
        tiers: [{ inputTokensAbove: 272000, input: 4, output: 15, cacheRead: 0.2, cacheWrite: 5 }] },
    },
  };
}

test('status names the pre-#55 overrides that install removes after backing up models.json', async (t) => {
  const fake = createFakeHost(t);
  const target = join(fake.piCodingAgentDir, 'models.json');
  const backup = join(fake.piCodingAgentDir, 'lemonpi-backups', backupStamp, 'models.json');
  assert.equal(await run(['install'], fake.host), 0, fake.stdout.text);
  const current = JSON.parse(await readFile(target));
  const withRetired = structuredClone(current);
  for (const provider of openaiProviders) {
    Object.assign(withRetired.providers[provider].modelOverrides, pre55Overrides(provider));
  }
  const before = Buffer.from(`\uFEFF${JSON.stringify(withRetired)}\r\n`);
  await writeFile(target, before);

  const statusOffset = fake.stdout.text.length;
  assert.equal(await run(['status'], fake.host), 1, fake.stdout.text.slice(statusOffset));
  const modelsLine = fake.stdout.text.slice(statusOffset).split('\n').find((line) => line.includes(`${name}: drift`));
  assert.ok(modelsLine, fake.stdout.text.slice(statusOffset));
  for (const provider of openaiProviders) {
    for (const id of retiredModelIds) assert.ok(modelsLine.includes(`${provider}/${id}`), modelsLine);
  }
  assert.doesNotMatch(modelsLine, /GPT-6 Astra|GPT-6\.1 Sol|1050000/);
  assert.deepEqual(await readFile(target), before);
  await assert.rejects(readFile(backup), { code: 'ENOENT' });

  assert.equal(await run(['install'], fake.host), 0, fake.stdout.text);
  assert.deepEqual(JSON.parse(await readFile(target)), current);
  assert.deepEqual(await readFile(backup), before);
  const afterOffset = fake.stdout.text.length;
  assert.equal(await run(['status'], fake.host), 0, fake.stdout.text.slice(afterOffset));
  assert.ok(fake.stdout.text.slice(afterOffset).includes(`${name}: ok`));
});

test('user-extended retired overrides are not drift and survive a models.json rewrite', async (t) => {
  const fake = createFakeHost(t);
  const target = join(fake.piCodingAgentDir, 'models.json');
  assert.equal(await run(['install'], fake.host), 0, fake.stdout.text);
  const kept = JSON.parse(await readFile(target));
  const api = pre55Overrides('openai');
  api['gpt-6-astra'].compat = { supportsToolSearch: true };
  api['gpt-6.1-sol'].cost.customRate = 1;
  const codex = pre55Overrides('openai-codex');
  codex['gpt-6-astra'].cost.tiers[0].customRate = 3;
  Object.assign(kept.providers.openai.modelOverrides, api, { custom: { maxTokens: 100 } });
  kept.providers['openai-codex'].modelOverrides['gpt-6-astra'] = codex['gpt-6-astra'];
  kept.providers.other = { baseUrl: 'http://localhost:1234', modelOverrides: pre55Overrides('openai') };
  const bytes = JSON.stringify(kept);
  await writeFile(target, bytes);
  const statusOffset = fake.stdout.text.length;
  assert.equal(await run(['status'], fake.host), 0, fake.stdout.text.slice(statusOffset));
  assert.ok(fake.stdout.text.slice(statusOffset).includes(`${name}: ok`));
  assert.equal(await readFile(target, 'utf8'), bytes);

  const withRetired = structuredClone(kept);
  withRetired.providers['openai-codex'].modelOverrides['gpt-6.1-sol'] = { ...codex['gpt-6.1-sol'], maxTokens: 100 };
  await writeFile(target, JSON.stringify(withRetired));
  const mixedOffset = fake.stdout.text.length;
  assert.equal(await run(['status'], fake.host), 1, fake.stdout.text.slice(mixedOffset));
  const mixedOutput = fake.stdout.text.slice(mixedOffset);
  assert.match(mixedOutput, /openai-codex\/gpt-6\.1-sol/);
  assert.doesNotMatch(mixedOutput, /gpt-6-astra|openai\/gpt-6\.1-sol/);
  assert.equal(await run(['install'], fake.host), 0, fake.stdout.text);
  assert.deepEqual(JSON.parse(await readFile(target)), kept);
  assert.equal(await run(['status'], fake.host), 0);
});

test('malformed retired overrides fail without rewriting models.json', async (t) => {
  const fake = createFakeHost(t);
  const target = join(fake.piCodingAgentDir, 'models.json');
  assert.equal(await run(['install'], fake.host), 0, fake.stdout.text);
  const config = JSON.parse(await readFile(target));
  for (const invalid of [null, [], { cost: 5 }, { cost: { tiers: 5 } }]) {
    config.providers.openai.modelOverrides['gpt-6-astra'] = invalid;
    const before = JSON.stringify(config);
    await writeFile(target, before);
    for (const command of ['status', 'install']) {
      const outputOffset = fake.stdout.text.length;
      assert.equal(await run([command], fake.host), 2, fake.stdout.text.slice(outputOffset));
      assert.ok(fake.stdout.text.slice(outputOffset).includes('models.json unreadable or invalid; not changed'));
      assert.equal(await readFile(target, 'utf8'), before);
    }
  }
});

test('status detects metadata drift, ignores formatting and extra fields, and never writes models.json', async (t) => {
  const fake = createFakeHost(t);
  await seedOwnedConfigFixture(fake);
  const target = join(fake.piCodingAgentDir, 'models.json');
  const config = mergeModelsConfig({ extra: 'secret-not-in-output' });
  const bytes = `\uFEFF${JSON.stringify(config)}`;
  await writeFile(target, bytes);
  assert.equal(await run(['status'], fake.host), 1); // Packages remain missing.
  assert.ok(fake.stdout.text.includes(`- ${name}: ok`), fake.stdout.text);
  assert.equal(await readFile(target, 'utf8'), bytes);
  config.providers['openai-codex'].modelOverrides['gpt-6-luna'].thinkingLevelMap.max = null;
  await writeFile(target, JSON.stringify(config));
  const outputOffset = fake.stdout.text.length;
  await run(['status'], fake.host);
  assert.ok(fake.stdout.text.slice(outputOffset).includes(`${name}: drift`), fake.stdout.text);
  assert.ok(!fake.stdout.text.includes('secret-not-in-output'));
});

for (const contents of ['{ "apiKey": "secret-never-print",', 'null', '[]', '{"providers":[]}', '{"providers":{"openai":{"models":{}}}}']) {
  test(`invalid models.json is preserved without leaking its contents: ${contents.slice(0, 20)}`, async (t) => {
    const fake = createFakeHost(t);
    await seedOwnedConfigFixture(fake);
    const target = join(fake.piCodingAgentDir, 'models.json');
    await writeFile(target, contents);
    for (const args of [['install'], ['install', '--dry-run'], ['status'], ['doctor']]) {
      const code = await run(args, fake.host);
      if (args.includes('--dry-run')) assert.equal(code, 0); // Existing preview exit policy.
      else assert.equal(code, 2);
      assert.equal(await readFile(target, 'utf8'), contents);
    }
    assert.ok(!fake.stdout.text.includes('secret-never-print'));
    assert.ok(fake.stdout.text.includes('models.json unreadable or invalid; not changed'));
  });
}

test('models dry-run previews changes without writes; a symlink install writes through and keeps the link', async (t) => {
  const fake = createFakeHost(t);
  await seedOwnedConfigFixture(fake);
  const target = join(fake.piCodingAgentDir, 'models.json');
  const external = join(fake.home, 'external-models.json');
  const original = '{"providers":{"other":{"models":[{"id":"user"}]}}}';
  await writeFile(external, original);
  await rm(target);
  await symlink(external, target);
  const before = (await stat(external)).mtimeMs;
  assert.equal(await run(['install', '--dry-run'], fake.host), 0, fake.stdout.text);
  assert.equal(await readFile(external, 'utf8'), original);
  assert.equal((await stat(external)).mtimeMs, before);
  assert.ok(fake.stdout.text.includes('would configure OpenAI models'));
  assert.equal(await run(['install'], fake.host), 0, fake.stdout.text);
  assert.equal(await readlink(target), external);
  assert.equal((await lstat(target)).isSymbolicLink(), true);
  assert.equal(JSON.parse(await readFile(external)).providers.other.models[0].id, 'user');
  assert.equal(await readFile(join(fake.piCodingAgentDir, 'lemonpi-backups', backupStamp, 'models.json'), 'utf8'), original);
});

test('a models backup failure preserves the target and reports a required failure', async (t) => {
  const fake = createFakeHost(t, { writeFailures: ({ agentDir }) => [join(agentDir, 'lemonpi-backups')] });
  await seedOwnedConfigFixture(fake);
  const target = join(fake.piCodingAgentDir, 'models.json');
  await writeFile(target, '{}');
  assert.equal(await run(['install'], fake.host), 2, fake.stdout.text);
  assert.equal(await readFile(target, 'utf8'), '{}');
  assert.ok(fake.stdout.text.includes(`${name}: backup failed; not changed`));
  assert.ok(!(await readdir(fake.piCodingAgentDir)).some((entry) => entry.endsWith('.tmp')));
});

test('a directory at models.json fails safely while later shipped files are installed', async (t) => {
  const fake = createFakeHost(t);
  await mkdir(join(fake.piCodingAgentDir, 'models.json'));
  assert.equal(await run(['install'], fake.host), 2);
  assert.ok(fake.stdout.text.includes('models.json: EISDIR'), fake.stdout.text);
  assert.equal((await stat(join(fake.piCodingAgentDir, 'agents/explorer.md'))).isFile(), true);
});
