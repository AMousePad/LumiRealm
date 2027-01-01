import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { CONFIRM_MS } from '../../src/ui/chat/edits.js';
import { holdTimers, installDom, leave, mount, press, type, type ChatHarness } from './chat-harness.js';

let restore: () => void;
beforeEach(() => { restore = installDom(); });
afterEach(() => { restore(); });

const LOCAL = { mood: 'calm', level: '4', poem: 'one\ntwo', unset: null, blank: '', __state: '{"a":1}' };

function loaded(local: Record<string, string | null> = LOCAL): ChatHarness {
  const h = mount();
  h.values(2, { local });
  h.tab('Variables').click();
  h.take();
  return h;
}

const field = (h: ChatHarness, name: string) => h.control<HTMLTextAreaElement>(name);
const names = (h: ChatHarness) => [...h.root.querySelectorAll<HTMLElement>('[data-key]')].map(node => node.dataset['key']);
const set = (key: string, value: string) => ({ type: 'set_variable', chatId: 'chat-a', scope: 'local', key, value }) as const;
const settle = (ms = 80) => Bun.sleep(ms);

describe('editing', () => {
  test('sends the exact text once', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, ' happy ');
    expect(h.take()).toEqual([]);
    press(mood, 'Enter');
    leave(mood);
    expect(h.take()).toEqual([set('mood', ' happy ')]);
  });

  test('focusing a multi-line value does not change it, and Enter adds a line', () => {
    const h = loaded();
    const poem = field(h, 'poem');
    poem.focus();
    leave(poem);
    expect(h.take()).toEqual([]);
    expect(poem.value).toBe('one\ntwo');
    type(poem, 'one\ntwo\nthree');
    press(poem, 'Enter');
    expect(h.take()).toEqual([]);
    press(poem, 'Enter', { metaKey: true });
    expect(h.take()).toEqual([set('poem', 'one\ntwo\nthree')]);
  });

  test('a push while typing keeps the field, its focus and its text, and sends nothing', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, 'hap');
    h.values(3, { local: { ...LOCAL, mood: 'angry', aaa: '1', zzz: '2' } });
    expect(h.take()).toEqual([]);
    expect(field(h, 'mood') === mood && document.activeElement === mood).toBe(true);
    expect(mood.value).toBe('hap');
    press(mood, 'Escape');
    expect(mood.value).toBe('angry');
    expect(h.take()).toEqual([]);
  });

  test('Enter that ends a composition does not save', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, '행복');
    press(mood, 'Enter', { isComposing: true });
    expect(h.take()).toEqual([]);
  });

  test('a null value looks different from an empty one', () => {
    const h = loaded();
    expect(field(h, 'unset').placeholder).toContain('null');
    expect(field(h, 'blank').placeholder).toBe('Empty');
  });

  test('Lua state is marked and the JSON rule is explained', () => {
    const h = loaded();
    expect(h.root.querySelector('[data-key=__state]')!.textContent).toContain('Lua');
    const rule = [...h.root.querySelectorAll('p')].find(node => node.textContent!.includes('valid JSON'))!;
    expect(rule.closest('[hidden]')).toBeNull();
    h.values(3, { local: { mood: 'calm' } });
    expect(rule.hidden).toBe(true);
  });

  test('a failed write says so and keeps the text', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, 'happy');
    leave(mood);
    h.push({ type: 'error', request: 'set_variable', message: 'Set level: not ours' });
    expect(h.root.querySelector('[role=alert]')).toBeNull();
    h.push({ type: 'error', request: 'set_variable', message: 'Set mood: disk full' });
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('"mood" was not saved');
    expect(mood.value).toBe('happy');
    h.values(3, { local: LOCAL });
    expect(mood.value).toBe('happy');
  });
});

describe('deleting', () => {
  test('asks first, and the row goes away with the next push', () => {
    const h = loaded();
    h.button('Delete mood').click();
    expect(h.take()).toEqual([]);
    h.button('Keep').click();
    h.button('Delete mood').click();
    [...h.root.querySelectorAll('button')].find(node => node.textContent === 'Delete')!.click();
    expect(h.take()).toEqual([{ type: 'delete_variable', chatId: 'chat-a', scope: 'local', key: 'mood' }]);
    expect(names(h)).toContain('mood');
    const { mood: _, ...rest } = LOCAL;
    h.values(3, { local: rest });
    expect(names(h)).not.toContain('mood');
  });

  test('a failed delete is shown and the row works again', () => {
    const h = loaded();
    h.button('Delete mood').click();
    [...h.root.querySelectorAll('button')].find(node => node.textContent === 'Delete')!.click();
    expect(h.button('Delete mood').disabled).toBe(true);
    h.push({ type: 'error', request: 'delete_variable', message: 'Delete mood: disk full' });
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('"mood" was not deleted');
    expect(h.button('Delete mood').disabled).toBe(false);
  });
});

describe('adding', () => {
  function openForm(h: ChatHarness) {
    h.button('Add variable').click();
    return { name: h.control('Name'), value: h.control<HTMLTextAreaElement>('Value') };
  }

  test('Enter moves from name to value and then adds', () => {
    const h = loaded();
    const { name, value } = openForm(h);
    expect(document.activeElement === name).toBe(true);
    type(name, ' gold ');
    press(name, 'Enter');
    expect(document.activeElement === value).toBe(true);
    press(value, 'Enter');
    expect(h.take()).toEqual([set('gold', '')]);
    expect(h.button('Add variable')).toBeTruthy();
  });

  test('pushes and filtering leave the focus and text alone', async () => {
    const h = loaded();
    const { name, value } = openForm(h);
    type(name, 'gold');
    type(value, '1');
    h.values(3, { local: { ...LOCAL, more: 'x' } });
    expect(document.activeElement === value).toBe(true);
    const filter = h.root.querySelector<HTMLInputElement>('[type=search]')!;
    type(filter, 'mood');
    await settle();
    expect(document.activeElement === filter).toBe(true);
    expect([name.value, value.value]).toEqual(['gold', '1']);
  });

  test('an empty name is refused, an existing one is pointed out, and Escape cancels', () => {
    const h = loaded();
    const { name, value } = openForm(h);
    press(value, 'Enter');
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('Enter a name');
    type(name, 'mood');
    expect(h.root.textContent).toContain('"mood" already exists');
    press(name, 'Escape');
    expect(h.take()).toEqual([]);
    expect(name.value).toBe('');
  });

  test('a variable that could not be added comes back in the form', () => {
    const h = loaded();
    const { name, value } = openForm(h);
    type(name, 'gold');
    type(value, '12');
    press(value, 'Enter');
    h.push({ type: 'error', request: 'set_variable', message: 'Set gold: disk full' });
    expect(name.closest('[hidden]')).toBeNull();
    expect([name.value, value.value]).toEqual(['gold', '12']);
  });
});

describe('filter, scopes and actions', () => {
  test('filters by name or value after a short pause', async () => {
    const h = loaded();
    expect(names(h)).toEqual(Object.keys(LOCAL).sort((a, b) => a.localeCompare(b)));
    const filter = h.root.querySelector<HTMLInputElement>('[type=search]')!;
    type(filter, ' CALM ');
    expect(names(h).length).toBe(6);
    await settle();
    expect(names(h)).toEqual(['mood']);
    type(filter, 'nope');
    await settle();
    expect(h.root.textContent).toContain('No matches for "nope".');
  });

  test('the filter and scope survive a chat switch, and typed text does not', async () => {
    const h = loaded();
    type(field(h, 'mood'), 'typed');
    const filter = h.root.querySelector<HTMLInputElement>('[type=search]')!;
    h.take();
    type(filter, 'mood');
    await settle();
    h.open('chat-b');
    h.values(1, { local: LOCAL }, { chatId: 'chat-b' });
    expect(names(h)).toEqual(['mood']);
    expect(field(h, 'mood').value).toBe('calm');
  });

  test('read-only values are cut only when long, and stay open across pushes', () => {
    const h = mount();
    const global = { short: 'a\nb', long: 'x'.repeat(300) };
    h.values(1, { global });
    h.tab('Variables').click();
    h.tab('Lumiverse').click();
    expect(h.root.textContent).toContain('a\nb');
    expect(h.root.textContent).not.toContain('b…');
    expect(h.root.textContent).toContain(`${'x'.repeat(200)}…`);
    h.button('Show all of long').click();
    h.values(2, { global: { ...global, more: '1' } });
    expect(h.root.textContent).toContain('x'.repeat(300));
    expect(h.button('Show less of long').getAttribute('aria-expanded')).toBe('true');
  });

  test('refresh asks for the snapshot', () => {
    const h = loaded();
    h.button('Refresh variables').click();
    expect(h.take()).toEqual([{ type: 'request_variables_snapshot', chatId: 'chat-a' }]);
  });

  test('copies the stored snapshot, and says when copying failed', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
    const copied: string[] = [];
    let blocked = false;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { clipboard: { writeText: async (text: string) => { if (blocked) throw new Error('blocked'); copied.push(text); } } } });
    try {
      const h = loaded();
      h.button('Copy all as JSON').click();
      h.button('Copy all as JSON').click();
      await settle(0);
      const json = JSON.parse(copied[0]!);
      expect(Object.keys(json)).toEqual(['chatId', 'seq', 'scopes', 'defaults', 'defaultsCardSide', 'characterId', 'ts']);
      expect(json.scopes.local).toEqual(LOCAL);
      expect(h.root.textContent).toContain('Copied as JSON');
      await settle(1300);
      expect(h.root.textContent).not.toContain('Copied as JSON');
      blocked = true;
      h.button('Copy all as JSON').click();
      await settle(0);
      expect(h.root.querySelector('[role=alert]')!.textContent).toContain('Could not copy');
    } finally {
      Object.defineProperty(globalThis, 'navigator', original);
    }
  });
});

describe('unconfirmed writes', () => {
  let timers: ReturnType<typeof holdTimers>;
  beforeEach(() => { timers = holdTimers(CONFIRM_MS); });
  afterEach(() => { timers.restore(); });
  const alert = (h: ChatHarness) => h.root.querySelector('[role=alert]')?.textContent ?? null;
  const addOne = (h: ChatHarness, key: string, text: string) => {
    h.button('Add variable').click();
    type(h.control('Name'), key);
    type(h.control<HTMLTextAreaElement>('Value'), text);
    press(h.control('Value'), 'Enter');
  };

  test('a write that is never confirmed is reported, kept, and can be sent again', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, 'happy');
    leave(mood);
    h.values(3, { local: LOCAL });
    expect(alert(h)).toBeNull();
    timers.elapse();
    expect(alert(h)).toContain('"mood" was not confirmed');
    expect([mood.value, mood.hasAttribute('data-unsaved')]).toEqual(['happy', true]);
    h.take();
    mood.focus();
    leave(mood);
    expect(h.take()).toEqual([set('mood', 'happy')]);
  });

  test('a confirmation that arrives late takes the message back', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, 'happy');
    leave(mood);
    timers.elapse();
    h.values(3, { local: { ...LOCAL, level: '5' } });
    expect(alert(h)).not.toBeNull();
    h.values(4, { local: { ...LOCAL, mood: 'happy' } });
    expect([alert(h), mood.hasAttribute('data-unsaved')]).toEqual([null, false]);
  });

  test('a confirmed write is not reported later', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, 'happy');
    leave(mood);
    h.values(3, { local: { ...LOCAL, mood: 'happy' } });
    timers.elapse();
    expect(alert(h)).toBeNull();
  });

  test('a delete that is never confirmed is reported and the row works again', () => {
    const h = loaded();
    h.button('Delete mood').click();
    [...h.root.querySelectorAll('button')].find(node => node.textContent === 'Delete')!.click();
    timers.elapse();
    expect(alert(h)).toContain('"mood" was not confirmed as deleted');
    expect(h.button('Delete mood').disabled).toBe(false);
  });

  test('a reconnect sends unanswered changes again and asks for the current state', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, 'happy');
    leave(mood);
    h.button('Delete level').click();
    [...h.root.querySelectorAll('button')].find(node => node.textContent === 'Delete')!.click();
    h.take();
    h.panel.onReconnect!();
    expect(h.take()).toEqual([
      set('mood', 'happy'),
      { type: 'delete_variable', chatId: 'chat-a', scope: 'local', key: 'level' },
      { type: 'request_toggle_definitions', chatId: 'chat-a' },
      { type: 'request_variables_snapshot', chatId: 'chat-a' },
    ]);
    h.open(null);
    h.take();
    h.panel.onReconnect!();
    expect(h.take()).toEqual([]);
  });

  test('a failed add shows its value when the form already holds another variable', () => {
    const h = loaded();
    addOne(h, 'gold', 'twelve coins');
    h.button('Add variable').click();
    type(h.control('Name'), 'silver');
    h.push({ type: 'error', request: 'set_variable', message: 'Set gold: disk full' });
    expect(alert(h)).toContain('Unsaved value of "gold":twelve coins');
    expect(alert(h)).not.toContain('still here');
    expect(h.control('Name').value).toBe('silver');
  });

  test('an add that turns out to be saved closes the form it was put back in', () => {
    const h = loaded();
    addOne(h, 'gold', '12');
    timers.elapse();
    const name = h.control('Name');
    expect(name.value).toBe('gold');
    h.values(3, { local: { ...LOCAL, gold: '12' } });
    expect(alert(h)).toBeNull();
    expect(name.closest('[hidden]')).not.toBeNull();
  });

  test('unsaved text of a variable that disappears moves into the message', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, 'happy');
    leave(mood);
    timers.elapse();
    const { mood: _, ...rest } = LOCAL;
    h.values(3, { local: rest });
    expect(alert(h)).toContain('Unsaved value of "mood":happy');
  });

  test('a failure from the previous chat is not shown in the next one', () => {
    const h = loaded();
    const mood = field(h, 'mood');
    type(mood, 'happy');
    leave(mood);
    h.open('chat-b');
    h.values(1, { local: LOCAL }, { chatId: 'chat-b' });
    h.push({ type: 'error', request: 'set_variable', message: 'Set mood: disk full' });
    timers.elapse();
    expect(alert(h)).toBeNull();
  });

  test('a chat switch ends a running refresh', () => {
    const h = loaded();
    h.button('Refresh variables').click();
    expect(h.root.textContent).toContain('Refreshing');
    h.open('chat-b');
    h.values(1, { local: LOCAL }, { chatId: 'chat-b' });
    expect(h.root.textContent).not.toContain('Refreshing');
  });
});
