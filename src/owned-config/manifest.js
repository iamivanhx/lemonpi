const shippedFiles = [
  'agents/Explore.md',
  'agents/Plan.md',
  'agents/explorer.md',
  'agents/general-purpose.md',
  'extensions/pi-footer.json',
  'subagents.json',
  'tasks-config.json',
];

export const ownedConfig = Object.freeze([
  Object.freeze({
    kind: 'settings-config',
    path: 'settings.json',
    defaultModel: Object.freeze({
      name: 'default model (claude-code/claude-opus-5-5)',
      provider: 'claude-code',
      id: 'claude-opus-5-5',
    }),
    compaction: Object.freeze({ name: 'OpenAI compaction reserves (settings.json)' }),
  }),
  Object.freeze({
    kind: 'models-config',
    name: 'OpenAI models (models.json)',
    path: 'models.json',
  }),
  ...shippedFiles.map((path) => Object.freeze({
    kind: 'shipped-file',
    name: path,
    path,
    source: new URL(`./shipped-content/${path}`, import.meta.url),
  })),
]);
