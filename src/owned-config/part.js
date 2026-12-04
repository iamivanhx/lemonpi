import { join } from 'node:path';
import { sanitizeDiagnostic } from '../sanitize.js';
import { readShippedContent } from './bundled-data.js';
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

async function inspectDefaultModel(ctx, descriptor) {
  let contents;
  try {
    contents = await ctx.readFile(join(ctx.agentDir, 'settings.json'));
  } catch {
    return unknownSettings(descriptor, ctx.env);
  }
  if (contents?.notFound === true) return missing(descriptor, ctx.env);
  if (typeof contents !== 'string') return unknownSettings(descriptor, ctx.env);

  let settings;
  try {
    settings = JSON.parse(contents.replace(/^\uFEFF/, ''));
  } catch {
    return unknownSettings(descriptor, ctx.env);
  }
  if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
    return unknownSettings(descriptor, ctx.env);
  }
  if (settings.packages !== undefined && !Array.isArray(settings.packages)) {
    return unknownSettings(descriptor, ctx.env);
  }
  if (!Object.hasOwn(settings, 'defaultProvider') || !Object.hasOwn(settings, 'defaultModel')) {
    return missing(descriptor, ctx.env);
  }
  if (settings.defaultProvider === descriptor.defaultProvider
      && settings.defaultModel === descriptor.defaultModel) {
    return item(descriptor, 'ok', undefined, ctx.env);
  }
  return differs(descriptor, ctx.env);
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

function unreadableSettings(descriptor, env) {
  return action(descriptor, 'failed', 'Pi settings unreadable; default model not set', env, true);
}

async function installDefaultModel(ctx, descriptor, backupStamp) {
  const target = join(ctx.agentDir, 'settings.json');
  let existingBytes;
  try {
    existingBytes = await ctx.readBytes(target);
  } catch (error) {
    return actionFailure(descriptor, error?.code, ctx.env);
  }

  let settings = {};
  if (existingBytes?.notFound !== true) {
    if (!Buffer.isBuffer(existingBytes)) return unreadableSettings(descriptor, ctx.env);
    try {
      settings = JSON.parse(existingBytes.toString('utf8').replace(/^\uFEFF/, ''));
    } catch {
      return unreadableSettings(descriptor, ctx.env);
    }
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)
        || (settings.packages !== undefined && !Array.isArray(settings.packages))) {
      return unreadableSettings(descriptor, ctx.env);
    }
  }

  if (settings.defaultProvider === descriptor.defaultProvider
      && settings.defaultModel === descriptor.defaultModel) {
    return action(descriptor, 'ok', undefined, ctx.env);
  }
  settings.defaultProvider = descriptor.defaultProvider;
  settings.defaultModel = descriptor.defaultModel;

  let mode;
  if (Buffer.isBuffer(existingBytes)) {
    let facts;
    try {
      facts = await ctx.stat(target);
    } catch (error) {
      return actionFailure(descriptor, error?.code, ctx.env);
    }
    if (facts?.notFound) return actionFailure(descriptor, 'ENOENT', ctx.env);
    if (!facts?.isFile) return actionFailure(descriptor, facts?.isDirectory ? 'EISDIR' : 'EINVAL', ctx.env);
    mode = facts.mode;
  }

  let realTarget;
  try {
    realTarget = await ctx.realpath(target);
  } catch (error) {
    return actionFailure(descriptor, error?.code, ctx.env);
  }
  const shouldBackup = ctx.settingsExistedAtCommandEntry === true && Buffer.isBuffer(existingBytes);
  const result = await writeOwnedFile(ctx, {
    target: realTarget,
    relativePath: 'settings.json',
    bytes: Buffer.from(`${JSON.stringify(settings, null, 2)}\n`),
    mode,
    backupBytes: shouldBackup ? existingBytes : undefined,
    backupStamp: shouldBackup ? backupStamp() : undefined,
  });
  if (result.type === 'backup-failed') {
    return action(descriptor, 'failed', 'backup failed; not changed', ctx.env, true);
  }
  if (result.type === 'write-failed') {
    return actionFailure(descriptor, result.error?.code, ctx.env);
  }
  if (result.type === 'interrupted') return null;
  return action(descriptor, 'changed', 'set to claude-code/claude-opus-5-5', ctx.env);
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
  if (descriptor.kind === 'default-model') return inspectDefaultModel(ctx, descriptor);
  if (descriptor.kind === 'models-config') return modelsConfigItem(ctx, descriptor);
  return inspectShippedFile(ctx, descriptor);
}

function previewItem(descriptor, inspected, env) {
  if (inspected.outcome === 'ok') return action(descriptor, 'ok', undefined, env);
  if (inspected.outcome === 'unknown') return unreadableSettings(descriptor, env);
  if (inspected.outcome === 'failed') {
    return action(descriptor, 'failed', inspected.reason, env, true);
  }
  if (descriptor.kind === 'default-model') {
    return action(descriptor, 'changed', 'would set to claude-code/claude-opus-5-5', env);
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
          items.push(await previewOwnedItem(ctx, descriptor));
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
        const result = descriptor.kind === 'default-model'
          ? await installDefaultModel(ctx, descriptor, backupStamp)
          : descriptor.kind === 'models-config'
            ? await modelsConfigItem(ctx, descriptor, backupStamp)
            : await installShippedFile(ctx, descriptor, backupStamp);
        if (result !== null) items.push(result);
      }
      return items;
    }
    for (const descriptor of ownedConfig) {
      items.push(await inspectOwnedItem(ctx, descriptor));
    }
    return items;
  },
});
