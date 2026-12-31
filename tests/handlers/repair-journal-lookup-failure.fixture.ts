/** Unlisted host calls resolve to undefined. */
function hostApi(known: Record<string, unknown>): Record<string, unknown> {
  const stub = (): unknown => new Proxy(() => {}, {
    get: (_target, key) => key === 'then' ? undefined : stub(),
    apply: () => Promise.resolve(undefined),
  });
  return new Proxy(known, { get: (target, key: string) => key in target ? target[key] : stub() });
}

const journals = new Map(['unreadable', 'gone'].map((characterId) => [
  `lumirealm/image_journal/${characterId}.json`,
  { schema_version: 1, characterId, imageIds: ['image-1'], status: 'active', updated_at: 1 },
]));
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
  characters: hostApi({ get: async (id: string) => {
    if (id === 'unreadable') throw new Error('database is locked');
    return null;
  } }),
  userStorage: hostApi({
    list: async (prefix: string) => [...journals.keys()].filter(path => path.startsWith(`${prefix}/`)).map(path => path.slice(prefix.length + 1)),
    getJson: async (path: string, options?: { fallback?: unknown }) => journals.get(path) ?? options?.fallback ?? null,
    delete: async (path: string) => { journals.delete(path); },
  }),
});
await import('../../src/backend.js');

await receive({ type: 'apply_repair', options: {
  applyStaleCharRegex: false, applyStaleModuleRegex: false, applyDeadJournals: true, applyForceRetranslate: false,
} }, 'u1', 'session-1');
console.log(JSON.stringify([...journals.keys()]));
process.exit(0);
export {};
