import { join } from 'node:path';
import { sanitizeDiagnostic } from '../sanitize.js';
import { readShippedContent } from './bundled-data.js';
import { applyCompactionReserves, planCompactionReserves } from './compaction-settings.js';
import { ownedConfig } from './manifest.js';
import { inspectModelsConfig, installModelsConfig } from './models-config.js';
import { writeOwnedFile } from './writer.js';

function item(descriptor, outcome, reason, env) {
  return {
    name: descriptor.name,
    kind: 'inventory',
    outcome,
    ...(reason === undefined ? {} : { reason: sanitizeDiagnostic(reason, env) }),
  };
}

function missing(descriptor, env) {
  return item(descriptor, 'drift', 'missing — `install` adds it', env);
}

function differs(descriptor, env) {
  return item(descriptor, 'drift', 'differs from shipped — `install` restores it', env);
}

function unknownSettings(descriptor, env) {
  return item(descriptor, 'unknown', 'Pi settings unreadable', env);
}

function failedFile(descriptor, code, env) {
  const safeCode = typeof code === 'string' && /^(?:E[A-Z0-9_]+|ERR_[A-Z0-9_]+|UNKNOWN)$/.test(code)
    ? code
    : 'UNKNOWN';
  return item(descriptor, 'failed', `${descriptor.path}: ${safeCode}`, env);
}

function parseSettings(contents) {
  if (typeof contents !== 'string') return null;
  let settings;
  try {
    settings = JSON.parse(contents.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)
      || (settings.packages !== undefined && !Array.isArray(settings.packages))) {
    return null;
  }
  return settings;
}

function defaultModelMatches(settings, model) {
  return settings.defaultProvider === model.provider && settings.defaultModel === model.id;
}

function inspectDefaultModel(settings, model, env) {
  if (!Object.hasOwn(settings, 'defaultProvider') || !Object.hasOwn(settings, 'defaultModel')) {
    return missing(model, env);
  }
  return defaultModelMatches(settings, model) ? item(model, 'ok', undefined, env) : differs(model, env);
}

function invalidCompaction(reason) {
  return `settings.json: ${reason}; not changed`;
}

async function inspectSettingsConfig(ctx, { path, defaultModel, compaction }, preview) {
  const { env } = ctx;
  let contents;
  try {
    contents = await ctx.readFile(join(ctx.agentDir, path));
  } catch {
    // Unreadable settings are unknown in inventory, and a failure in previews.
  }
  const absent = contents?.notFound === true;
  const settings = absent ? {} : parseSettings(contents);
  if (settings === null) {
    return [defaultModel, compaction].map((descriptor) => preview
      ? unreadableSettings(descriptor, env, descriptor === defaultModel ? 'default model not set' : 'compaction reserves not set')
      : unknownSettings(descriptor, env));
  }

  const modelItem = inspectDefaultModel(settings, defaultModel, env);
  const plan = planCompactionReserves(settings);
  if (plan.error) {
    if (!preview) return [modelItem, item(compaction, 'failed', invalidCompaction(plan.error), env)];
    const modelAction = modelItem.outcome === 'ok'
      ? action(defaultModel, 'ok', undefined, env)
      : action(defaultModel, 'failed', 'settings.json not changed; invalid OpenAI compaction settings', env, true);
    return [modelAction, action(compaction, 'failed', invalidCompaction(plan.error), env, true)];
  }
  if (preview) {
    return [
      defaultModelAction(defaultModel, modelItem.outcome !== 'ok', env, true),
      compactionAction(compaction, plan.keysToRaise.length > 0, env, true),
    ];
  }
  const compactionItem = absent ? missing(compaction, env)
    : plan.keysToRaise.length > 0 ? item(compaction, 'drift', 'missing or below the minimum — `install` restores it', env)
      : item(compaction, 'ok', undefined, env);
  return [modelItem, compactionItem];
}

function action(descriptor, outcome, reason, env, required) {
  return {
    name: descriptor.name,
    kind: 'action',
    outcome,
    ...(reason === undefined ? {} : { reason: sanitizeDiagnostic(reason, env) }),
    ...(required === undefined ? {} : { required }),
  };
}

function actionFailure(descriptor, code, env) {
  const safeCode = typeof code === 'string' && /^(?:E[A-Z0-9_]+|ERR_[A-Z0-9_]+|UNKNOWN)$/.test(code)
    ? code
    : 'UNKNOWN';
  return action(descriptor, 'failed', `${descriptor.path ?? 'settings.json'}: ${safeCode}`, env, true);
}

function unreadableSettings(descriptor, env, detail) {
  return action(descriptor, 'failed', `Pi settings unreadable; ${detail}`, env, true);
}

function defaultModelAction(model, changed, env, preview = false) {
  return changed
    ? action(model, 'changed', `${preview ? 'would set' : 'set'} to ${model.provider}/${model.id}`, env)
    : action(model, 'ok', undefined, env);
}

function compactionAction(compaction, changed, env, preview = false) {
  return changed
    ? action(compaction, 'changed', preview ? 'would restore reserve floor' : 'restored reserve floor', env)
    : action(compaction, 'ok', undefined, env);
}

async function writeSettingsConfig(ctx, target, settings, existingBytes, backupStamp) {
  let mode;
  if (Buffer.isBuffer(existingBytes)) {
    let facts;
    try {
      facts = await ctx.stat(target);
    } catch (error) {
      return { type: 'write-failed', error };
    }
    if (facts?.notFound) return { type: 'write-failed', error: { code: 'ENOENT' } };
    if (!facts?.isFile) return { type: 'write-failed', error: { code: facts?.isDirectory ? 'EISDIR' : 'EINVAL' } };
    mode = facts.mode;
  }

  let realTarget;
  try {
    realTarget = await ctx.realpath(target);
  } catch (error) {
    return { type: 'write-failed', error };
  }
  const shouldBackup = ctx.settingsExistedAtCommandEntry === true && Buffer.isBuffer(existingBytes);
  return writeOwnedFile(ctx, {
    target: realTarget,
    relativePath: 'settings.json',
    bytes: Buffer.from(`${JSON.stringify(settings, null, 2)}\n`),
    mode,
    backupBytes: shouldBackup ? existingBytes : undefined,
    backupStamp: shouldBackup ? backupStamp() : undefined,
  });
}

async function installSettingsConfig(ctx, { path, defaultModel, compaction }, backupStamp) {
  const { env } = ctx;
  const target = join(ctx.agentDir, path);
  let existingBytes;
  try {
    existingBytes = await ctx.readBytes(target);
  } catch (error) {
    return [defaultModel, compaction].map((descriptor) => actionFailure(descriptor, error?.code, env));
  }
  const contents = Buffer.isBuffer(existingBytes) ? existingBytes.toString('utf8') : null;
  const settings = existingBytes?.notFound === true ? {} : parseSettings(contents);
  if (settings === null) {
    return [
      unreadableSettings(defaultModel, env, 'default model not set'),
      unreadableSettings(compaction, env, 'compaction reserves not set'),
    ];
  }

  const modelChanged = !defaultModelMatches(settings, defaultModel);
  const plan = planCompactionReserves(settings);
  if (plan.error) {
    const modelAction = modelChanged
      ? action(defaultModel, 'failed', 'settings.json not changed; invalid OpenAI compaction settings', env, true)
      : action(defaultModel, 'ok', undefined, env);
    return [modelAction, action(compaction, 'failed', invalidCompaction(plan.error), env, true)];
  }

  const compactionChanged = plan.keysToRaise.length > 0;
  const actions = [
    defaultModelAction(defaultModel, modelChanged, env),
    compactionAction(compaction, compactionChanged, env),
  ];
  if (!modelChanged && !compactionChanged) return actions;

  // Validate against ordinary numbers, but keep the original spelling and
  // precision of any numbers outside the leaves being written.
  const next = contents === null ? {} : JSON.parse(contents.replace(/^\uFEFF/, ''), (_key, value, context) => (
    typeof value === 'number' ? JSON.rawJSON(context.source) : value
  ));
  next.defaultProvider = defaultModel.provider;
  next.defaultModel = defaultModel.id;
  applyCompactionReserves(next, plan.keysToRaise);
  const result = await writeSettingsConfig(ctx, target, next, existingBytes, backupStamp);
  if (result.type === 'interrupted') return [];
  return actions.map((entry) => {
    if (entry.outcome !== 'changed') return entry;
    if (result.type === 'backup-failed') {
      return action(entry, 'failed', 'backup failed; not changed', env, true);
    }
    if (result.type === 'write-failed') return actionFailure(entry, result.error?.code, env);
    return entry;
  });
}

async function installShippedFile(ctx, descriptor, backupStamp) {
  const target = join(ctx.agentDir, descriptor.path);
  const shippedBytes = await readShippedContent(descriptor);
  let facts;
  try {
    facts = await ctx.stat(target);
  } catch (error) {
    return actionFailure(descriptor, error?.code, ctx.env);
  }
  if (!facts?.notFound && !facts?.isFile) {
    return actionFailure(descriptor, facts?.isDirectory ? 'EISDIR' : 'EINVAL', ctx.env);
  }

  let existingBytes;
  if (!facts?.notFound) {
    try {
      existingBytes = await ctx.readBytes(target);
    } catch (error) {
      return actionFailure(descriptor, error?.code, ctx.env);
    }
    if (existingBytes?.notFound === true) {
      facts = { notFound: true };
    } else if (!Buffer.isBuffer(existingBytes)) {
      return actionFailure(descriptor, 'EINVAL', ctx.env);
    } else if (existingBytes.equals(shippedBytes)) {
      return action(descriptor, 'ok', undefined, ctx.env);
    }
  }

  const existing = facts?.notFound !== true;
  let realTarget;
  try {
    realTarget = await ctx.realpath(target);
  } catch (error) {
    return actionFailure(descriptor, error?.code, ctx.env);
  }
  const result = await writeOwnedFile(ctx, {
    target: realTarget,
    relativePath: descriptor.path,
    bytes: shippedBytes,
    mode: existing ? facts.mode : undefined,
    backupBytes: existing ? existingBytes : undefined,
    backupStamp: existing ? backupStamp() : undefined,
  });
  if (result.type === 'backup-failed') {
    return action(descriptor, 'failed', 'backup failed; not changed', ctx.env, true);
  }
  if (result.type === 'write-failed') {
    return actionFailure(descriptor, result.error?.code, ctx.env);
  }
  if (result.type === 'interrupted') return null;
  return action(descriptor, 'changed', existing ? 'restored shipped version' : 'added', ctx.env);
}

async function inspectShippedFile(ctx, descriptor) {
  const target = join(ctx.agentDir, descriptor.path);
  let facts;
  try {
    facts = await ctx.stat(target);
  } catch (error) {
    return failedFile(descriptor, error?.code ?? 'UNKNOWN', ctx.env);
  }
  if (facts?.notFound) return missing(descriptor, ctx.env);
  if (!facts?.isFile) {
    return failedFile(descriptor, facts?.isDirectory ? 'EISDIR' : 'EINVAL', ctx.env);
  }

  let targetBytes;
  try {
    targetBytes = await ctx.readBytes(target);
  } catch (error) {
    return failedFile(descriptor, error?.code ?? 'UNKNOWN', ctx.env);
  }
  if (targetBytes?.notFound) return missing(descriptor, ctx.env);
  const shippedBytes = await readShippedContent(descriptor);
  if (Buffer.isBuffer(targetBytes) && targetBytes.equals(shippedBytes)) {
    return item(descriptor, 'ok', undefined, ctx.env);
  }
  return differs(descriptor, ctx.env);
}

async function modelsConfigItem(ctx, descriptor, backupStamp) {
  const installing = backupStamp !== undefined;
  const result = installing
    ? await installModelsConfig(ctx, backupStamp)
    : await inspectModelsConfig(ctx);
  if (result === null) return null;
  const makeItem = installing ? action : item;
  if (result.outcome === 'failed') {
    if (result.unreadable || result.backup) {
      return makeItem(descriptor, 'failed', result.backup
        ? 'backup failed; not changed'
        : 'models.json unreadable or invalid; not changed', ctx.env, true);
    }
    return installing ? actionFailure(descriptor, result.code, ctx.env) : failedFile(descriptor, result.code, ctx.env);
  }
  if (installing) return action(descriptor, result.outcome, result.outcome === 'changed' ? 'configured OpenAI models' : undefined, ctx.env);
  if (result.outcome === 'ok') return item(descriptor, 'ok', undefined, ctx.env);
  if (result.missing) return missing(descriptor, ctx.env);
  if (result.removedOverrides.length > 0) {
    return item(descriptor, 'drift',
      `retired overrides: ${result.removedOverrides.join(', ')} — \`install\` removes them`, ctx.env);
  }
  return differs(descriptor, ctx.env);
}

async function inspectOwnedItem(ctx, descriptor) {
  if (descriptor.kind === 'models-config') return modelsConfigItem(ctx, descriptor);
  return inspectShippedFile(ctx, descriptor);
}

function previewItem(descriptor, inspected, env) {
  if (inspected.outcome === 'ok') return action(descriptor, 'ok', undefined, env);
  if (inspected.outcome === 'failed') {
    return action(descriptor, 'failed', inspected.reason, env, true);
  }
  if (descriptor.kind === 'models-config') {
    return action(descriptor, 'changed', 'would configure OpenAI models', env);
  }
  return action(
    descriptor,
    'changed',
    inspected.reason.startsWith('missing') ? 'would add' : 'would restore shipped version',
    env,
  );
}

async function previewOwnedItem(ctx, descriptor) {
  const inspected = await inspectOwnedItem(ctx, descriptor);
  return previewItem(descriptor, inspected, ctx.env);
}

export const ownedConfigPart = Object.freeze({
  name: 'Owned config',
  commands: Object.freeze(['install', 'update', 'status', 'doctor']),
  async run(ctx) {
    const items = [];
    if (ctx.command === 'install' || ctx.command === 'update') {
      if (ctx.dryRun) {
        for (const descriptor of ownedConfig) {
          if (ctx.signal.aborted) break;
          if (descriptor.kind === 'settings-config') items.push(...await inspectSettingsConfig(ctx, descriptor, true));
          else items.push(await previewOwnedItem(ctx, descriptor));
        }
        return items;
      }
      let backupTimestamp;
      const backupStamp = () => {
        backupTimestamp ??= ctx.now().toISOString().replace(/:/g, '-');
        return backupTimestamp;
      };
      for (const descriptor of ownedConfig) {
        if (ctx.signal.aborted) break;
        if (descriptor.kind === 'settings-config') {
          items.push(...await installSettingsConfig(ctx, descriptor, backupStamp));
          continue;
        }
        const result = descriptor.kind === 'models-config'
          ? await modelsConfigItem(ctx, descriptor, backupStamp)
          : await installShippedFile(ctx, descriptor, backupStamp);
        if (result !== null) items.push(result);
      }
      return items;
    }
    for (const descriptor of ownedConfig) {
      if (descriptor.kind === 'settings-config') items.push(...await inspectSettingsConfig(ctx, descriptor, false));
      else items.push(await inspectOwnedItem(ctx, descriptor));
    }
    return items;
  },
});
