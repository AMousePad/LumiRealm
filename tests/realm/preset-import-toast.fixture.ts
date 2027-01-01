import { presetBytes } from './preset-regex-fixture.js';

function hostApi(known: Record<string, unknown>): Record<string, unknown> {
  const stub = (): unknown => new Proxy(() => {}, {
    get: (_target, key) => key === 'then' ? undefined : stub(),
    apply: () => Promise.resolve(undefined),
  });
  return new Proxy(known, { get: (target, key: string) => key in target ? target[key] : stub() });
}

const toasts: { userId?: string }[] = [];
const bytes = presetBytes([]);
let receive: (raw: unknown, userId: string, sessionId: string) => Promise<void> = async () => {};
(globalThis as { spindle?: unknown }).spindle = hostApi({
  host: { lumiverseVersion: '9', capabilities: { 'account-scoped-rpc-pool-v1': 1, 'frontend-session-routing-v1': 1,
    'runtime-state-v1': 1, 'required-context-handlers-v1': 1, 'required-interceptors-v1': 1,
    'owned-preset-evaluation-v1': 2, 'presets-preserve-block-links-v1': 1 } },
  contracts: { runtimeMessageMutations: 1, worldInfoAdditionalEntries: 1 },
  manifest: { version: '1', minimum_lumiverse_version: '1' },
  permissions: { getGranted: async () => [], onChanged: () => {} },
  log: { info() {}, warn() {}, error() {} },
  on: () => {},
  onFrontendMessage: (handler: typeof receive) => { receive = handler; },
  sendToFrontend: () => {},
  files: hostApi({ readChunk: async () => ({ data: bytes, offset: 0, size: bytes.length, eof: true }) }),
  presets: hostApi({ create: async (input: object) => ({ ...input, id: 'preset-1' }) }),
  toast: hostApi({ success: (_message: string, options?: { userId?: string }) => { toasts.push({ ...options }); } }),
});
await import('../../src/backend.js');

await receive({ type: 'import_card_from_upload', uploadId: 'upload-1', fileName: 'synthetic.risup' }, 'u1', 'session-1');
console.log(JSON.stringify(toasts));
process.exit(0);
