import { afterEach, expect, test } from 'bun:test';
import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import { ONBOARDING_DONE_KEY, readActiveOnboarding } from '../../src/core/onboarding.js';
import { renderOnboardingTemplate } from '../../src/display/resolver.js';
import { clearDisplaySnapshot, getDisplaySnapshot, subscribeDisplaySnapshots } from '../../src/display/snapshot.js';
import { setupFrontendLua } from '../../src/frontend-lua/frontend.js';
import type { RuntimeServiceCall } from '../../src/frontend-lua/services.js';
import { DEFAULT_SETTINGS } from '../../src/state/settings/settings-store.js';
import { chatId, snapshot } from '../helpers/display-lua-fixture.js';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

async function setup(failWrites = false) {
  const config = { ...snapshot(''), onboarding: readActiveOnboarding({ enabled: true, mode: 'html', html: '<p></p>' })! };
  const metadata: Record<string, unknown> = { chat_variables: { kept: 'yes' } };
  let sequence = 1;
  const revision = () => ({ epoch: 'host', sequence });
  const writes: unknown[] = [];
  let runtime!: ReturnType<typeof setupFrontendLua>;
  const ctx = {
    frontendSessionId: '0123456789abcdef0123456789abcdef', getActiveChat: () => ({ chatId, characterId: config.characterId }),
    events: { on: () => () => {} }, ui: {}, display: {},
    sendToBackend(raw: unknown) {
      const call = structuredClone(raw) as RuntimeServiceCall;
      queueMicrotask(() => {
        let value: unknown;
        if (call.request.kind === 'bootstrap') {
          value = { snapshot: config, settings: DEFAULT_SETTINGS, state: { revision: revision(), chat: { id: chatId, metadata },
            character: { id: config.characterId, name: 'Hero' }, persona: null, messages: [], lore: [], globalVariables: {} } };
        } else if (call.request.kind === 'state.write' && !failWrites) {
          const { command } = call.request;
          writes.push(command);
          if (command.kind === 'chat.variables') metadata.chat_variables = { ...metadata.chat_variables as object, ...command.values };
          if (command.kind === 'chat.metadata') metadata[command.key] = command.value;
          sequence++;
          value = { revision: revision(), patch: { chat: { id: chatId, metadata: structuredClone(metadata) } } };
        } else {
          runtime.receive({ type: 'lua_service_reply', requestId: call.requestId, ok: false, error: 'write failed' });
          return;
        }
        runtime.receive(structuredClone({ type: 'lua_service_reply', requestId: call.requestId, ok: true, value }));
      });
    },
  } as unknown as SpindleFrontendContext;
  runtime = setupFrontendLua(ctx, () => {}, () => {});
  cleanups.push(() => { runtime.dispose(); clearDisplaySnapshot(chatId); });
  await runtime.snapshot(config);
  return { runtime, metadata, writes };
}

test('answers are readable at once, and persist with the done flag', async () => {
  const { runtime, metadata } = await setup();
  expect(getDisplaySnapshot(chatId)?.onboardingDone).toBe(false);
  const seen: boolean[] = [];
  cleanups.push(subscribeDisplaySnapshots(() => seen.push(getDisplaySnapshot(chatId)?.onboardingDone === true)));
  const saved = runtime.saveOnboarding(chatId, { cls: 'mage' }, true);
  expect(getDisplaySnapshot(chatId)?.vars.local).toEqual({ kept: 'yes', cls: 'mage' });
  await saved;
  expect(metadata).toEqual({ chat_variables: { kept: 'yes', cls: 'mage' }, [ONBOARDING_DONE_KEY]: true });
  expect(getDisplaySnapshot(chatId)?.onboardingDone).toBe(true);
  expect(seen).toContain(true);
});

test('a choice saves without finishing, and a skip writes no variables', async () => {
  const { runtime, metadata, writes } = await setup();
  await runtime.saveOnboarding(chatId, { cls: 'knight' }, false);
  expect(metadata[ONBOARDING_DONE_KEY]).toBeUndefined();
  writes.length = 0;
  await runtime.saveOnboarding(chatId, {}, true);
  expect(writes).toEqual([{ kind: 'chat.metadata', key: ONBOARDING_DONE_KEY, value: true }]);
});

test('a failed save rejects and restores the pending onboarding', async () => {
  const { runtime } = await setup(true);
  await expect(runtime.saveOnboarding(chatId, { cls: 'mage' }, true)).rejects.toThrow();
  expect(getDisplaySnapshot(chatId)?.onboardingDone).toBe(false);
  expect(getDisplaySnapshot(chatId)?.vars.local).toEqual({ kept: 'yes' });
  await expect(runtime.saveOnboarding('other', {}, true)).rejects.toThrow();
});

test('templates resolve assets before macros and never run variable writes', () => {
  const base = snapshot('');
  const snap = { ...base, vars: { ...base.vars, local: { cls: 'mage', name: 'hero' } }, scriptstateDefaults: { tone: 'grim' },
    character: { ...base.character, additionalAssets: { hero: { imageIds: ['img-1'] } } } };
  expect(renderOnboardingTemplate(snap, '<img src="{{raw::hero}}">')).toBe('<img src="/api/v1/images/img-1">');
  expect(renderOnboardingTemplate(snap, '{{getvar::cls}} {{getvar::tone}} {{getvar::none}} {{char}}')).toBe('mage grim null Character');
  expect(renderOnboardingTemplate(snap, '{{#when::cls::vis::mage}}A{{:else}}B{{/when}}')).toBe('A');
  expect(renderOnboardingTemplate(snap, '{{raw::{{getvar::name}}}}')).not.toContain('img-1');
  renderOnboardingTemplate(snap, '{{setvar::cls::thief}}');
  expect(snap.vars.local.cls).toBe('mage');
});
