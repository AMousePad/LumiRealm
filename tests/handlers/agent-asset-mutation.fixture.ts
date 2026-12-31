/** Unlisted host calls resolve to undefined. */
function hostApi(known: Record<string, unknown>): Record<string, unknown> {
  const stub = (): unknown => new Proxy(() => {}, {
    get: (_target, key) => key === 'then' ? undefined : stub(),
    apply: () => Promise.resolve(undefined),
  });
  return new Proxy(known, { get: (target, key: string) => key in target ? target[key] : stub() });
}

const character = {
  id: 'ch1', name: 'Card', world_book_ids: [],
  extensions: {
    risu_asset_map: { old: 'image-1' },
    lumirealm: {
      schema_version: 1, translator_schema_version: 999, display_owner: true, user_overrides: {},
      regex_scripts: [], asset_index: { old: { imageIds: ['image-1'] } }, emotion_index: {},
      payload: { triggers: [], lua_scripts: [], at_actions: [], scriptstate_defaults: {},
        requires: { lua: false, lowLevelAccess: false, hostFeatures: [] } },
    },
  } as Record<string, unknown>,
};
const request = {
  op: 'asset_mutate', userId: 'u1', source: { kind: 'character', characterId: 'ch1' },
  action: { kind: 'rename', oldName: 'old', newName: 'new' },
};
let receive: (raw: unknown, userId: string, sessionId: string) => Promise<void> = async () => {};
let call: (context: unknown) => Promise<unknown> = async () => undefined;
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
  rpcPool: hostApi({ read: async () => request, handle: (_name: string, handler: typeof call) => { call = handler; } }),
  characters: hostApi({
    get: async () => structuredClone(character),
    update: async (_id: string, input: { extensions?: Record<string, unknown> }) => {
      character.extensions = { ...character.extensions, ...input.extensions };
    },
  }),
});
await import('../../src/backend.js');
await receive({ type: 'screen_dims', width: 1, height: 1 }, 'u1', 'session-1');
console.log(JSON.stringify([await call({ requesterExtensionId: 'lumiagent' }), character.extensions.risu_asset_map]));
process.exit(0);
export {};
