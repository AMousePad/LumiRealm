import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { SidebarToggleWire } from '../../src/types/messages.js';
import { CONFIRM_MS } from '../../src/ui/chat/edits.js';
import { setupTranslateToggle } from '../../src/ui/translate-toggle.js';
import { holdTimers, installDom, leave, LOG, mount, press, type, type ChatHarness } from './chat-harness.js';

let restore: () => void;
beforeEach(() => { restore = installDom(); });
afterEach(() => { restore(); });

const TOGGLES: readonly SidebarToggleWire[] = [
  { type: 'group', value: 'Visuals', moduleId: 'm1' },
  { type: 'checkbox', key: 'sprites', value: 'Sprites', moduleId: 'm1' },
  { type: 'select', key: 'quality', value: 'Quality', options: ['Low', 'High'], moduleId: 'm1' },
  { type: 'groupEnd', moduleId: 'm1' },
  { type: 'group', value: 'Audio', moduleId: 'm2' },
  { type: 'checkbox', key: 'bgm', value: 'Background music', moduleId: 'm2' },
  { type: 'select', key: 'mix', value: 'Mix', options: ['Dry', 'Wet'], moduleId: 'm2' },
  { type: 'text', key: 'track', value: 'Track', moduleId: 'm2' },
  { type: 'textarea', key: 'notes', value: 'Notes', moduleId: 'm2' },
  { type: 'groupEnd', moduleId: 'm2' },
];
const ATTRIBUTION = { sprites: { name: 'Visual Pack', moduleId: 'm1' }, bgm: { name: 'Audio Pack', moduleId: 'm2' } };
const BASE = { toggle_sprites: '0', toggle_quality: '0', toggle_bgm: '0', toggle_mix: '0', toggle_track: 'A' };

function loaded(): ChatHarness {
  const h = mount();
  h.definitions(TOGGLES, { attribution: ATTRIBUTION });
  h.values(2, { global: BASE });
  h.take();
  return h;
}

function pick(h: ChatHarness, label: string, option: string): void {
  h.control<HTMLButtonElement>(label).click();
  const found = [...document.querySelectorAll<HTMLElement>('[role=option]')].find(node => node.textContent === option);
  found!.click();
}

const textOf = (h: ChatHarness, label: string): string | null => h.control(label).textContent;

const headings = (h: ChatHarness): string[] => [...h.root.querySelectorAll('section > h3')].filter(node => !node.closest('[hidden]')).map(node => node.textContent!);

describe('chat binding', () => {
  test('mounting sends nothing, and opening a chat asks for definitions, then values', () => {
    const h = mount(null);
    expect(h.sent).toEqual([]);
    expect(h.root.textContent).toContain('No LumiRealm chat open');
    h.open('chat-a');
    h.open('chat-a');
    expect(h.take()).toEqual([
      { type: 'request_toggle_definitions', chatId: 'chat-a' },
      { type: 'request_variables_snapshot', chatId: 'chat-a' },
    ]);
  });

  test('ignores values of another chat and older values of this one', () => {
    const h = mount();
    h.values(1, { global: { toggle_enabled: '0' } });
    h.open('chat-b');
    h.definitions([{ type: 'checkbox', key: 'enabled', value: 'Enabled' }], { chatId: 'chat-b' });
    const push = (chatId: string, seq: number, value: string) => h.values(seq, { global: { toggle_enabled: value } }, { chatId });
    push('chat-b', 2, '1');
    expect(h.control('Enabled').checked).toBe(true);
    push('chat-a', 100, '0');
    push('chat-b', 1, '0');
    expect(h.control('Enabled').checked).toBe(true);
    push('chat-b', 3, '0');
    expect(h.control('Enabled').checked).toBe(false);
  });

  test('accepts a lower sequence number when the message is newer', () => {
    const h = loaded();
    h.values(9, { global: { ...BASE, toggle_bgm: '1' } }, { ts: 100 });
    h.values(1, { global: BASE }, { ts: 200 });
    expect(h.control('Background music').checked).toBe(false);
    h.definitions([{ type: 'checkbox', key: 'bgm', value: 'Music' }], { seq: 5, ts: 100 });
    h.definitions([{ type: 'checkbox', key: 'bgm', value: 'Sound' }], { seq: 1, ts: 200 });
    expect(h.control('Sound')).toBeTruthy();
  });

  test('shows a push that arrived before its chat was opened', () => {
    const h = mount(null);
    h.definitions(TOGGLES);
    h.values(1, { global: { toggle_bgm: '1' } });
    expect(h.root.textContent).toContain('No LumiRealm chat open');
    h.open('chat-a');
    expect(h.control('Background music').checked).toBe(true);
  });

  test('shows loading first, and an empty state only after the reply', () => {
    const h = mount();
    const visible = () => [...h.root.querySelectorAll('h3')].filter(node => !node.closest('[hidden]')).map(node => node.textContent);
    expect(h.root.querySelector('[aria-label="Loading toggles"]')!.closest('[hidden]')).toBeNull();
    expect(visible()).toEqual([]);
    h.definitions([{ type: 'caption', value: 'Only a caption' }]);
    expect(visible()).toContain('No toggles in this chat');
    expect(h.root.textContent).toContain('Only a caption');
  });

  test('a preference changed elsewhere asks for this chat, and its own change does not', () => {
    const h = loaded();
    h.push({ type: 'toggle_preferences_changed', chatId: 'chat-a' });
    expect(h.take()).toEqual([]);
    h.push({ type: 'toggle_preferences_changed', chatId: 'chat-b' });
    expect(h.take()).toEqual([{ type: 'request_variables_snapshot', chatId: 'chat-a' }]);
  });
});

describe('state kept across pushes', () => {
  test('a write keeps groups, focus, and the controls themselves', () => {
    const h = loaded();
    const groups = [...h.root.querySelectorAll('details')];
    groups[0]!.querySelector('summary')!.click();
    const bgm = h.control('Background music');
    bgm.focus();
    bgm.click();
    expect(h.take()).toEqual([{ type: 'set_toggle', chatId: 'chat-a', key: 'bgm', value: '1' }]);
    h.values(3, { global: { ...BASE, toggle_bgm: '1' } });
    expect([...h.root.querySelectorAll('details')].map((node, i) => [node === groups[i], node.open])).toEqual([[true, false], [true, true]]);
    expect(document.activeElement === bgm && h.control('Background music') === bgm && bgm.checked).toBe(true);
  });

  test('changed definitions keep typed text, focus and collapsed groups, and send nothing', () => {
    const h = loaded();
    const track = h.control('Track');
    h.root.querySelectorAll('summary')[0]!.click();
    type(track, 'half');
    h.definitions([{ type: 'checkbox', key: 'extra', value: 'Extra', moduleId: 'm0' }, ...TOGGLES.slice(0, 4), { type: 'group', value: 'Renamed', moduleId: 'm2' }, ...TOGGLES.slice(5)], { seq: 2 });
    expect(h.take()).toEqual([]);
    expect(h.control('Track') === track && document.activeElement === track).toBe(true);
    expect(track.value).toBe('half');
    expect([...h.root.querySelectorAll('details')].map(node => node.open)).toEqual([false, true]);
    press(track, 'Enter');
    expect(h.take()).toEqual([{ type: 'set_toggle', chatId: 'chat-a', key: 'track', value: 'half' }]);
  });

  test('an unrelated push does not undo a change that is still being saved', () => {
    const h = loaded();
    h.control('Background music').click();
    h.values(3, { global: { ...BASE, toggle_sprites: '1' } });
    expect(h.control('Background music').checked).toBe(true);
    h.values(4, { global: { ...BASE, toggle_bgm: '1' } });
    h.values(5, { global: BASE });
    expect(h.control('Background music').checked).toBe(false);
  });
});

describe('controls', () => {
  test('a select stores the index and returns to the first option when its value disappears', () => {
    const h = loaded();
    pick(h, 'Mix', 'Wet');
    expect(h.take()).toEqual([{ type: 'set_toggle', chatId: 'chat-a', key: 'mix', value: '1' }]);
    h.values(3, { global: { ...BASE, toggle_mix: '1' } });
    expect(textOf(h, 'Mix')).toBe('Wet');
    h.values(4, { global: { toggle_bgm: '0' } });
    expect(textOf(h, 'Mix')).toBe('Dry');
    h.values(5, { global: { toggle_mix: '7' } });
    expect(textOf(h, 'Mix')).toBe('Dry');
    expect(h.take()).toEqual([]);
  });

  test('leaving a text field sends once, and an untouched field sends nothing', () => {
    const h = loaded();
    const track = h.control('Track');
    type(track, 'B');
    press(track, 'Enter');
    leave(track);
    expect(h.take()).toEqual([{ type: 'set_toggle', chatId: 'chat-a', key: 'track', value: 'B' }]);
    h.values(3, { global: { ...BASE, toggle_track: 'B' } });
    track.focus();
    leave(track);
    expect(h.take()).toEqual([]);
    type(track, 'A');
    leave(track);
    expect(h.take()).toEqual([{ type: 'set_toggle', chatId: 'chat-a', key: 'track', value: 'A' }]);
  });

  test('Escape restores the latest saved text', () => {
    const h = loaded();
    h.values(3, { global: { ...BASE, toggle_track: 'B' } });
    const track = h.control('Track');
    type(track, 'typed');
    press(track, 'Escape');
    expect(track.value).toBe('B');
    expect(h.take()).toEqual([]);
  });

  test('a text area needs Ctrl+Enter, and Enter that ends a composition is ignored', () => {
    const h = loaded();
    const notes = h.control<HTMLTextAreaElement>('Notes');
    type(notes, 'line');
    press(notes, 'Enter');
    press(notes, 'Enter', { ctrlKey: true, isComposing: true });
    expect(h.take()).toEqual([]);
    press(notes, 'Enter', { ctrlKey: true });
    expect(h.take()).toEqual([{ type: 'set_toggle', chatId: 'chat-a', key: 'notes', value: 'line' }]);
  });

  test('rows with the same key show the same value', () => {
    const h = mount();
    h.definitions([{ type: 'checkbox', key: 'same', value: 'One' }, { type: 'checkbox', key: 'same', value: 'Two' }]);
    h.control('One').click();
    expect(h.control('Two').checked).toBe(true);
  });
});

describe('local toggles', () => {
  const local = (h: ChatHarness) => h.root.querySelector<HTMLInputElement>('input[aria-label="Local Toggles"]')!;
  const pins = (h: ChatHarness) => [...h.root.querySelectorAll<HTMLButtonElement>('button[aria-label^="Pinned"]')].filter(node => !node.closest('[hidden]'));
  const pinnedLabels = (h: ChatHarness) => pins(h).map(pin => pin.parentElement!.textContent);

  test('the switch follows the chat and sends the change', () => {
    const h = mount();
    h.definitions(TOGGLES);
    expect(local(h).disabled).toBe(true);
    h.values(1, { global: BASE });
    h.take();
    expect([local(h).disabled, local(h).checked, pins(h).length]).toEqual([false, false, 0]);
    expect(h.root.textContent).toContain('Changes apply in every chat.');
    local(h).click();
    expect(h.take()).toEqual([{ type: 'set_local_toggles', chatId: 'chat-a', enabled: true }]);
    h.values(2, { global: BASE }, { localToggles: { enabled: true, pinned: [] } });
    expect(local(h).checked).toBe(true);
    expect(h.root.textContent).toContain('Changes stay in this chat');
    h.open('chat-b');
    h.definitions(TOGGLES, { chatId: 'chat-b' });
    h.values(1, { global: BASE }, { chatId: 'chat-b' });
    expect(local(h).checked).toBe(false);
  });

  test('every kind of toggle shows its pin, and unpinning does not flip or edit it', () => {
    const h = loaded();
    const pinned = ['toggle_bgm', 'toggle_mix', 'toggle_track', 'toggle_notes'];
    h.values(3, { global: { ...BASE, toggle_bgm: '1' } }, { localToggles: { enabled: true, pinned } });
    expect(pinnedLabels(h)).toEqual(['Background music', 'Mix', 'Track', 'Notes']);
    const pin = pins(h)[0]!;
    pin.focus();
    pin.click();
    expect(h.take()).toEqual([{ type: 'remove_local_toggle', chatId: 'chat-a', key: 'bgm' }]);
    expect(pinnedLabels(h)).toEqual(['Mix', 'Track', 'Notes']);
    expect(document.activeElement === h.control('Background music')).toBe(true);
    h.values(4, { global: BASE }, { localToggles: { enabled: true, pinned: pinned.slice(1) } });
    expect(h.control('Background music').checked).toBe(false);
  });

  test('pins outlive the switch, because they still override the shared values', () => {
    const h = loaded();
    h.values(3, { global: BASE }, { localToggles: { enabled: false, pinned: ['toggle_sprites'] } });
    expect([local(h).checked, pinnedLabels(h)]).toEqual([false, ['Sprites']]);
  });

  test('a failed change goes back and is named', () => {
    const h = loaded();
    h.values(3, { global: BASE }, { localToggles: { enabled: true, pinned: ['toggle_bgm'] } });
    pins(h)[0]!.click();
    h.push({ type: 'error', request: 'set_toggle', message: 'set_toggle: disk full' });
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('"Unpin Background music" was not saved');
    expect(pinnedLabels(h)).toEqual(['Background music']);
    local(h).click();
    h.push({ type: 'error', request: 'set_toggle', message: 'set_toggle: disk full' });
    expect(local(h).checked).toBe(true);
  });

  test('clearing a local text shows the shared value without a false warning', () => {
    const timers = holdTimers(CONFIRM_MS);
    try {
      const h = loaded();
      const localToggles = { enabled: true, pinned: ['toggle_track'] };
      h.values(3, { global: { ...BASE, toggle_track: 'B' } }, { localToggles });
      const track = h.control('Track');
      type(track, '');
      leave(track);
      expect(h.take()).toEqual([{ type: 'set_toggle', chatId: 'chat-a', key: 'track', value: '' }]);
      h.values(4, { global: BASE }, { localToggles: { enabled: true, pinned: [] } });
      timers.elapse();
      expect([track.value, h.root.querySelector('[role=alert]')]).toEqual(['A', null]);

      type(track, '');
      leave(track);
      h.values(5, { global: BASE }, { localToggles: { enabled: true, pinned: [] } });
      timers.elapse();
      expect([track.value, h.root.querySelector('[role=alert]')]).toEqual(['A', null]);
    } finally { timers.restore(); }
  });

  test('a reconnect repeats an unanswered change', () => {
    const h = loaded();
    local(h).click();
    h.take();
    h.panel.onReconnect!();
    expect(h.take()[0]).toEqual({ type: 'set_local_toggles', chatId: 'chat-a', enabled: true });
  });
});

describe('failures', () => {
  test('a failed switch goes back to the saved value and says so', () => {
    const h = loaded();
    h.push({ type: 'error', request: 'set_toggle', message: 'set_toggle: from another window' });
    expect(h.root.querySelector('[role=alert]')).toBeNull();
    h.control('Background music').click();
    h.push({ type: 'error', request: 'set_toggle', message: 'set_toggle: disk full' });
    const alert = h.root.querySelector('[role=alert]')!;
    expect(alert.textContent).toContain('"Background music" was not saved');
    expect(alert.textContent).toContain('disk full');
    expect(h.control('Background music').checked).toBe(false);
    h.control('Background music').click();
    h.values(3, { global: { ...BASE, toggle_bgm: '1' } });
    expect(h.root.querySelector('[role=alert]')).toBeNull();
  });

  test('failed text stays in the field and can be sent again', () => {
    const h = loaded();
    const track = h.control('Track');
    type(track, 'B');
    leave(track);
    h.push({ type: 'error', request: 'set_toggle', message: 'set_toggle: disk full' });
    expect(track.value).toBe('B');
    h.take();
    track.focus();
    press(track, 'Enter');
    expect(h.take()).toEqual([{ type: 'set_toggle', chatId: 'chat-a', key: 'track', value: 'B' }]);
  });
});

describe('order and source', () => {
  test('names each module once per run, in the order of the definitions', () => {
    const h = mount();
    h.definitions([
      { type: 'checkbox', key: 'a', value: 'A', moduleId: 'm1' }, { type: 'checkbox', key: 'b', value: 'B', moduleId: 'm1' },
      { type: 'checkbox', key: 'c', value: 'C', moduleId: 'm2' }, { type: 'checkbox', key: 'd', value: 'D', moduleId: 'm1' },
    ], { attribution: { a: { name: 'First', moduleId: 'm1' }, c: { name: 'Second', moduleId: 'm2' } } });
    expect(headings(h)).toEqual(['First', 'Second', 'First']);
    expect([...h.root.querySelectorAll('section label')].filter(node => node.querySelector('[role=switch]')).map(node => node.textContent)).toEqual(['A', 'B', 'C', 'D']);
  });

  test('a single module is named without a heading', () => {
    const h = mount();
    h.definitions([{ type: 'checkbox', key: 'a', value: 'A', moduleId: 'm1' }], { attribution: { a: { name: 'Only', moduleId: 'm1' } } });
    expect(headings(h)).toEqual([]);
    expect(h.root.textContent).toContain('From Only.');
  });

  test('an unclosed group keeps the next module\'s rows and marks where they start', () => {
    const h = mount();
    h.definitions([
      { type: 'group', value: 'Open', moduleId: 'm1' }, { type: 'checkbox', key: 'a', value: 'A', moduleId: 'm1' },
      { type: 'checkbox', key: 'b', value: 'B', moduleId: 'm2' }, { type: 'group', moduleId: 'm2' },
    ], { attribution: { a: { name: 'First', moduleId: 'm1' }, b: { name: 'Second', moduleId: 'm2' } } });
    const [open, unnamed] = h.root.querySelectorAll('details');
    expect([...open!.querySelectorAll('label, p')].map(node => node.textContent)).toEqual(['A', 'Second', 'B']);
    expect(unnamed!.querySelector('summary')!.textContent).toBe('Group');
  });

  test('destroy removes the select popups and empties the host', () => {
    const h = loaded();
    expect(document.body.children.length).toBeGreaterThan(1);
    h.panel.destroy();
    expect([h.root.children.length, document.body.children.length]).toEqual([0, 1]);
  });
});

test('the translate switch swaps labels, options and sources in place without touching values', () => {
  const h = mount();
  h.definitions([
    { type: 'checkbox', key: 'hp', value: '체력', translatedValue: 'Health', moduleId: 'm1' },
    { type: 'select', key: 'mode', value: '방식', translatedValue: 'Mode', options: ['작게', '크게'], translatedOptionsByOriginal: { 작게: 'Small', 크게: 'Large' }, moduleId: 'm2' },
  ], { attribution: { hp: { name: '상태창', translatedName: 'Status', moduleId: 'm1' }, mode: { name: '날씨', translatedName: 'Weather', moduleId: 'm2' } } });
  h.values(1, { global: { toggle_mode: '1' } });
  const health = h.control('Health');
  expect([textOf(h, 'Mode'), ...headings(h)]).toEqual(['Large', 'Status', 'Weather']);
  const toggle = setupTranslateToggle({ mountTarget: document.body, sendToBackend() {}, log: LOG });
  const settings = (translateEnabled: boolean) => toggle.handleBackendMessage({ type: 'settings_pushed', settings: { translateEnabled } } as never);
  try {
    settings(false);
    expect(h.control('체력') === health).toBe(true);
    expect([textOf(h, '방식'), ...headings(h)]).toEqual(['크게', '상태창', '날씨']);
    settings(true);
    pick(h, 'Mode', 'Small작게');
    expect(h.sent.at(-1)).toEqual({ type: 'set_toggle', chatId: 'chat-a', key: 'mode', value: '0' });
  } finally {
    settings(true);
    toggle.destroy();
    h.panel.destroy();
  }
});

test('unanswered writes are repeated in the order they were last made', () => {
  const h = loaded();
  h.control('Background music').click();
  h.root.querySelector<HTMLInputElement>('input[aria-label="Local Toggles"]')!.click();
  h.control('Background music').click();
  h.take();
  h.panel.onReconnect!();
  expect(h.take().slice(0, 2).map(msg => msg.type)).toEqual(['set_local_toggles', 'set_toggle']);
});

test.each([
  ['request_toggle_definitions', 'toggles'], ['request_variables_snapshot', 'variables'],
] as const)('a failed %s is shown with a retry until the answer comes', (request, what) => {
  const h = mount();
  h.take();
  h.push({ type: 'error', request, message: 'unreadable' });
  expect(h.root.querySelector('[role=alert]')!.textContent).toContain(`Could not load the ${what}`);
  h.button('Try again').click();
  expect(h.take().map(msg => msg.type)).toEqual(['request_toggle_definitions', 'request_variables_snapshot']);
  h.push({ type: 'error', request, message: 'unreadable' });
  if (what === 'toggles') h.definitions(TOGGLES);
  else h.values(2, { global: BASE });
  expect(h.root.querySelector('[role=alert]')).toBeNull();
});

test('a load failure leaves the message about an unsaved change alone, and other chats are ignored', () => {
  const h = loaded();
  h.control('Background music').click();
  h.push({ type: 'error', request: 'set_toggle', chatId: 'chat-a', message: 'set_toggle: disk full' });
  h.push({ type: 'error', request: 'request_variables_snapshot', chatId: 'chat-b', message: 'unreadable' });
  expect(h.root.querySelectorAll('[role=alert]')).toHaveLength(1);
  h.push({ type: 'error', request: 'request_variables_snapshot', chatId: 'chat-a', message: 'unreadable' });
  h.push({ type: 'error', request: 'request_toggle_definitions', chatId: 'chat-a', message: 'unreadable' });
  expect([...h.root.querySelectorAll('[role=alert]')].map(node => node.querySelector('strong')!.textContent))
    .toEqual(['"Background music" was not saved', 'Could not load the toggles', 'Could not load the variables']);
  h.values(3, { global: BASE });
  expect(h.root.querySelectorAll('[role=alert]')).toHaveLength(2);
});

describe('unconfirmed writes', () => {
  let timers: ReturnType<typeof holdTimers>;
  beforeEach(() => { timers = holdTimers(CONFIRM_MS); });
  afterEach(() => { timers.restore(); });
  const alert = (h: ChatHarness) => h.root.querySelector('[role=alert]')?.textContent ?? null;

  test('a switch goes back and text stays, and both are named as unconfirmed', () => {
    const h = loaded();
    h.control('Background music').click();
    timers.elapse();
    expect(alert(h)).toContain('"Background music" was not confirmed');
    expect(h.control('Background music').checked).toBe(false);
    const track = h.control('Track');
    type(track, 'B');
    leave(track);
    timers.elapse();
    expect(alert(h)).toContain('Some changes were not confirmed');
    expect(track.value).toBe('B');
    h.values(3, { global: { ...BASE, toggle_bgm: '1', toggle_track: 'B' } });
    expect([alert(h), h.control('Background music').checked]).toEqual([null, true]);
  });

  test('a reconnect sends the latest unanswered choice again', () => {
    const h = loaded();
    const bgm = h.control('Background music');
    bgm.click();
    bgm.click();
    bgm.click();
    h.take();
    h.panel.onReconnect!();
    expect(h.take()[0]).toEqual({ type: 'set_toggle', chatId: 'chat-a', key: 'bgm', value: '1' });
  });

  test('a failure from the previous chat is not shown in the next one', () => {
    const h = loaded();
    h.control('Background music').click();
    h.open('chat-b');
    h.push({ type: 'error', request: 'set_toggle', message: 'set_toggle: disk full' });
    timers.elapse();
    expect(alert(h)).toBeNull();
  });
});
