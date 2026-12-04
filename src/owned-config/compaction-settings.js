// Ownership is explicit: adding model metadata must not grant settings ownership.
const managedModelKeys = [
  'openai/gpt-6.2-astra',
  'openai/gpt-6.2-sol',
  'openai/gpt-6.1-terra',
  'openai/gpt-6-luna',
];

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

  const keysToRaise = [];
  for (const key of managedModelKeys) {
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
      keysToRaise.push(key);
    }
  }
  return { keysToRaise };
}

export function applyCompactionReserves(settings, keysToRaise) {
  if (keysToRaise.length === 0) return;
  const compaction = settings.compaction ??= {};
  const overrides = compaction.modelOverrides ??= {};
  for (const key of keysToRaise) {
    const entry = overrides[key] ??= {};
    entry.reserveTokens = reserveFloor;
  }
}
