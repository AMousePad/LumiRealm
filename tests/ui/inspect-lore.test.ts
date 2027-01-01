import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import type { ViewerLorebookEntry, ViewerLorebookGroup } from '../../src/types/messages.js';
import { buildTree, positionLabel } from '../../src/ui/inspect/lore-model.js';
import { C1, C2, card, M1, mod, mount, wait, type Harness } from './inspect-harness.js';

const entry = (id: string, more: Partial<ViewerLorebookEntry> = {}): ViewerLorebookEntry => ({ id, key: [], content: `${id} text`, comment: id, ...more });
const group = (entries: ViewerLorebookEntry[], more: Partial<ViewerLorebookGroup> = {}): ViewerLorebookGroup => ({ groupName: 'Book', groupId: 'b1', entries, ...more });

let h: Harness;
const show = (...lorebook: ViewerLorebookGroup[]): void => { h.data(C1, { lorebook }); h.section('Lore'); };
const row = (id: string): HTMLDetailsElement => h.root.querySelector<HTMLDetailsElement>(`[data-entry-id="${id}"]`)!;
const status = (id: string): string => row(id).querySelector('[role=img]')!.getAttribute('aria-label')!;

beforeEach(() => { h = mount(); h.cards(card('c1'), card('c2')); h.modules([mod('m1')]); });
afterEach(() => { h.close(); });

describe('reading', () => {
  test('explains the three states and applies disabled over constant over enabled', () => {
    show(group([entry('k', { constant: true }), entry('e'), entry('d', { constant: true, disabled: true })]));
    const legend = h.root.querySelector('[aria-label="Lorebook entry status legend"]')!;
    for (const name of ['Constant', 'Enabled', 'Disabled']) expect(legend.textContent).toContain(name);
    expect(['k', 'e', 'd'].map(status)).toEqual(['Constant', 'Enabled', 'Disabled']);
  });

  test('an open entry shows keys, position, order and the full prompt', () => {
    show(group([entry('a', { key: ['x', 'y'], position: 4, depth: 3, orderValue: 7, content: 'one\n  two' }), entry('b', { comment: '', key: ['k1', 'k2'] }), entry('c', { comment: '' })]));
    h.expand(row('a'));
    for (const text of ['x, y', 'depth 3', '7', 'one\n  two']) expect(row('a').textContent).toContain(text);
    expect(row('b').textContent).toContain('k1, k2');
    expect(row('c').textContent).toContain('(unnamed)');
    expect([0, 1, 2, 3, 5, 6, 9].map(position => positionLabel(entry('p', { position })))).toEqual(['before char', 'after char', 'before AN', 'after AN', 'before ex', 'after ex', 'pos 9']);
  });

  test('legacy cards only say to import again', () => {
    h.data(C1, { lorebook: [group([entry('a')])], lorebookNeedsReimport: true });
    h.section('Lore');
    expect(h.text()).toContain('Import it again');
    expect(row('a')).toBeNull();
  });

  test('folders, links, user additions and missing folders', () => {
    show(group([
      entry('f', { risuMode: 'folder', risuFolderKey: 'k' }), entry('in', { risuFolderRef: 'k' }), entry('lost', { risuFolderRef: 'nope' }),
      entry('link', { risuMode: 'child', comment: '' }), entry('mine', { fromRisu: false }),
    ]));
    expect(row('f').open).toBe(false);
    expect(row('f').contains(row('in'))).toBe(true);
    expect(row('f').contains(row('lost'))).toBe(false);
    expect(row('link').textContent).toBe('(linked entry)');
    expect(h.text()).toContain('User additions (1)');
  });

  test('S-26: a nested folder appears once, inside its parent, with its entries', () => {
    show(group([
      entry('outer', { risuMode: 'folder', risuFolderKey: 'o' }), entry('inner', { risuMode: 'folder', risuFolderKey: 'i', risuFolderRef: 'o' }), entry('leaf', { risuFolderRef: 'i' }),
    ]));
    expect(h.root.querySelectorAll('[data-entry-id="inner"]').length).toBe(1);
    expect(row('outer').contains(row('inner'))).toBe(true);
    expect(row('inner').contains(row('leaf'))).toBe(true);
  });

  test('folders that contain each other do not loop or vanish', () => {
    const tree = buildTree([entry('a', { risuMode: 'folder', risuFolderKey: 'a', risuFolderRef: 'b' }), entry('b', { risuMode: 'folder', risuFolderKey: 'b', risuFolderRef: 'a' })]);
    expect(tree.map(node => node.entry.id)).toEqual(['a', 'b']);
  });

  test('pushes keep rows, focus and expansion, and a fresh load resets them', () => {
    show(group([entry('a'), entry('b')]));
    h.expand(row('b'));
    const node = row('b');
    node.querySelector('summary')!.focus();
    show(group([entry('new'), entry('b', { content: 'changed' })]));
    expect(row('b')).toBe(node);
    expect(node.open).toBe(true);
    expect(node.textContent).toContain('changed');
    expect(document.activeElement).toBe(node.querySelector('summary'));
    h.control('Load the selected source again').click();
    show(group([entry('b')]));
    expect(row('b').open).toBe(false);
  });

  test('the cached module name replaces the original in the book title', () => {
    h.modules([mod('m1', '도구', { translatedName: 'Tools' })]);
    show(group([entry('a')], { groupName: 'Module: 도구', moduleId: 'm1' }));
    const title = h.root.querySelector('[data-group-id] strong') as HTMLElement;
    expect(title.textContent).toBe('Module: Tools');
    expect(title.title).toBe('Module: 도구');
  });
});

test('a change without an answer ends and can be repeated', () => {
  jest.useFakeTimers();
  try {
    show(group([entry('d', { disabled: true })]));
    h.expand(row('d'));
    h.control('Enable entry').click();
    jest.advanceTimersByTime(31_000);
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('No reply from the server.');
    h.control('Enable entry').click();
    expect(h.ofType('set_viewer_lorebook_entry_disabled')).toHaveLength(2);
  } finally { jest.useRealTimers(); }
});

describe('enabling and disabling', () => {
  const result = (more: object = {}): void => h.push({ type: 'viewer_lorebook_entry_disabled_result', source: C1, worldBookId: 'b1', entryId: 'd', disabled: false, ok: true, ...more } as never);
  beforeEach(() => {
    show(group([entry('d', { constant: true, disabled: true })]));
    h.expand(row('d'));
    h.control('Enable entry').click();
  });

  test('sends the exact message and waits for the result even if a push comes first', () => {
    expect(h.sent.at(-1)).toEqual({ type: 'set_viewer_lorebook_entry_disabled', source: C1, worldBookId: 'b1', entryId: 'd', disabled: false });
    show(group([entry('d', { constant: true, disabled: false })]));
    expect(h.control('Enabling…').disabled).toBe(true);
    result();
    expect(row('d').open).toBe(true);
    expect(status('d')).toBe('Constant');
    expect(h.control('Disable entry').disabled).toBe(false);
  });

  test('a refusal is shown and changes nothing', () => {
    result({ ok: false, error: 'A repair is in progress' });
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('Could not update lorebook entry: A repair is in progress');
    expect(status('d')).toBe('Disabled');
  });

  test('a reconnect gives up on the lost result', () => {
    h.panel.onReconnect!();
    expect(h.control('Enable entry').disabled).toBe(false);
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('connection dropped');
  });

  test('a result for another source is ignored', () => {
    result({ source: C2 });
    expect(h.control('Enabling…').disabled).toBe(true);
  });
});

describe('opening in Lumiverse', () => {
  test('opens one entry, and the source\'s own book even when a module book comes first', async () => {
    show(group([entry('m')], { groupId: 'mb', moduleId: 'm1' }), group([entry('a')]));
    h.control('Open book').click();
    h.expand(row('a'));
    h.control('Open in Lumiverse', row('a')).click();
    await wait();
    expect(h.opened).toEqual([{ book: 'b1' }, { book: 'b1', entry: 'a' }]);
  });

  test('lore that only lives in the module file has no actions', () => {
    h.pick('module::m1');
    h.data(M1, { lorebook: [group([entry('a')], { groupId: 'module', moduleId: 'm1' })] });
    h.section('Lore');
    h.expand(row('a'));
    expect(row('a').textContent).toContain('a text');
    for (const name of ['Open book', 'Open in Lumiverse', 'Disable entry']) expect(h.maybe(name)).toBeNull();
  });

  test('is busy while pending, ignores a second click and shows a failure', async () => {
    let fail = (_: Error): void => {};
    h.openResult = new Promise((_, reject) => { fail = reject; });
    show(group([entry('a')]));
    const open = h.control('Open book');
    open.click();
    open.click();
    expect(h.opened.length).toBe(1);
    expect(h.control('Opening…').disabled).toBe(true);
    fail(new Error('no surface'));
    await wait();
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('Could not open this lorebook in Lumiverse: no surface');
    expect(h.control('Open book').disabled).toBe(false);
  });

  test('S-23: a late failure is not pinned on the source shown now', async () => {
    let fail = (_: Error): void => {};
    h.openResult = new Promise((_, reject) => { fail = reject; });
    show(group([entry('a')]));
    h.control('Open book').click();
    h.pick('character::c2');
    h.data(C2, { lorebook: [group([entry('z')], { groupId: 'b2' })] });
    h.section('Lore');
    fail(new Error('no surface'));
    await wait();
    expect(h.root.querySelector('[role=alert]')).toBeNull();
    expect(document.body.textContent).toContain('no surface');
  });
});
