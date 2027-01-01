import { afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { BackendToFrontend, FrontendToBackend } from '../../src/types/messages.js';
import { testUuid } from '../helpers/uuid-stub.js';
import { installDom, LOG } from './chat-harness.js';

type Translation = typeof import('./translate-entry.js');
type Reply = { status: number; body: string } | 'offline';

// The translator remembers failures and rate limits for the whole page, so each test loads its own copy.
let bundle: string;
beforeAll(async () => {
  const built = await Bun.build({ entrypoints: [join(import.meta.dir, 'translate-entry.ts')], target: 'bun' });
  bundle = await built.outputs[0]!.text();
});

const cleanups: (() => void)[] = [];
beforeEach(() => { cleanups.push(installDom()); });
afterEach(() => { for (const cleanup of cleanups.splice(0).reverse()) cleanup(); });

async function load() {
  const url = URL.createObjectURL(new Blob([bundle], { type: 'text/javascript' }));
  const api = await import(url) as Translation;
  api.setupUuid({ uuid: testUuid });
  const asked: { text: string; source: string }[] = [];
  const sent: FrontendToBackend[] = [];
  const state = { reply: (text: string): Reply => ({ status: 200, body: JSON.stringify([[[`en:${text}`]]]) }) };
  let receive: (msg: unknown) => void = () => {};
  cleanups.push(api.setupHostServices({
    onBackendMessage: (handler: (msg: unknown) => void) => { receive = handler; return () => {}; },
    sendToBackend: (raw: unknown) => {
      const msg = raw as { requestId: string; input: { text: string; source: string } };
      asked.push(msg.input);
      const reply = state.reply(msg.input.text);
      queueMicrotask(() => receive({ type: 'host_service_reply', requestId: msg.requestId, ...(reply === 'offline' ? { ok: false, error: 'offline' } : { ok: true, value: reply }) }));
    },
  } as never));
  const sendToBackend = (msg: FrontendToBackend): void => { sent.push(msg); };
  const addToggle = () => {
    const toggle = api.setupTranslateToggle({ mountTarget: document.body, sendToBackend, log: LOG });
    cleanups.push(() => toggle.destroy());
    return { toggle, button: document.querySelector<HTMLButtonElement>('button[aria-label="Translate names"]')! };
  };
  return { api, asked, sent, state, sendToBackend, addToggle, init: () => api.initTranslateOrchestrator({ sendToBackend, log: LOG }) };
}

const settings = (translateEnabled: boolean) => ({ type: 'settings_pushed', settings: { translateEnabled } }) as BackendToFrontend;

function stubBrowser(name: 'Translator' | 'LanguageDetector', value: unknown): void {
  const scope = globalThis as unknown as Record<string, unknown>;
  scope[name] = value;
  cleanups.push(() => { delete scope[name]; });
}

test('shares one request per text and writes results back in one batch', async () => {
  const { api, asked, sent, init } = await load();
  const orchestrator = init();
  const results = await Promise.all([api.translateModuleName('m', '상태창'), api.translateModuleName('m', '상태창'), api.translateToggleText('m', '표시')]);
  expect(results).toEqual(['en:상태창', 'en:상태창', 'en:표시']);
  expect(asked.length).toBe(2);
  orchestrator.flush();
  expect(sent).toEqual([{ type: 'cache_module_translation', moduleId: 'm', lang: 'en', name: 'en:상태창', toggles: [{ original: '표시', translated: 'en:표시' }] }]);
});

test('a scope classified as English by one panel still translates Korean text from another', async () => {
  const { api, asked, init } = await load();
  init();
  api.setModuleScopeLang('m', null);
  expect(await api.translateToggleText('m', '표시 방식')).toBe('en:표시 방식');
  expect(await api.translateModuleName('m', 'Weather Toolkit')).toBe('Weather Toolkit');
  api.setModuleScopeLang('n', 'ja');
  api.setModuleScopeLang('n', null);
  await api.translateModuleName('n', '東京');
  expect(asked.map(item => item.source)).toEqual(['ko', 'ja']);
});

test('a destroyed orchestrator is replaced on the next setup', async () => {
  const { api, sent, init } = await load();
  init().destroy();
  expect(api.getTranslateOrchestrator()).toBeNull();
  expect(await api.translateModuleName('m', '상태창')).toBe('상태창');
  const next = init();
  await api.translateModuleName('m', '상태창');
  next.flush();
  expect(sent.length).toBe(1);
});

test('a failed translation is not repeated until the switch is turned off and on', async () => {
  const { api, asked, state, init, addToggle } = await load();
  const { button } = addToggle();
  init();
  const working = state.reply;
  state.reply = () => 'offline';
  expect(await api.translateModuleName('m', '상태창')).toBe('상태창');
  state.reply = working;
  expect(await api.translateModuleName('m', '상태창')).toBe('상태창');
  expect(asked.length).toBe(1);
  button.click();
  button.click();
  expect(await api.translateModuleName('m', '상태창')).toBe('en:상태창');
  await api.translateModuleName('m', '상태창');
  expect(asked.length).toBe(2);
});

test('toggles and the name of a character are cached for that character', async () => {
  const { api, sent, init } = await load();
  const orchestrator = init();
  api.setToggleOwnerLang('character:c1', 'ko');
  expect(await api.translateToggleText('character:c1', '표시')).toBe('en:표시');
  expect(await api.translateToggleOwner('character:c1', '이름')).toBe('en:이름');
  orchestrator.flush();
  expect(sent).toEqual([{ type: 'cache_character_translation', characterId: 'c1', lang: 'en', name: 'en:이름', toggles: [{ original: '표시', translated: 'en:표시' }] }]);
});

test('text in an unknown language is left to the detection of the fallback', async () => {
  const { api, asked, init } = await load();
  const pairs: unknown[] = [];
  stubBrowser('Translator', { create: async (pair: unknown) => { pairs.push(pair); return { translate: async (text: string) => text }; } });
  init();
  expect(await api.translateModuleName('m', 'Погода')).toBe('en:Погода');
  expect(asked.map(item => item.source)).toEqual(['auto']);
  expect(pairs).toEqual([]);
});

test('text detected as English is not sent out', async () => {
  const { api, asked, init } = await load();
  stubBrowser('LanguageDetector', { create: async () => ({ detect: async () => [{ detectedLanguage: 'en', confidence: 1 }] }) });
  init();
  expect(await api.translateModuleName('m', 'Weather Toolkit')).toBe('Weather Toolkit');
  expect(asked).toEqual([]);
});

test('the switch follows settings and saves a click', async () => {
  const { api, sent, addToggle } = await load();
  const { toggle, button } = addToggle();
  expect(sent).toEqual([{ type: 'request_settings' }]);
  const seen: boolean[] = [];
  const stop = api.subscribeTranslateEnabled(on => { seen.push(on); });
  toggle.handleBackendMessage(settings(false));
  toggle.handleBackendMessage(settings(false));
  expect(button.getAttribute('aria-pressed')).toBe('false');
  button.click();
  expect(sent.at(-1)).toEqual({ type: 'update_settings', patch: { translateEnabled: true } });
  expect(seen).toEqual([false, true]);
  stop();
});

test('a rate limit turns the switch off, and later settings do not turn it on again', async () => {
  const { api, sent, state, init, addToggle } = await load();
  const { toggle, button } = addToggle();
  init();
  state.reply = () => ({ status: 429, body: '' });
  await api.translateModuleName('m', '상태창');
  expect([button.disabled, button.getAttribute('aria-pressed'), api.getTranslateEnabled()]).toEqual([true, 'false', false]);
  toggle.handleBackendMessage(settings(true));
  expect(api.getTranslateEnabled()).toBe(false);
  expect(sent.some(msg => msg.type === 'update_settings')).toBe(false);
});

test('a rate limit leaves the switch on when the browser can translate itself', async () => {
  const { api, state, init, addToggle } = await load();
  stubBrowser('Translator', {
    availability: async ({ sourceLanguage }: { sourceLanguage: string }) => sourceLanguage === 'ja' ? 'available' : 'unavailable',
    create: async () => ({ translate: async (text: string) => `local:${text}` }),
  });
  const { button } = addToggle();
  init();
  state.reply = () => ({ status: 429, body: '' });
  await api.translateModuleName('m', '상태창');
  expect([button.disabled, api.getTranslateEnabled()]).toEqual([false, true]);
  expect(await api.translateModuleName('j', 'かな')).toBe('local:かな');
});

test('the switch names Google whenever text can be sent there', async () => {
  const fallbackOnly = (await load()).addToggle().button;
  expect(fallbackOnly.title).toContain('with Google Translate');
  fallbackOnly.click();
  expect(fallbackOnly.title).toContain('with Google Translate');
  fallbackOnly.remove();

  stubBrowser('Translator', { availability: async () => 'downloadable', create: async () => { throw new Error('not installed'); } });
  const { api, asked, state, init, addToggle } = await load();
  const { button } = addToggle();
  init();
  expect(button.title).toContain('in your browser, or with Google Translate');
  await api.translateModuleName('m', '상태창');
  expect(asked.length).toBe(1);
  state.reply = () => ({ status: 429, body: '' });
  await api.translateModuleName('m', '다른 이름');
  expect(button.title).toContain('in your browser only');
  expect(button.title).not.toContain('Google');
});
