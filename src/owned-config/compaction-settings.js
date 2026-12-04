import { openaiModelIds } from './openai-models.js';

// 16,384 tokens of headroom below the 922,000 API input cap in a 1,050,000 context.
const reserveFloor = 144384;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Plan only the owned leaves. A malformed ancestor or leaf blocks the entire write.
export function planCompactionReserves(settings) {
  const { compaction } = settings;
  if (compaction !== undefined && !isObject(compaction)) {
    return { error: 'compaction must be an object' };
  }
  const overrides = compaction?.modelOverrides;
  if (overrides !== undefined && !isObject(overrides)) {
    return { error: 'compaction.modelOverrides must be an object' };
  }

  const changes = {};
  for (const id of openaiModelIds) {
    const key = `openai/${id}`;
    const entry = overrides?.[key];
    const path = `compaction.modelOverrides["${key}"]`;
    if (entry !== undefined && !isObject(entry)) {
      return { error: `${path} must be an object` };
    }
    const reserve = entry?.reserveTokens;
    if (reserve !== undefined && (!Number.isSafeInteger(reserve) || reserve < 0)) {
      return { error: `${path}.reserveTokens must be a non-negative safe integer` };
    }
    if (reserve === undefined || reserve < reserveFloor) {
      changes[key] = { ...entry, reserveTokens: reserveFloor };
    }
  }
  return Object.keys(changes).length === 0
    ? {}
    : { compaction: { ...compaction, modelOverrides: { ...overrides, ...changes } } };
}
