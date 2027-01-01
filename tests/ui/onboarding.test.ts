import { afterEach, beforeEach, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import { readActiveOnboarding } from '../../src/core/onboarding.js';
import { clearDisplaySnapshot, getDisplaySnapshot, setDisplaySnapshot } from '../../src/display/snapshot.js';
import { setupOnboarding } from '../../src/ui/onboarding.js';
import { chatId, snapshot } from '../helpers/display-lua-fixture.js';

const NAMES = ['window', 'document', 'DOMParser', 'CSSStyleSheet', 'Element', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLTextAreaElement'] as const;
const globals = globalThis as unknown as Record<string, unknown>;
const saved = new Map<string, unknown>();
let win: Window;
let cleanup: () => void = () => {};

beforeEach(() => {
  win = new Window();
  for (const name of NAMES) {
    saved.set(name, globals[name]);
    globals[name] = name === 'window' ? win : (win as unknown as Record<string, unknown>)[name];
  }
});
afterEach(async () => {
  cleanup();
  clearDisplaySnapshot(chatId);
  await Bun.sleep(0);
  for (const name of NAMES) { if (saved.get(name) === undefined) delete globals[name]; else globals[name] = saved.get(name); }
});

async function mount(raw: Record<string, unknown>, opts: { local?: Record<string, string>; fail?: boolean } = {}) {
  const active = { chatId };
  const mounts = new Map<string, HTMLElement>();
  const menu = { enabled: false, click: () => {} };
  const saves: [Record<string, string>, boolean][] = [];
  const alerts: string[] = [];
  const errors: unknown[] = [];
  (win as unknown as { alert: (message: string) => void }).alert = message => alerts.push(message);
  const base = snapshot('');
  setDisplaySnapshot({ ...base, onboarding: readActiveOnboarding({ enabled: true, ...raw })!, onboardingDone: false,
    vars: { ...base.vars, local: opts.local ?? {} } });
  const ctx = {
    getActiveChat: () => active,
    dom: {
      inject(target: HTMLElement, html: string) { const wrapper = document.createElement('div'); wrapper.innerHTML = html; target.appendChild(wrapper); return wrapper; },
      uninject(wrapper: HTMLElement) { wrapper.remove(); },
    },
    ui: {
      mount(point: string) {
        if (!mounts.has(point)) { const root = document.createElement('div'); document.body.appendChild(root); mounts.set(point, root); }
        return mounts.get(point)!;
      },
      registerInputBarAction: () => ({ onClick(handler: () => void) { menu.click = handler; }, setEnabled(value: boolean) { menu.enabled = value; }, destroy() {} }),
    },
  } as unknown as SpindleFrontendContext;
  const handle = setupOnboarding({
    ctx, log: { error: (...args: unknown[]) => errors.push(args), warn() {}, info() {}, debug() {}, trace() {} }, stylesheets: () => [],
    async save(id, values, done) {
      if (opts.fail) throw new Error('write failed');
      saves.push([values, done]);
      const current = getDisplaySnapshot(id)!;
      setDisplaySnapshot({ ...current, onboardingDone: done || current.onboardingDone === true, vars: { ...current.vars, local: { ...current.vars.local, ...values } } });
    },
  });
  cleanup = () => handle.destroy();
  handle.refresh();
  await Bun.sleep(0);
  const modal = () => [...document.body.children].find(node => node.shadowRoot)?.shadowRoot ?? undefined;
  const page = () => [...modal()!.querySelectorAll('div')].find(node => node.shadowRoot)!.shadowRoot!;
  const click = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector)!.click();
  const named = (label: string) => [...modal()!.querySelectorAll('button')].find(node => node.textContent === label)!;
  const banner = () => mounts.get('chat_composer_above')?.firstElementChild?.shadowRoot?.querySelector('button') ?? undefined;
  return { active, handle, mounts, menu, saves, alerts, errors, modal, page, click, named, banner };
}

const form = { questions: [
  { title: 'Class', type: 'single', varName: 'cls', required: true, options: [{ label: 'Knight', value: 'knight' }, { label: 'Mage' }] },
  { title: 'Tags', type: 'multiple', varName: 'tags', options: [{ label: 'A', value: 'a' }, { label: 'B', value: 'b' }] },
  { title: 'Orphan', type: 'text', varName: '', required: true },
] };

test('form answers stay staged until done, and required questions block it', async () => {
  const ui = await mount(form, { local: { tags: '["a"]' } });
  ui.banner()!.click();
  expect(ui.modal()!.querySelectorAll('section')).toHaveLength(2);
  ui.named('Done').click();
  expect(ui.modal()!.textContent).toContain('This question is required.');
  ui.named('Mage').click();
  ui.named('B').click();
  expect(ui.modal()!.textContent).not.toContain('This question is required.');
  expect(ui.saves).toEqual([]);
  ui.named('Done').click();
  await Bun.sleep(0);
  expect(ui.saves).toEqual([[{ cls: 'Mage', tags: '["a","b"]' }, true]]);
  expect(ui.modal()).toBeUndefined();
  expect(ui.banner()).toBeUndefined();
  ui.menu.click();
  expect(ui.named('Mage').getAttribute('aria-checked')).toBe('true');
});

test('skip finishes without answers, while escape leaves the onboarding pending', async () => {
  const ui = await mount(form);
  ui.banner()!.click();
  ui.named('Knight').click();
  win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
  expect(ui.modal()).toBeUndefined();
  expect(ui.saves).toEqual([]);
  expect(ui.banner()).toBeDefined();
  ui.banner()!.click();
  ui.named('Knight').click();
  ui.named('Skip').click();
  expect(ui.saves).toEqual([[{}, true]]);
});

const html = { mode: 'html', html: `<style>body{color:red}.pick{color:blue}</style><div class="box"><p>{{getvar::cls}}</p>
  <button class="pick" id="mage" risu-change-var-name="cls" risu-change-var-value="mage"><i>Mage</i></button>
  <button id="tag" risu-change-var-name="tags" risu-change-var-value="a" risu-change-var-mode="toggle"></button>
  <input id="who" risu-change-var-name="who"><a href="javascript:1">x</a>
  <button id="go" risu-change-var-name="cls" risu-change-var-value="thief" risu-onboarding-action="Done"></button></div>` };

test('html choices save at once, mark the selection and re-render macros', async () => {
  const ui = await mount(html, { local: { cls: 'knight' } });
  ui.banner()!.click();
  expect(ui.page().querySelector('p')!.textContent).toBe('knight');
  expect(ui.page().querySelector('style')!.textContent).toContain(':host body{color:red}');
  expect(ui.page().querySelector('a')!.hasAttribute('href')).toBe(false);
  ui.click(ui.page(), '#mage i');
  expect(ui.page().querySelector('p')!.textContent).toBe('mage');
  expect(ui.page().querySelector('#mage')!.classList.contains('selected')).toBe(true);
  ui.click(ui.page(), '#tag');
  ui.click(ui.page(), '#tag');
  expect(ui.saves).toEqual([[{ cls: 'mage' }, false], [{ tags: '["a"]' }, false], [{ tags: '[]' }, false]]);
});

test('typed text saves on change or close, and an action button also applies its value', async () => {
  const ui = await mount(html);
  ui.banner()!.click();
  const type = (value: string) => {
    const input = ui.page().querySelector<HTMLInputElement>('#who')!;
    input.value = value;
    input.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
  };
  type('An');
  type('Ann');
  expect(ui.saves).toEqual([]);
  win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
  expect(ui.saves).toEqual([[{ who: 'Ann' }, false]]);
  ui.saves.length = 0;
  ui.banner()!.click();
  expect(ui.page().querySelector<HTMLInputElement>('#who')!.value).toBe('Ann');
  ui.click(ui.page(), '#go');
  expect(ui.saves).toEqual([[{ cls: 'thief' }, false], [{}, true]]);
  expect(ui.modal()).toBeUndefined();
});

test('a custom page keeps the default controls only when it has no way out', async () => {
  const closed = await mount({ mode: 'html', fullCustomHTML: true, html: '<p>x</p>' });
  closed.banner()!.click();
  expect(closed.named('Skip')).toBeDefined();
  cleanup();
  const own = await mount({ mode: 'html', fullCustomHTML: true, html: '<button risu-onboarding-action="close">x</button>' });
  own.banner()!.click();
  expect(own.named('Skip')).toBeUndefined();
  own.click(own.page(), 'button');
  expect(own.modal()).toBeUndefined();
});

test('the default controls follow each step of a custom page', async () => {
  const ui = await mount({ mode: 'html', fullCustomHTML: true, html: `<button id="next" risu-change-var-name="step" risu-change-var-value="2">n</button>
    {{#if {{equal::{{getvar::step}}::2}}}}<p>two</p>{{/if}}{{#if {{not_equal::{{getvar::step}}::2}}}}<button risu-onboarding-action="close">x</button>{{/if}}
    <button id="back" risu-change-var-name="step" risu-change-var-value="1">b</button>` });
  ui.banner()!.click();
  expect(ui.named('Skip')).toBeUndefined();
  ui.click(ui.page(), '#next');
  expect(ui.page().querySelector('p')!.textContent).toBe('two');
  expect(ui.named('Skip')).toBeDefined();
  ui.click(ui.page(), '#back');
  expect(ui.named('Skip')).toBeUndefined();
});

test('keys stay inside the open page, including after its content is replaced', async () => {
  const ui = await mount(html, { local: { cls: 'knight' } });
  const reached: string[] = [];
  document.addEventListener('keydown', event => reached.push(event.key));
  const press = () => document.activeElement!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true }) as unknown as Event);
  ui.banner()!.click();
  press();
  ui.click(ui.page(), '#mage');
  await Bun.sleep(1);
  press();
  expect(reached).toEqual([]);
  win.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
  expect(ui.modal()).toBeUndefined();
  press();
  expect(reached).toEqual(['ArrowRight']);
});

test('snapshot changes during host teardown do not throw', async () => {
  const ui = await mount(form);
  const active = Object.getOwnPropertyDescriptor(ui.active, 'chatId')!;
  Object.defineProperty(ui.active, 'chatId', { configurable: true, get() { throw new Error('inactive'); } });
  expect(() => clearDisplaySnapshot(chatId)).not.toThrow();
  Object.defineProperty(ui.active, 'chatId', active);
  ui.handle.destroy();
  expect(ui.errors).toEqual([]);
});

test('switching chats closes the page and removes the entry points', async () => {
  const ui = await mount({ ...html, floatingButton: true, floatingButtonHTML: '<b>{{getvar::cls}}</b>' }, { local: { cls: 'mage' } });
  const floating = () => [...(ui.mounts.get('chat_stream_before')!.firstElementChild?.shadowRoot?.querySelectorAll('div') ?? [])].find(node => node.shadowRoot)?.shadowRoot;
  expect(floating()!.querySelector('b')!.textContent).toBe('mage');
  ui.menu.click();
  expect(ui.modal()).toBeDefined();
  ui.active.chatId = 'next';
  ui.handle.refresh();
  await Bun.sleep(0);
  expect(ui.modal()).toBeUndefined();
  expect(ui.banner()).toBeUndefined();
  expect(floating()).toBeUndefined();
  expect(ui.menu.enabled).toBe(false);
});

test('a failed save is shown to the user', async () => {
  const ui = await mount(form, { fail: true });
  ui.banner()!.click();
  ui.named('Skip').click();
  await Bun.sleep(0);
  expect(ui.alerts).toEqual(['write failed']);
  expect(ui.errors).toHaveLength(1);
  expect(ui.banner()).toBeDefined();
});
