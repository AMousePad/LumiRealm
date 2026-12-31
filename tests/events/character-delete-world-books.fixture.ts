/** Unlisted host calls resolve to undefined. */
function hostApi(known: Record<string, unknown>): Record<string, unknown> {
  const stub = (): unknown => new Proxy(() => {}, {
    get: (_target, key) => key === 'then' ? undefined : stub(),
    apply: () => Promise.resolve(undefined),
  });
  return new Proxy(known, { get: (target, key: string) => key in target ? target[key] : stub() });
}

const handlers = new Map<string, (raw: unknown, userId: string) => Promise<void>>();
const sent: { type: string; worldBookIds?: string[] }[] = [];
const books: Record<string, unknown> = {
  linked: { id: 'linked', metadata: {} },
  'other-card': { id: 'other-card', metadata: { auto_managed_by_character: true, source_character_id: 'ch2' } },
  imported: { id: 'imported', metadata: { auto_managed_by_character: true } },
};
const character = {
  id: 'ch1', name: 'Card', world_book_ids: Object.keys(books),
  extensions: { lumirealm: {
    schema_version: 1, translator_schema_version: 999, display_owner: true, user_overrides: {},
    regex_scripts: [], asset_index: {}, emotion_index: {},
    payload: { triggers: [], lua_scripts: [], at_actions: [], scriptstate_defaults: {},
      requires: { lua: false, lowLevelAccess: false, hostFeatures: [] } },
  } },
};
(globalThis as { spindle?: unknown }).spindle = hostApi({
  host: { lumiverseVersion: '9', capabilities: { 'account-scoped-rpc-pool-v1': 1, 'frontend-session-routing-v1': 1,
    'runtime-state-v1': 1, 'required-context-handlers-v1': 1, 'required-interceptors-v1': 1 } },
  contracts: { runtimeMessageMutations: 1, worldInfoAdditionalEntries: 1 },
  manifest: { version: '1', minimum_lumiverse_version: '1' },
  permissions: { getGranted: async () => [], onChanged: () => {} },
  log: { info() {}, warn() {}, error() {} },
  on: (event: string, handler: (raw: unknown, userId: string) => Promise<void>) => { handlers.set(event, handler); },
  sendToFrontend: (message: { type: string }) => { sent.push(message); },
  characters: hostApi({ get: async () => character, list: async () => ({ data: [], total: 0 }) }),
  chats: hostApi({ get: async () => ({ id: 'c1', character_id: 'ch1', metadata: {} }) }),
  world_books: hostApi({
    get: async (id: string) => books[id] ?? null,
    entries: hostApi({ list: async () => ({ data: [], total: 0 }) }),
  }),
  userStorage: hostApi({ getJson: async (_path: string, options?: { fallback?: unknown }) => options?.fallback ?? null, list: async () => [] }),
});
await import('../../src/backend.js');

await handlers.get('CHAT_SWITCHED')!({ chatId: 'c1' }, 'u1');
await handlers.get('CHARACTER_DELETED')!({ id: 'ch1' }, 'u1');
console.log(JSON.stringify(sent.find(message => message.type === 'cleanup_character_artifacts')?.worldBookIds));
process.exit(0);
export {};
