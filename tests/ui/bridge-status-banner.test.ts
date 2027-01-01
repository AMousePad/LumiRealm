import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { setupBridgeStatusBanner, type BridgeStatusBannerHandle } from '../../src/ui/bridge-status-banner.js';
import type { SpindleFrontendContext } from 'lumiverse-spindle-types';

let window: Window;
let banner: BridgeStatusBannerHandle;
let originalDocument: PropertyDescriptor | undefined;

beforeEach(() => {
  originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  window = new Window();
  Object.defineProperty(globalThis, 'document', { configurable: true, value: window.document });
  banner = setupBridgeStatusBanner({ ctx: {} as SpindleFrontendContext, log: { warn: () => {} } });
});

afterEach(() => {
  banner.destroy();
  window.happyDOM.cancelAsync();
  if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
  else Reflect.deleteProperty(globalThis, 'document');
});

function send(missingPermissions: string[], forCaller?: string, offline = true) {
  banner.handleBackendMessage({ type: 'notify_bridge_status', offline, missingPermissions, ...(forCaller ? { forCaller } : {}) });
}
const shown = () => document.querySelector('aside');
const permissions = () => Array.from(document.querySelectorAll('aside code'), node => node.textContent);
const dismiss = () => document.querySelector<HTMLButtonElement>('aside button[aria-label="Dismiss"]')!.click();

test('undeclared grants never show', () => {
  send(['mcp_servers', 'mcp_servers.create', 'memories'], 'lumiagent');
  expect(shown()).toBeNull();
});

test('a mixed list shows only declared grants, once each', () => {
  send(['mcp_servers', ' characters ', 'characters', 'mcp_servers.create'], 'lumiagent');
  expect(permissions()).toEqual(['characters']);
  expect(shown()!.querySelector('[role=status]')).not.toBeNull();
  expect(shown()!.textContent).toContain('LumiAgent bridge offline');
  expect(shown()!.textContent).toContain('LumiRealm is missing the permission characters, required for LumiAgent communication.');
});

test('several permissions and an unnamed caller read correctly', () => {
  send(['chats', 'characters']);
  expect(shown()!.textContent).toContain('extension bridge offline');
  expect(shown()!.textContent).toContain('missing the permissions characters, chats, required for extension');
});

test('a repeat leaves the banner alone and a different one replaces it', () => {
  send(['characters'], 'lumiagent');
  const first = shown();
  send(['characters'], 'lumiagent');
  expect(shown()).toBe(first);
  send(['characters'], 'other');
  expect(document.querySelectorAll('aside')).toHaveLength(1);
  expect(shown()!.textContent).toContain('other bridge offline');
});

test('a dismissed set stays hidden, and clears another banner when it returns', () => {
  send(['characters'], 'lumiagent');
  dismiss();
  send(['characters'], 'lumiagent');
  expect(shown()).toBeNull();
  send(['chats'], 'lumiagent');
  expect(permissions()).toEqual(['chats']);
  send(['characters'], 'lumiagent');
  expect(shown()).toBeNull();
});

test.each([['only undeclared grants', ['mcp_servers'], true], ['an online bridge', ['characters'], false]] as const)('%s clears the banner and the dismissals', (_name, missing, offline) => {
  send(['characters'], 'lumiagent');
  dismiss();
  send(['chats'], 'lumiagent');
  send([...missing], 'lumiagent', offline);
  expect(shown()).toBeNull();
  send(['characters'], 'lumiagent');
  expect(shown()).not.toBeNull();
});
