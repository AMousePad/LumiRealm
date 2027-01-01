/** Unlisted host calls resolve to undefined. */
function hostApi(known: Record<string, unknown>): Record<string, unknown> {
  const stub = (): unknown => new Proxy(() => {}, {
    get: (_target, key) => key === 'then' ? undefined : stub(),
    apply: () => Promise.resolve(undefined),
  });
  return new Proxy(known, { get: (target, key: string) => key in target ? target[key] : stub() });
}

const character = {
  id: 'ch1', name: 'Card', world_book_ids: ['own'],
  extensions: {
    lumirealm: {
      schema_version: 1, translator_schema_version: 999, display_owner: true, user_overrides: {},
      regex_scripts: [], asset_index: {}, emotion_index: {},
      payload: { triggers: [], lua_scripts: [], at_actions: [], scriptstate_defaults: {},
        requires: { lua: false, lowLevelAccess: false, hostFeatures: [] } },
    },
  },
};
const stored: Record<string, unknown> = {
  'lumirealm/modules/index.json': { schema_version: 1, entries: [{ id: 'm1', name: 'Module', uploaded_at: 0 }], global_module_ids: ['m1'] },
  'lumirealm/modules/m1.json': {
    schema_version: 1, id: 'm1', filename: 'm1.risum', uploaded_at: 0, translator_schema_version: 999, asset_index: {},
    module: { id: 'm1', name: 'Module', lorebook: [{ key: 'm', comment: 'module entry', content: 'from module', insertorder: 1, mode: 'normal' }] },
  },
};
let macro: (ctx: unknown) => Promise<unknown> = async () => undefined;
let receive: (raw: unknown, userId: string, sessionId: string) => Promise<void> = async () => {};
(globalThis as { spindle?: unknown }).spindle = hostApi({
  host: { lumiverseVersion: '9', capabilities: { 'account-scoped-rpc-pool-v1': 1, 'frontend-session-routing-v1': 1,
    'runtime-state-v1': 1, 'required-context-handlers-v1': 1, 'required-interceptors-v1': 1 } },
  contracts: { runtimeMessageMutations: 1, worldInfoAdditionalEntries: 1 },
  manifest: { version: '1', minimum_lumiverse_version: '1' },
  permissions: { getGranted: async () => [], onChanged: () => {} },
  log: { info() {}, warn() {}, error() {} },
  on: () => {},
  onFrontendMessage: (handler: typeof receive) => { receive = handler; },
  sendToFrontend: () => {},
  registerMacroInterceptor: (handler: typeof macro) => { macro = handler; },
  userStorage: hostApi({
    getJson: async (path: string, options?: { fallback?: unknown }) => structuredClone(stored[path] ?? options?.fallback ?? null),
    setJson: async () => {},
  }),
  world_books: hostApi({ entries: hostApi({ list: async () => ({ data: [{ id: 'e1', key: ['o'], keysecondary: [], comment: 'own entry', content: 'own', order_value: 0 }], total: 1 }) }) }),
  chats: hostApi({ get: async () => ({ id: 'chat', character_id: 'ch1', metadata: {} }) }),
  characters: hostApi({ get: async () => structuredClone(character) }),
});
await import('../../src/backend.js');
await receive({ type: 'request_toggle_definitions', chatId: 'chat' }, 'u1', 'session-1');
const result = await macro({
  template: '{{lorebook}}', commit: false, phase: 'prompt', userId: 'u1',
  env: { chat: { id: 'chat' }, variables: { global: {}, local: {} }, names: {}, character: {}, system: {}, extra: {} },
});
console.log(JSON.stringify(result));
process.exit(0);
export {};
