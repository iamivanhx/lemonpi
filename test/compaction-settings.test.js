import assert from 'node:assert/strict';
import { access, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { run } from '../src/cli.js';
import { catalog } from '../src/packages/catalog.js';
import { createFakeHost } from './helpers/fake-host.js';
import { seedOwnedConfigFixture } from './helpers/owned-config-fixture.js';

for (const command of ['install', 'update']) {
  test(`${command} repairs only missing and below-floor OpenAI compaction reserves`, async (t) => {
    const fake = createFakeHost(t);
    await seedOwnedConfigFixture(fake, { globalSettings: false });
    const modelOverrides = {
      'openai/gpt-6.2-sol': { keepRecentTokens: 7000 },
      'openai/gpt-6.1-terra': { reserveTokens: 144383 },
      'openai/gpt-6-luna': { reserveTokens: 150000, keepRecentTokens: 8000 },
      'openai-codex/gpt-6.2-astra': { reserveTokens: 16384 },
      'openai/another-model': { reserveTokens: 9000 },
      'local/unowned-model': null,
    };
    const settings = {
      packages: catalog.map(({ source }) => source),
      defaultProvider: 'claude-code',
      defaultModel: 'claude-opus-5-5',
      theme: 'dark',
      compaction: { enabled: false, reserveTokens: 17000, keepRecentTokens: 5000, modelOverrides },
    };
    await fake.writeGlobalSettings(settings);
    await fake.writeProjectSettings({
      compaction: { modelOverrides: { 'openai/gpt-6.2-astra': { reserveTokens: 18000 } } },
    });
    const target = join(fake.piCodingAgentDir, 'settings.json');
    const project = join(fake.cwd, '.pi', 'settings.json');
    const before = await readFile(target);
    const projectBefore = await readFile(project);
    const modelsPath = join(fake.piCodingAgentDir, 'models.json');
    const modelsBefore = await readFile(modelsPath);

    assert.equal(await run(['status'], fake.host), 1, fake.stdout.text);
    assert.match(fake.stdout.text, /OpenAI compaction reserves \(settings\.json\): drift/);
    assert.equal(await run([command, '--dry-run'], fake.host), 0, fake.stdout.text);
    assert.match(fake.stdout.text, /OpenAI compaction reserves \(settings\.json\): would/);
    assert.deepEqual(await readFile(target), before);

    assert.equal(await run([command], fake.host), 0, fake.stdout.text);
    assert.deepEqual(await fake.readGlobalSettings(), {
      ...settings,
      compaction: {
        ...settings.compaction,
        modelOverrides: {
          ...modelOverrides,
          'openai/gpt-6.2-astra': { reserveTokens: 144384 },
          'openai/gpt-6.2-sol': { keepRecentTokens: 7000, reserveTokens: 144384 },
          'openai/gpt-6.1-terra': { reserveTokens: 144384 },
        },
      },
    });
    assert.deepEqual(await readFile(project), projectBefore);
    assert.deepEqual(await readFile(modelsPath), modelsBefore);
    const backupRoot = join(fake.piCodingAgentDir, 'lemonpi-backups');
    const [backupRun] = await readdir(backupRoot);
    const backup = join(backupRoot, backupRun, 'settings.json');
    assert.deepEqual(await readFile(backup), before);

    const outputStart = fake.stdout.text.length;
    assert.equal(await run(['status'], fake.host), 0, fake.stdout.text);
    assert.match(fake.stdout.text.slice(outputStart), /OpenAI compaction reserves \(settings\.json\): ok/);
    const { mtimeNs } = await stat(target, { bigint: true });
    assert.equal(await run(['install'], fake.host), 0, fake.stdout.text);
    assert.equal((await stat(target, { bigint: true })).mtimeNs, mtimeNs, 'matching settings are not rewritten');
    assert.deepEqual(await readFile(backup), before, 'a no-op does not replace the backup');
  });
}

test('a reserve-only repair preserves exact numbers outside its owned leaves', async (t) => {
  const fake = createFakeHost(t);
  const target = join(fake.piCodingAgentDir, 'settings.json');
  await writeFile(target, `{
    "packages": ${JSON.stringify(catalog.map(({ source }) => source))},
    "defaultProvider": "claude-code",
    "defaultModel": "claude-opus-5-5",
    "extension": {"accountId": 9007199254740993},
    "compaction": {"modelOverrides": {
      "openai/gpt-6.2-sol": {"keepRecentTokens": 1e400},
      "openai/gpt-6-luna": {"reserveTokens": 1.5e5}
    }}
  }`);

  assert.equal(await run(['install'], fake.host), 0, fake.stdout.text);
  const saved = await readFile(target, 'utf8');
  assert.match(saved, /"accountId":\s*9007199254740993/);
  assert.match(saved, /"keepRecentTokens":\s*1e400/);
  assert.match(saved, /"reserveTokens":\s*1\.5e5/);
  assert.equal(JSON.parse(saved).compaction.modelOverrides['openai/gpt-6.2-sol'].reserveTokens, 144384);
});

const managedKey = 'openai/gpt-6-luna';
const override = (entry) => ({ modelOverrides: { [managedKey]: entry } });
for (const [label, compaction, diagnostic] of [
  ['compaction container', null, 'compaction must be an object'],
  ['modelOverrides container', { modelOverrides: [] }, 'compaction.modelOverrides must be an object'],
  ['managed model entry', override(false), `compaction.modelOverrides["${managedKey}"] must be an object`],
  ...[null, 'private-invalid-value', -1, 0.5, 2 ** 53].map((reserveTokens) => [
    `reserve value ${JSON.stringify(reserveTokens)}`,
    override({ reserveTokens }),
    `compaction.modelOverrides["${managedKey}"].reserveTokens must be a non-negative safe integer`,
  ]),
]) {
  test(`invalid ${label} is reported as a failure without writing settings`, async (t) => {
    const fake = createFakeHost(t);
    await seedOwnedConfigFixture(fake, { globalSettings: false });
    await fake.writeGlobalSettings({
      packages: catalog.map(({ source }) => source),
      defaultProvider: 'local', // Even the default-model repair must not rewrite this file.
      defaultModel: 'my-model',
      compaction,
    });
    const target = join(fake.piCodingAgentDir, 'settings.json');
    const before = await readFile(target);
    const { mtimeNs } = await stat(target, { bigint: true });

    for (const args of [['status'], ['install', '--dry-run'], ['install'], ['update']]) {
      const outputStart = fake.stdout.text.length;
      assert.equal(await run(args, fake.host), args.includes('--dry-run') ? 0 : 2, args.join(' '));
      const output = fake.stdout.text.slice(outputStart);
      assert.ok(output.includes(diagnostic), output);
      assert.match(output, args[0] === 'status' ? /settings\.json\): failed/ : /Failed:/);
      assert.doesNotMatch(output, /private-invalid-value/);
      assert.deepEqual(await readFile(target), before);
      assert.equal((await stat(target, { bigint: true })).mtimeNs, mtimeNs);
    }
    await assert.rejects(access(join(fake.piCodingAgentDir, 'lemonpi-backups')), { code: 'ENOENT' });
  });
}
