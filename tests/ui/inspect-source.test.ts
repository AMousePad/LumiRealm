import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { asset, C1, C2, card, isShown, M1, mod, mount, wait, type Harness } from './inspect-harness.js';

let h: Harness;
beforeEach(() => { h = mount(); });
afterEach(() => { h.close(); });

const requests = (): unknown[] => h.ofType('request_viewer_data').map(msg => msg.source);
const chat = (chatId: string | null, characterId?: string | null): void => h.push({ type: 'set_active_chat', chatId, ...(characterId !== undefined ? { characterId } : {}) } as never);
const pickerName = (): string => h.root.querySelector('[aria-haspopup=listbox]')!.getAttribute('aria-label')!;

describe('source list', () => {
  test('asks for cards, then modules, and shows loading rather than an empty state', () => {
    expect(h.sent).toEqual([{ type: 'get_cards' }, { type: 'request_modules' }]);
    expect(h.root.querySelector('[role=status][aria-label=Loading]')).not.toBeNull();
    expect(h.text()).not.toContain('Nothing to inspect');
  });

  test('groups characters and modules in the order received, with attachment counts', () => {
    h.cards(card('c2', 'Second'), card('c1', null));
    h.modules([mod('m1', 'Tools'), mod('m2', '')], { c2: [{ id: 'm1', name: 'Tools' }, { id: 'm2', name: '' }], c1: [{ id: 'm1', name: 'Tools' }] });
    expect(h.options()).toEqual([
      { value: 'character::c2', label: 'Second (+2 modules)', group: 'Characters' },
      { value: 'character::c1', label: '(missing) (+1 module)', group: 'Characters' },
      { value: 'module::m1', label: 'Tools', group: 'Modules' },
      { value: 'module::m2', label: '(unnamed)', group: 'Modules' },
    ]);
  });

  test('an empty library disables the picker and says how to fill it', () => {
    h.cards();
    expect(h.text()).not.toContain('Nothing to inspect');
    h.modules([]);
    expect(h.text()).toContain('Nothing to inspect yet');
    expect(h.root.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.hasAttribute('disabled')).toBe(true);
  });

  test('loads the first character, and a picked module, with the exact source', () => {
    h.cards(card('c1'), card('c2'));
    h.modules([mod('m1')]);
    h.pick('module::m1');
    expect(requests()).toEqual([C1, M1]);
  });
});

describe('loading', () => {
  test('a push for another source is ignored', () => {
    h.cards(card('c1'), card('c2'));
    h.data(C2, { creatorNotes: 'Wrong one' });
    expect(h.text()).not.toContain('Wrong one');
    expect(h.sectionLabels()).toEqual([]);
  });

  test('an error while loading is shown with a retry, and a later push recovers', () => {
    h.cards(card('c1'));
    h.push({ type: 'error', request: 'request_viewer_data', message: 'Viewer assembly failed: boom' });
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('Viewer assembly failed: boom');
    h.control('Try again').click();
    expect(requests()).toEqual([C1, C1]);
    h.data(C1, { creatorNotes: 'Hello' });
    expect(h.root.querySelector('[role=alert]')).toBeNull();
    expect(h.text()).toContain('Hello');
  });

  test('a load without an answer can be repeated, and a late answer still counts', () => {
    jest.useFakeTimers();
    try {
      h.cards(card('c1'));
      jest.advanceTimersByTime(29_000);
      expect(h.root.querySelector('[role=alert]')).toBeNull();
      jest.advanceTimersByTime(2_000);
      expect(h.root.querySelector('[role=alert]')!.textContent).toContain('No reply from the server.');
      h.control('Try again').click();
      expect(requests()).toEqual([C1, C1]);
      jest.advanceTimersByTime(31_000);
      h.data(C1, { creatorNotes: 'Hello' });
      expect(h.root.querySelector('[role=alert]')).toBeNull();
      expect(h.text()).toContain('Hello');
    } finally { jest.useRealTimers(); }
  });

  test('errors of other requests do not end a load', () => {
    h.cards(card('c1'));
    h.push({ type: 'error', request: 'import_card_from_upload', message: 'Import failed' }, { type: 'error', message: 'Other' });
    expect(h.root.querySelector('[role=alert]')).toBeNull();
  });

  test('a failed refresh keeps the contents and says they may be old', () => {
    h.cards(card('c1'));
    h.data(C1, { creatorNotes: 'Hello' });
    h.control('Load the selected source again').click();
    h.data(C1, { creatorNotes: 'Hello' });
    h.cards(card('c1'));
    h.push({ type: 'error', request: 'request_viewer_data', message: 'Viewer assembly failed: boom' });
    expect(h.text()).toContain('may be out of date');
    expect(h.text()).toContain('Hello');
    h.data(C1, { creatorNotes: 'Hello' });
    expect(h.text()).not.toContain('may be out of date');
  });

  test('data that was read before what is on screen is ignored', () => {
    h.cards(card('c1'));
    h.data(C1, { creatorNotes: 'New', ts: 20 });
    h.data(C1, { creatorNotes: 'Old', ts: 10 });
    expect(h.text()).toContain('New');
    h.data(C1, { creatorNotes: 'Newest', ts: 21 });
    expect(h.text()).toContain('Newest');
  });

  test('refresh loads once, and does nothing without a source', () => {
    const refresh = h.control('Load the selected source again');
    refresh.click();
    expect(requests()).toEqual([]);
    h.cards(card('c1'));
    h.data(C1);
    refresh.click();
    expect(requests()).toEqual([C1, C1]);
  });

  test('offers the sections each kind has, and never the CJS text', () => {
    h.cards(card('c1'));
    h.modules([mod('m1')]);
    h.data(C1, { creatorNotes: 'Hi' });
    expect(h.sectionLabels()).toEqual(['Notes', 'Assets', 'Lore', 'Triggers', 'Defaults', 'HTML']);
    h.data(C1, { creatorNotes: '  ' });
    expect(h.sectionLabels()).toEqual(['Assets', 'Lore', 'Triggers', 'Defaults', 'HTML']);
    h.pick('module::m1');
    h.data(M1, { cjs: 'secret()' });
    expect(h.sectionLabels()).toEqual(['Assets', 'Lore', 'Regex', 'Triggers', 'HTML']);
    expect(h.root.textContent).not.toContain('secret()');
  });

  test('fetch warnings are shown in every section', () => {
    h.cards(card('c1'));
    h.data(C1, { fetchWarnings: ['world_book a: gone', 'world_book b: gone'] });
    h.section('Lore');
    expect(h.text()).toContain('world_book a: gone world_book b: gone');
  });
});

describe('list updates', () => {
  test('S-5: a new card list refetches without resetting the view', async () => {
    h.cards(card('c1'), card('c2'));
    h.data(C1, { assets: [asset('a1'), asset('b1')] });
    h.section('Assets');
    const search = h.root.querySelector<HTMLInputElement>('[type=search]')!;
    h.type(search, 'a1');
    await wait(100);
    h.section('Defaults');
    h.type(h.editor(), 'x=1');
    h.cards(card('c1', 'Renamed'), card('c2'));
    expect(requests()).toEqual([C1, C1]);
    expect(h.editor().value).toBe('x=1');
    expect(search.value).toBe('a1');
    expect(pickerName()).toBe('Source: Renamed');
  });

  test('a list that repeats while loading asks once more after the reply, not before', () => {
    h.cards(card('c1'));
    h.cards(card('c1'));
    h.modules([], { c1: [] });
    expect(requests()).toEqual([C1]);
    h.data(C1);
    expect(requests()).toEqual([C1, C1]);
  });

  test('a deleted source gives way to the first remaining one', () => {
    h.cards(card('c1'), card('c2'));
    h.data(C1);
    h.cards(card('c2'));
    expect(requests()).toEqual([C1, C2]);
  });

  test('S-6: deleting the last source does not request it again', () => {
    h.cards(card('c1'));
    h.modules([]);
    h.data(C1, { creatorNotes: 'Hi' });
    const before = requests().length;
    h.cards();
    expect(requests().length).toBe(before);
    expect(h.text()).toContain('Nothing to inspect yet');
    expect(h.sectionLabels()).toEqual([]);
  });

  test('attachment changes refetch only the selected character', () => {
    h.cards(card('c1'), card('c2'));
    h.data(C1);
    h.push({ type: 'attached_modules_pushed', characterId: 'c2', attached: [] });
    expect(requests()).toEqual([C1]);
    h.push({ type: 'attached_modules_pushed', characterId: 'c1', attached: [{ id: 'm1', name: 'm1' }] });
    expect(requests()).toEqual([C1, C1]);
    expect(pickerName()).toContain('(+1 module)');
  });
});

describe('following the open chat', () => {
  test('follows a change once, and repeats do not undo a manual choice', () => {
    h.cards(card('c1'), card('c2'));
    chat('chat', 'c2');
    expect(requests()).toEqual([C1, C2]);
    h.pick('character::c1');
    chat('chat', 'c2');
    expect(requests()).toEqual([C1, C2, C1]);
    h.control('Switch to the character of the open chat').click();
    expect(requests()).toEqual([C1, C2, C1, C2]);
  });

  test('the jump control hides without a known character and waits for an unknown one', () => {
    h.cards(card('c1'));
    const name = 'Switch to the character of the open chat';
    expect(h.maybe(name)).toBeNull();
    chat('chat', 'c9');
    expect(h.control(name).disabled).toBe(true);
    h.cards(card('c1'), card('c9'));
    expect(requests().at(-1)).toEqual({ kind: 'character', characterId: 'c9' });
    chat(null, null);
    expect(h.maybe(name)).toBeNull();
  });

  test('S-24: a manual choice cancels a pending follow', () => {
    h.cards(card('c1'), card('c2'));
    chat('chat', 'c9');
    h.pick('character::c2');
    h.cards(card('c1'), card('c2'), card('c9'));
    expect(pickerName()).toBe('Source: c2');
  });
});

describe('showSource', () => {
  test('works before any list arrived and survives the first replies', () => {
    h.panel.showSource(M1);
    expect(requests()).toEqual([M1]);
    h.cards(card('c1'));
    chat('chat', 'c1');
    h.modules([mod('m1', 'Tools')], { c1: [] });
    h.data(M1);
    expect(requests()).toEqual([M1]);
    expect(pickerName()).toBe('Source: Tools');
  });

  test('overrides a follow that the replayed messages started, and a real chat change still follows', () => {
    h.cards(card('c1'), card('c2'));
    chat('chat', 'c2');
    h.panel.showSource(C1);
    h.cards(card('c1'), card('c2'));
    chat('chat', 'c2');
    expect(pickerName()).toBe('Source: c1');
    chat('other', 'c1');
    chat('third', 'c2');
    expect(pickerName()).toBe('Source: c2');
  });
});

test('creator notes go through the sanitising renderer', () => {
  h.cards(card('c1'));
  h.data(C1, { creatorNotes: '<p onclick="x()">Hi</p><script>bad()</script>' });
  const notes = [...h.root.querySelectorAll('[role=tabpanel] p')].find(isShown)!;
  expect(notes.textContent).toBe('Hi');
  expect(notes.hasAttribute('onclick')).toBe(false);
  expect(h.root.querySelector('script')).toBeNull();
});

test('S-32: a regex rule shows its whole replacement, and dividers only their name', () => {
  h.modules([mod('m1')]);
  const replace = 'r'.repeat(900);
  const rule = { id: 'r1', name: 'Rule', find: 'f(.*)', replace, placement: '', target: 'editdisplay', disabled: true, moduleId: 'm1234567890' };
  h.data(M1, { regex: [{ ...rule, id: 'r0', name: 'Heading', divider: true }, rule] });
  h.section('Regex');
  const rows = [...h.root.querySelectorAll('details')].filter(isShown);
  expect(rows.length).toBe(1);
  expect(h.text()).toContain('Heading');
  expect(rows[0]!.textContent).toContain(replace);
  expect(rows[0]!.textContent).toContain('Disabled');
  rows[0]!.open = true;
  h.data(M1, { regex: [{ ...rule, name: 'New name' }] });
  expect([...h.root.querySelectorAll('details')].find(isShown)!.open).toBe(true);
});

test('destroy empties the host and removes the picker popup', () => {
  h.cards(card('c1'));
  h.options();
  h.panel.destroy();
  expect(h.root.childElementCount).toBe(0);
  expect(document.querySelector('[role=listbox]')).toBeNull();
});
