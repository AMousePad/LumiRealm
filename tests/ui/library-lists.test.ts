import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import { mountLibrary, type LibraryOptions } from '../../src/ui/library/index.js';
import { currentTask, finishTask, startTask } from '../../src/ui/busy.js';
import type { ViewerSourceRef } from '../../src/types/messages.js';
import { browser, button, card, closeBrowser, mod, mount, openBrowser, openRow, picker, region, row, tab, tick, type Mounted } from './library-dom.js';

let lib: Mounted;
const inspected: ViewerSourceRef[] = [];
const build = (options: Partial<LibraryOptions> = {}): Mounted => lib = mount(mountLibrary, { onInspect: source => inspected.push(source), ...options });
const ALPHA = mod('m-alpha', 'Alpha', { uploaded_at: 100, lorebook_count: 3, regex_count: 5, trigger_count: 2, asset_count: 1 });
const BETA = mod('m-beta', 'Beta', { uploaded_at: 200 });

beforeEach(() => { openBrowser(); inspected.length = 0; });
afterEach(() => { lib.panel.destroy(); closeBrowser(); });

const visibleText = (node: Element): string => {
  const copy = node.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll('[hidden]')) hidden.remove();
  return copy.textContent!;
};
const section = (id: string): HTMLElement => lib.root.querySelector<HTMLElement>(`#lr-library-${id}`)!;
const type = async (scope: ParentNode, text: string): Promise<HTMLInputElement> => {
  const input = scope.querySelector<HTMLInputElement>('input[type=search]')!;
  input.value = text;
  input.dispatchEvent(new browser.Event('input') as never);
  await tick(100);
  return input;
};
const names = (scope: ParentNode): (string | null)[] => [...scope.querySelectorAll('summary strong')].map(node => node.textContent);

describe('mount', () => {
  test('asks for characters, then modules, and nothing else', () => {
    build();
    expect(lib.sent).toEqual([{ type: 'get_cards' }, { type: 'request_modules' }]);
  });

  test('asks for both lists again after a reconnect', () => {
    build();
    lib.panel.onReconnect!();
    expect(lib.messages('get_cards')).toHaveLength(2);
    expect(lib.messages('request_modules')).toHaveLength(2);
    expect(lib.messages('request_connections_list')).toHaveLength(0);
    tab('Import', lib.root).click();
    lib.panel.onReconnect!();
    expect(lib.messages('request_connections_list')).toHaveLength(2);
  });

  test('shows loading until the first push, then an empty state', () => {
    build();
    expect(section('modules').querySelector('[role=status][aria-label="Loading modules"]')!.hasAttribute('hidden')).toBe(false);
    expect(visibleText(section('modules'))).not.toContain('No modules yet');
    lib.push({ type: 'modules_pushed', modules: [] });
    expect(visibleText(section('modules'))).toContain('No modules yet');
    expect(picker(region('Global modules')).trigger.disabled).toBe(true);
    expect(visibleText(section('characters'))).not.toContain('No characters yet');
    lib.push({ type: 'cards_updated', cards: [] });
    expect(visibleText(section('characters'))).toContain('No characters yet');
  });

  test('has three sections with counts', () => {
    build();
    lib.push({ type: 'cards_updated', cards: [card('c1', 'One'), card('c2', 'Two')] });
    lib.push({ type: 'modules_pushed', modules: [ALPHA] });
    expect([...lib.root.querySelectorAll('[role=tab]')].map(node => node.textContent)).toEqual(['Characters2', 'Modules1', 'Import']);
    expect(section('characters').hidden).toBe(false);
    tab('Modules', lib.root).click();
    expect(section('characters').hidden).toBe(true);
    expect(section('modules').hidden).toBe(false);
  });

  test('destroy empties the host and removes every popup', () => {
    build();
    lib.push({ type: 'cards_updated', cards: [card('c1', 'One')] });
    lib.push({ type: 'modules_pushed', modules: [ALPHA] });
    openRow('character', 'c1', lib.root);
    lib.panel.destroy();
    expect(lib.root.childElementCount).toBe(0);
    expect([...document.body.children]).toEqual([lib.root]);
  });
});

describe('characters', () => {
  beforeEach(() => {
    build();
    lib.push({ type: 'cards_updated', cards: [card('c2', 'Second', { uses_lua: true }), card('c1', 'First')] });
    lib.push({ type: 'modules_pushed', modules: [ALPHA, BETA], attached_by_character: { c1: [{ id: 'm-alpha', name: 'Alpha' }] } });
  });

  test('keeps the received order and shows attachments without opening', () => {
    expect(names(section('characters'))).toEqual(['Second', 'First']);
    expect(row('character', 'c1', lib.root).querySelector('summary')!.textContent).toContain('1 module attached');
    expect(row('character', 'c2', lib.root).querySelector('summary')!.textContent).toContain('No modules');
  });

  test('attaches a picked module, newest first in the picker', () => {
    const open = openRow('character', 'c2', lib.root);
    expect(button('Attach', open).disabled).toBe(true);
    expect(open.textContent).toContain('Attach module (2 available)');
    expect(picker(open).options().map(option => option.value)).toEqual(['m-beta', 'm-alpha']);
    picker(open).pick('m-alpha');
    expect(button('Attach', open).disabled).toBe(false);
    button('Attach', open).click();
    const [msg] = lib.messages('attach_module');
    expect(msg).toMatchObject({ characterId: 'c2', moduleId: 'm-alpha' });
    expect(button('Attaching…', open).getAttribute('aria-busy')).toBe('true');
    expect(currentTask()?.id).toBe(msg!.requestId!);
    lib.push({ type: 'attached_modules_pushed', characterId: 'c2', attached: [{ id: 'm-alpha', name: 'Alpha' }] });
    lib.push({ type: 'operation_progress', operationId: msg!.requestId!, phase: 'done', title: '', message: '', fraction: 1 });
    expect(currentTask()).toBeNull();
    expect(button('Attach', open).disabled).toBe(true);
    expect(button('Detach "Alpha"', open).disabled).toBe(false);
  });

  test('detaches through the chip, and only that chip is busy', () => {
    lib.push({ type: 'attached_modules_pushed', characterId: 'c1', attached: [{ id: 'm-alpha', name: 'Alpha' }, { id: 'm-beta', name: 'Beta' }] });
    const open = openRow('character', 'c1', lib.root);
    expect(visibleText(open)).toContain('Every available module is already attached.');
    button('Detach "Alpha"', open).click();
    expect(lib.messages('detach_module')[0]).toMatchObject({ characterId: 'c1', moduleId: 'm-alpha' });
    expect(button('Removing…', open).getAttribute('aria-busy')).toBe('true');
    expect(button('Detach "Beta"', open).getAttribute('aria-busy')).toBe('false');
    expect(button('Detach "Beta"', open).title).toBe('Wait for "Removing module" to finish.');
  });

  test('a module deleted from the library can still be detached', () => {
    lib.push({ type: 'attached_modules_pushed', characterId: 'c1', attached: [{ id: 'gone', name: '(missing, module deleted from library)' }] });
    button('Detach "(missing, module deleted from library)"', openRow('character', 'c1', lib.root)).click();
    expect(lib.messages('detach_module')[0]).toMatchObject({ moduleId: 'gone' });
  });

  test('pushes keep the picked module, the open list with its search, focus and open rows', () => {
    const open = openRow('character', 'c2', lib.root);
    const select = picker(open);
    select.pick('m-alpha');
    select.open();
    const search = select.panel.querySelector('input')!;
    search.value = 'bet';
    search.dispatchEvent(new browser.Event('input') as never);
    search.focus();
    lib.push({ type: 'modules_pushed', modules: [ALPHA, BETA, mod('m-new', 'New')], attached_by_character: {} });
    lib.push({ type: 'cards_updated', cards: [card('c1', 'First'), card('c2', 'Second')] });
    expect(row('character', 'c2', lib.root)).toBe(open);
    expect(open.open).toBe(true);
    expect(names(section('characters'))).toEqual(['First', 'Second']);
    expect(select.trigger.getAttribute('aria-expanded')).toBe('true');
    expect(select.options().map(option => option.value)).toEqual(['m-beta']);
    expect(document.activeElement).toBe(search);
    expect(select.trigger.textContent).toBe('Alpha');
    expect(button('Attach', open).disabled).toBe(false);
  });

  test('a focused control in a row that moves keeps focus', () => {
    const inspect = button('Inspect', openRow('character', 'c1', lib.root));
    inspect.focus();
    lib.push({ type: 'cards_updated', cards: [card('c1', 'First'), card('c2', 'Second')] });
    expect(document.activeElement).toBe(inspect);
  });

  test('search filters by name or id, survives pushes and reports the count', async () => {
    const open = openRow('character', 'c1', lib.root);
    const input = await type(section('characters'), ' FIR');
    input.focus();
    expect(names(section('characters'))).toEqual(['First']);
    expect(visibleText(section('characters'))).toContain('1 of 2');
    lib.push({ type: 'cards_updated', cards: [card('c2', 'Second'), card('c1', 'First'), card('c3', 'Firm')] });
    expect(names(section('characters'))).toEqual(['First', 'Firm']);
    expect(input.value).toBe(' FIR');
    expect(document.activeElement).toBe(input);
    await type(section('characters'), 'zzz ');
    expect(visibleText(section('characters'))).toContain('No matches for "zzz ".');
    await type(section('characters'), '');
    expect(row('character', 'c1', lib.root)).toBe(open);
    expect(open.open).toBe(true);
  });

  test('exports and inspects', () => {
    const open = openRow('character', 'c1', lib.root);
    button('Export', open).click();
    button('Inspect', open).click();
    expect(lib.messages('export_character')).toEqual([{ type: 'export_character', characterId: 'c1' }]);
    expect(inspected).toEqual([{ kind: 'character', characterId: 'c1' }]);
  });

  test('uses the cached translation and keeps the original as a tooltip', () => {
    lib.push({ type: 'cards_updated', cards: [card('c1', '이름', { translated_character_name: 'Name' }), card('c2', null)] });
    const title = row('character', 'c1', lib.root).querySelector('strong')!;
    expect(title.textContent).toBe('Name');
    expect(title.title).toBe('이름');
    expect(names(section('characters'))[1]).toBe('(character missing)');
  });
});

describe('modules', () => {
  test('rows show counts, attachments and the access flags', () => {
    build();
    lib.push({ type: 'cards_updated', cards: [card('c1', 'One')] });
    lib.push({
      type: 'modules_pushed', modules: [ALPHA, { ...BETA, low_level_access: true, has_cjs: true }],
      attached_by_character: { c1: [{ id: 'm-alpha', name: 'Alpha' }] },
    });
    const alpha = visibleText(row('module', 'm-alpha', lib.root));
    const beta = visibleText(row('module', 'm-beta', lib.root));
    expect(alpha).toContain('3 lore · 5 regex · 2 triggers · 1 asset');
    expect(alpha).toContain('1 attached');
    expect(alpha).not.toContain('Low-level access');
    expect(beta).toContain('(empty)');
    expect(beta).not.toContain('attached');
    expect(beta).toContain('Low-level access');
    expect(beta).toContain('CJS not run');
    lib.push({ type: 'cards_updated', cards: [] });
    expect(visibleText(row('module', 'm-alpha', lib.root))).not.toContain('attached');
  });

  test('renders the description once and keeps it across pushes', () => {
    build();
    const described = { ...ALPHA, description: 'Some **bold** text' };
    lib.push({ type: 'modules_pushed', modules: [described] });
    const bold = [...openRow('module', 'm-alpha', lib.root).querySelectorAll('strong')].find(node => node.textContent === 'bold')!;
    expect(bold).toBeDefined();
    lib.push({ type: 'modules_pushed', modules: [described] });
    expect(bold.isConnected).toBe(true);
  });

  test('delete asks first', () => {
    build();
    lib.push({ type: 'modules_pushed', modules: [ALPHA] });
    const open = openRow('module', 'm-alpha', lib.root);
    const asked: string[] = [];
    let answer = false;
    (browser as unknown as { confirm(text: string): boolean }).confirm = text => { asked.push(text); return answer; };
    button('Delete', open).click();
    expect(asked).toEqual(['Delete module "Alpha"?']);
    expect(lib.messages('delete_module')).toEqual([]);
    answer = true;
    button('Delete', open).click();
    expect(lib.messages('delete_module')[0]).toMatchObject({ moduleId: 'm-alpha' });
  });

  test.each(['done', 'error'] as const)('deletion stays busy until its own %s', phase => {
    build();
    const snapshot = { type: 'modules_pushed', modules: [ALPHA] } as const;
    lib.push(snapshot);
    const open = openRow('module', 'm-alpha', lib.root);
    (browser as unknown as { confirm(): boolean }).confirm = () => true;
    button('Delete', open).click();
    const { requestId } = lib.messages('delete_module')[0]!;
    lib.push(snapshot);
    lib.push({ type: 'operation_progress', operationId: 'other', title: 'Other', phase: 'done', message: '', fraction: 1 });
    lib.push({ type: 'operation_progress', operationId: requestId!, title: '', phase: 'progress', message: '', fraction: null });
    expect(currentTask()?.id).toBe(requestId!);
    expect(button('Deleting…', open).disabled).toBe(true);
    expect(button('Deleting…', open).getAttribute('aria-busy')).toBe('true');
    expect(tab('Characters', lib.root).disabled).toBe(false);
    // The progress window may release the lock first.
    finishTask(requestId!);
    lib.push({ type: 'operation_progress', operationId: requestId!, title: '', phase, message: 'Result', fraction: 1 });
    expect(currentTask()).toBeNull();
    expect(button('Delete', open).disabled).toBe(false);
    const alert = lib.root.querySelector('[role=alert]');
    if (phase === 'error') expect(alert!.textContent).toContain('Result');
    else expect(alert).toBeNull();
  });

  test('refresh sends one more request', () => {
    build();
    button('Re-fetch the module list.', lib.root).click();
    expect(lib.messages('request_modules')).toHaveLength(2);
  });

  test('global modules send the whole set and wait for the server', () => {
    build();
    lib.push({ type: 'modules_pushed', modules: [ALPHA, BETA], global_module_ids: ['m-alpha', 'deleted-id'] });
    const global = region('Global modules');
    expect(global.textContent).toContain('deleted-id');
    picker(global).pick('m-beta');
    const [msg] = lib.messages('set_global_modules');
    expect(msg!.moduleIds).toEqual(['m-alpha', 'deleted-id', 'm-beta']);
    expect(global.getAttribute('aria-busy')).toBe('true');
    expect(global.textContent).not.toContain('Beta');
    expect(button('Remove Alpha', global).disabled).toBe(true);
    lib.push({ type: 'operation_progress', operationId: msg!.requestId!, title: '', phase: 'error', message: '', error: 'No space', fraction: null });
    expect(lib.root.querySelector('[role=alert]')!.textContent).toContain('Updating global modules failed: No space');
    expect(global.textContent).not.toContain('Beta');
    button('Remove deleted-id', global).click();
    expect(lib.messages('set_global_modules')[1]!.moduleIds).toEqual(['m-alpha']);
  });

  test('a push that changes nothing leaves the global picker alone', () => {
    build();
    const snapshot = { type: 'modules_pushed', modules: [ALPHA, BETA], global_module_ids: ['m-alpha'] } as const;
    lib.push(snapshot);
    const remove = button('Remove Alpha', region('Global modules'));
    remove.focus();
    lib.push(snapshot);
    expect(document.activeElement).toBe(remove);
  });
});

describe('the shared lock', () => {
  test('disables actions, says which task runs, and leaves the rest usable', () => {
    build();
    lib.push({ type: 'cards_updated', cards: [card('c1', 'One')] });
    lib.push({ type: 'modules_pushed', modules: [ALPHA], attached_by_character: {}, global_module_ids: ['m-alpha'] });
    const character = openRow('character', 'c1', lib.root);
    const module = openRow('module', 'm-alpha', lib.root);
    const gated = [button('Export', character), picker(character).trigger, button('Export', module), button('Delete', module),
      ...['Import card', 'Import module', 'Import preset', 'Import lorebook', 'Import regex'].map(name => button(name, lib.root))];
    startTask({ id: 'repair', kind: 'repair', label: 'Repair' });
    for (const control of gated) {
      expect(control.disabled).toBe(true);
      expect(control.title).toBe('Wait for "Repair" to finish.');
    }
    expect(button('Remove Alpha', lib.root)).toMatchObject({ disabled: true, title: 'Wait for "Repair" to finish.' });
    expect(button('Import card', lib.root).getAttribute('aria-busy')).toBe('false');
    for (const name of ['Browse RisuRealm', 'Import file', 'Re-fetch the module list.']) expect(button(name, lib.root).disabled).toBe(false);
    expect(button('Inspect', character).disabled).toBe(false);
    finishTask('repair');
    for (const control of gated) expect(control.disabled).toBe(false);
    expect(button('Remove Alpha', lib.root).title).toBe('Remove Alpha');
  });

  test('a send that throws frees the lock and reports it', () => {
    build({ sendToBackend: msg => { if (msg.type === 'attach_module') throw new Error('socket closed'); } });
    lib.push({ type: 'cards_updated', cards: [card('c1', 'One')] });
    lib.push({ type: 'modules_pushed', modules: [ALPHA] });
    const open = openRow('character', 'c1', lib.root);
    picker(open).pick('m-alpha');
    button('Attach', open).click();
    expect(currentTask()).toBeNull();
    expect(lib.root.querySelector('[role=alert]')!.textContent).toContain('Attaching module failed: socket closed');
  });

  test('an action without an answer frees the lock, and progress counts as an answer', () => {
    jest.useFakeTimers();
    try {
      build();
      lib.push({ type: 'modules_pushed', modules: [ALPHA] });
      picker(region('Global modules')).pick('m-alpha');
      const operationId = currentTask()!.id;
      jest.advanceTimersByTime(50_000);
      lib.push({ type: 'operation_progress', operationId, title: '', phase: 'progress', message: '', fraction: null });
      jest.advanceTimersByTime(50_000);
      expect(currentTask()?.id).toBe(operationId);
      jest.advanceTimersByTime(11_000);
      expect(currentTask()).toBeNull();
      expect(lib.root.querySelector('[role=alert]')!.textContent).toContain('Updating global modules: the server has not answered.');
      lib.push({ type: 'operation_progress', operationId, title: '', phase: 'done', message: '', fraction: 1 });
      expect(currentTask()).toBeNull();
    } finally { jest.useRealTimers(); }
  });

  test('teardown releases a pending action', () => {
    build();
    lib.push({ type: 'modules_pushed', modules: [ALPHA] });
    picker(region('Global modules')).pick('m-alpha');
    expect(currentTask()).not.toBeNull();
    lib.panel.destroy();
    expect(currentTask()).toBeNull();
  });
});

describe('errors', () => {
  test('the newest error is shown and can be dismissed', () => {
    build();
    lib.push({ type: 'error', message: 'First problem' });
    lib.push({ type: 'error', message: 'Export failed: disk full' });
    lib.push({ type: 'modules_pushed', modules: [] });
    expect([...lib.root.querySelectorAll('[role=alert]')].map(node => node.textContent)).toEqual(['Export failed: disk full']);
    button('Dismiss', lib.root).click();
    lib.push({ type: 'modules_pushed', modules: [] });
    expect(lib.root.querySelector('[role=alert]')).toBeNull();
  });

  test('errors that another panel shows are left to it', () => {
    build();
    for (const request of ['update_settings', 'set_toggle', 'set_variable', 'set_trigger_lua', 'request_viewer_data'] as const) {
      lib.push({ type: 'error', request, message: 'Not mine' });
    }
    expect(lib.root.querySelector('[role=alert]')).toBeNull();
    lib.push({ type: 'error', request: 'export_module', message: 'export_module: disk full' });
    expect(lib.root.querySelector('[role=alert]')!.textContent).toBe('disk full');
  });

  test('the repeated backend error after a failed action does not replace it', () => {
    build();
    lib.push({ type: 'modules_pushed', modules: [ALPHA] });
    picker(region('Global modules')).pick('m-alpha');
    lib.push({ type: 'operation_progress', operationId: currentTask()!.id, title: '', phase: 'error', message: '', error: 'boom', fraction: null });
    lib.push({ type: 'error', request: 'set_global_modules', message: 'set_global_modules: boom' });
    expect(lib.root.querySelector('[role=alert]')!.textContent).toBe('Updating global modules failed: boom');
  });
});
