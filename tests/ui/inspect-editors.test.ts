import { afterEach, beforeEach, describe, expect, jest, test } from 'bun:test';
import type { ViewerTriggerEntry } from '../../src/types/messages.js';
import { matchTrigger } from '../../src/ui/inspect/trigger-match.js';
import { C1, C2, card, confirms, dialogs, isShown, M1, mod, mount, type Harness } from './inspect-harness.js';

let h: Harness;
beforeEach(() => {
  h = mount();
  h.cards(card('c1'), card('c2'));
  h.modules([mod('m1')]);
});
afterEach(() => { jest.useRealTimers(); h.close(); });

const ctrlEnter = (): void => h.key(h.editor(), 'Enter', { ctrlKey: true });
const defaults = (text: string, edited = false) => ({ defaultVariablesText: text, defaultVariablesUserEdited: edited });
const stateText = (): string => h.editor().parentElement!.querySelector('[role=status],[role=alert]')!.textContent!;

describe('default variables', () => {
  beforeEach(() => { h.data(C1, defaults('a=1')); h.section('Defaults'); });

  test('saves the exact text, keeps it until the push confirms it', () => {
    expect(h.editor().value).toBe('a=1');
    expect(stateText()).toBe('Card defaults');
    h.type(h.editor(), 'a=2');
    expect(stateText()).toBe('Unsaved changes');
    h.control('Save').click();
    expect(h.sent.at(-1)).toEqual({ type: 'set_default_variables_text', characterId: 'c1', text: 'a=2' });
    expect(stateText()).toBe('Saving');
    h.data(C1, defaults('a=1'));
    expect(h.editor().value).toBe('a=2');
    expect(stateText()).toBe('Saving');
    h.data(C1, defaults('a=2', true));
    expect(stateText()).toBe('Saved (your edit)');
    expect(h.control('Save').disabled).toBe(true);
  });

  test('S-1, S-2: saving twice or without edits sends nothing extra', () => {
    ctrlEnter();
    expect(h.ofType('set_default_variables_text')).toEqual([]);
    h.type(h.editor(), 'a=2');
    ctrlEnter();
    ctrlEnter();
    h.control('Save').click();
    expect(h.ofType('set_default_variables_text').map(msg => msg.text)).toEqual(['a=2']);
  });

  test('S-4: a failed save shows the reason, keeps the text and can be repeated', () => {
    h.type(h.editor(), 'a=2');
    ctrlEnter();
    h.push({ type: 'error', request: 'set_default_variables_text', message: 'set_default_variables_text: not a lumirealm character' });
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('not a lumirealm character');
    expect(h.editor().value).toBe('a=2');
    ctrlEnter();
    expect(h.ofType('set_default_variables_text').length).toBe(2);
  });

  test('a save that is never answered reports it and keeps the text', () => {
    jest.useFakeTimers();
    h.type(h.editor(), 'a=2');
    ctrlEnter();
    jest.advanceTimersByTime(31_000);
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('No reply');
    expect(h.editor().value).toBe('a=2');
    expect(h.control('Save').disabled).toBe(false);
  });

  test('typing on while a save is pending stays unsaved afterwards', () => {
    h.type(h.editor(), 'a=2');
    ctrlEnter();
    h.type(h.editor(), 'a=23');
    h.data(C1, defaults('a=2', true));
    expect(h.editor().value).toBe('a=23');
    expect(stateText()).toBe('Unsaved changes');
  });

  test('revert and Escape restore the pushed text and send nothing', () => {
    h.type(h.editor(), 'x');
    h.control('Revert').click();
    expect(h.editor().value).toBe('a=1');
    h.type(h.editor(), 'x');
    h.key(h.editor(), 'Escape');
    expect(h.editor().value).toBe('a=1');
    expect(h.ofType('set_default_variables_text')).toEqual([]);
  });

  test('reset is offered for user edits only and sends null after confirming', () => {
    expect(h.maybe('Reset to card')).toBeNull();
    h.data(C1, defaults('a=2', true));
    dialogs.answer = false;
    h.control('Reset to card').click();
    expect(h.ofType('set_default_variables_text')).toEqual([]);
    dialogs.answer = true;
    h.control('Reset to card').click();
    expect(confirms.length).toBe(2);
    expect(h.sent.at(-1)).toEqual({ type: 'set_default_variables_text', characterId: 'c1', text: null });
    h.data(C1, defaults('a=1'));
    expect(h.editor().value).toBe('a=1');
    expect(stateText()).toBe('Card defaults');
  });

  test('S-9: a push keeps the focus, caret and editor element', () => {
    const editor = h.editor();
    editor.focus();
    h.type(editor, 'a=2 and more');
    editor.setSelectionRange(3, 3);
    h.data(C1, defaults('b=9'));
    expect(h.editor()).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect(editor.selectionStart).toBe(3);
    expect(editor.value).toBe('a=2 and more');
  });
});

describe('replies that do not match the latest text', () => {
  beforeEach(() => { h.data(C1, defaults('a=1', true)); h.section('Defaults'); });
  const sentTexts = (): unknown[] => h.ofType('set_default_variables_text').map(msg => msg.text);

  test('typing back to the old text during a save keeps it as an edit that can be saved', () => {
    h.type(h.editor(), 'a=2');
    ctrlEnter();
    h.type(h.editor(), 'a=1');
    expect(h.control('Save').disabled).toBe(false);
    h.data(C1, defaults('a=2', true));
    expect(h.editor().value).toBe('a=1');
    expect(stateText()).toBe('Unsaved changes');
    ctrlEnter();
    h.data(C1, defaults('a=1', true));
    expect(stateText()).toBe('Saved (your edit)');
    expect(sentTexts()).toEqual(['a=2', 'a=1']);
  });

  test('saving the old text during a save waits for the first reply', () => {
    h.type(h.editor(), 'a=2');
    ctrlEnter();
    h.type(h.editor(), 'a=1');
    ctrlEnter();
    h.data(C1, defaults('a=1', true));
    expect(stateText()).toBe('Saving');
    h.data(C1, defaults('a=2', true));
    expect(h.editor().value).toBe('a=1');
    expect(stateText()).toBe('Saving');
    h.data(C1, defaults('a=1', true));
    expect(stateText()).toBe('Saved (your edit)');
  });

  test('typing back after a timeout also survives the late reply', () => {
    jest.useFakeTimers();
    h.type(h.editor(), 'a=2');
    ctrlEnter();
    jest.advanceTimersByTime(31_000);
    h.type(h.editor(), 'a=1');
    h.data(C1, defaults('a=2', true));
    expect(h.editor().value).toBe('a=1');
    expect(h.control('Save').disabled).toBe(false);
  });

  test('a reset is not confirmed by a push that still has the edit', () => {
    h.control('Reset to card').click();
    h.data(C1, defaults('a=1', true));
    expect(stateText()).toBe('Saving');
    h.data(C1, defaults('a=1', false));
    expect(stateText()).toBe('Card defaults');
  });

  test('HTML: a reset or an empty save waits for text that differs from the old one', () => {
    h.data(C1, { backgroundHtml: 'mine' });
    h.section('HTML');
    h.control('Reset to card').click();
    h.data(C1, { backgroundHtml: 'mine' });
    expect(stateText()).toBe('Saving');
    h.data(C1, { backgroundHtml: 'card' });
    expect([h.editor().value, stateText()]).toEqual(['card', 'Saved']);
    h.type(h.editor(), '');
    ctrlEnter();
    h.data(C1, { backgroundHtml: 'card' });
    expect([h.editor().value, stateText()]).toEqual(['', 'Saving']);
    h.data(C1, { backgroundHtml: null });
    expect(stateText()).toBe('Empty');
  });

  test('HTML: a reset that changes nothing ends with a neutral message', () => {
    jest.useFakeTimers();
    h.data(C1, { backgroundHtml: 'card' });
    h.section('HTML');
    h.control('Reset to card').click();
    h.data(C1, { backgroundHtml: 'card' });
    jest.advanceTimersByTime(31_000);
    expect([h.editor().value, stateText()]).toEqual(['card', 'The card already uses this text']);
    expect(h.root.querySelector('[role=alert]')).toBeNull();
  });
});

describe('reconnect', () => {
  test('asks for the lists and the source again, and keeps an unconfirmed save', () => {
    h.data(C1, defaults('a=1'));
    h.section('Defaults');
    h.type(h.editor(), 'a=2');
    ctrlEnter();
    h.sent.length = 0;
    h.panel.onReconnect!();
    expect(h.sent).toEqual([{ type: 'get_cards' }, { type: 'request_modules' }, { type: 'request_viewer_data', source: C1 }]);
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('connection dropped');
    h.data(C1, defaults('a=1'));
    expect(h.editor().value).toBe('a=2');
    expect(h.control('Save').disabled).toBe(false);
    h.data(C1, defaults('a=2', true));
    expect(stateText()).toBe('Saved (your edit)');
  });

  test('repeats a load whose request was dropped', () => {
    h.sent.length = 0;
    h.panel.onReconnect!();
    expect(h.sent.at(-1)).toEqual({ type: 'request_viewer_data', source: C1 });
  });
});

describe('S-3: drafts per source', () => {
  beforeEach(() => {
    h.data(C1, defaults('a=1'));
    h.section('Defaults');
    h.type(h.editor(), 'a=2');
    h.push({ type: 'set_active_chat', chatId: 'chat', characterId: 'c2' });
  });

  test('a chat switch keeps the draft, marks it and leads back to it', () => {
    h.data(C2, defaults('z=1'));
    h.section('Defaults');
    expect(h.editor().value).toBe('z=1');
    expect(h.text()).toContain('Unsaved changes in c1.');
    const option = h.options().findIndex(item => item.value === 'character::c1');
    expect(document.querySelectorAll('[role=option]')[option]!.textContent).toContain('Unsaved changes');
    h.control('Go back to it').click();
    h.data(C1, defaults('a=1'));
    expect(h.editor().value).toBe('a=2');
    expect(stateText()).toBe('Unsaved changes');
    expect(h.maybe('Go back to it')).toBeNull();
  });

  test('a save that fails after switching away is reported where the user is now', () => {
    h.control('Go back to it').click();
    h.data(C1, defaults('a=1'));
    ctrlEnter();
    h.pick('character::c2');
    h.push({ type: 'error', request: 'set_default_variables_text', message: 'set_default_variables_text: disk full' });
    h.data(C2);
    expect(h.text()).toContain('Could not save changes in c1: disk full.');
  });

  test('a push for a source that is not on screen still confirms its save', () => {
    h.control('Go back to it').click();
    h.data(C1, defaults('a=1'));
    ctrlEnter();
    h.pick('character::c2');
    h.data(C1, defaults('a=2', true));
    h.data(C2);
    expect(h.maybe('Go back to it')).toBeNull();
  });

  test('a short or empty card list keeps the draft, and only the user discards it', () => {
    h.cards();
    expect(h.text()).toContain('Unsaved changes in Name. That source is not in the library right now.');
    h.cards(card('c1'), card('c2'));
    h.control('Go back to it').click();
    h.data(C1, defaults('a=1'));
    expect(h.editor().value).toBe('a=2');
    h.cards(card('c2'));
    dialogs.answer = false;
    h.control('Discard').click();
    expect(h.maybe('Discard')).not.toBeNull();
    dialogs.answer = true;
    h.control('Discard').click();
    expect(h.maybe('Discard')).toBeNull();
    h.cards(card('c1'), card('c2'));
    expect(h.maybe('Go back to it')).toBeNull();
  });

  test('a pending save survives its source missing from the list', () => {
    h.control('Go back to it').click();
    h.data(C1, defaults('a=1'));
    ctrlEnter();
    h.cards(card('c2'));
    h.push({ type: 'error', request: 'set_default_variables_text', message: 'set_default_variables_text: disk full' });
    h.data(C2);
    expect(h.text()).toContain('disk full');
  });
});

describe('background HTML', () => {
  test('character: save, empty save, and reset after confirming', () => {
    h.data(C1, { backgroundHtml: '<b>x</b>' });
    h.section('HTML');
    expect(h.editor().value).toBe('<b>x</b>');
    expect(h.root.querySelector('[role=tabpanel] b')).toBeNull();
    h.type(h.editor(), '<i>y</i>');
    h.control('Save').click();
    expect(h.sent.at(-1)).toEqual({ type: 'set_background_html', characterId: 'c1', html: '<i>y</i>' });
    h.data(C1, { backgroundHtml: '<i>y</i>' });
    h.type(h.editor(), '');
    h.control('Save').click();
    expect(h.sent.at(-1)).toEqual({ type: 'set_background_html', characterId: 'c1', html: '' });
    h.data(C1, { backgroundHtml: null });
    expect(h.editor().value).toBe('');
    expect(stateText()).toBe('Empty');
    h.control('Reset to card').click();
    expect(h.sent.at(-1)).toEqual({ type: 'set_background_html', characterId: 'c1', html: null });
  });

  test('module: uses its own message and has no reset', () => {
    h.pick('module::m1');
    h.data(M1);
    h.section('HTML');
    expect(stateText()).toBe('Empty');
    expect(h.maybe('Reset to card')).toBeNull();
    ctrlEnter();
    expect(h.ofType('set_module_background_embedding')).toEqual([]);
    h.type(h.editor(), '<p>');
    ctrlEnter();
    expect(h.sent.at(-1)).toEqual({ type: 'set_module_background_embedding', moduleId: 'm1', html: '<p>' });
  });

  test('a reset the backend refuses says why', () => {
    h.data(C1, { backgroundHtml: 'mine' });
    h.section('HTML');
    h.control('Reset to card').click();
    h.push({ type: 'error', request: 'set_background_html', message: 'Import it again to get it back.' });
    expect(h.root.querySelector('[role=alert]')!.textContent).toContain('Import it again');
    expect(h.editor().value).toBe('mine');
  });

  test('stored text with Windows line endings is not seen as an edit', () => {
    h.data(C1, { backgroundHtml: 'a\r\nb' });
    h.section('HTML');
    h.type(h.editor(), 'a\nbc');
    h.type(h.editor(), 'a\nb');
    expect(stateText()).toBe('Saved');
  });
});

describe('triggers', () => {
  const trigger = (name: string, lua: string | null, more: Partial<ViewerTriggerEntry> = {}): ViewerTriggerEntry =>
    ({ id: name, name, bindingType: 'start', lua, effectCount: 1, effects: [], ...more });
  const row = (name: string): HTMLDetailsElement => [...h.root.querySelectorAll('details')].filter(isShown).find(node => node.querySelector('summary strong')!.textContent === name)!;
  const A = trigger('A', 'a()');
  const B = trigger('B', null, { effects: [{ type: 'v2If', indent: 0, summary: 'if x' }, { type: 'v2Set', indent: 2, summary: 'set y' }], effectCount: 2 });
  beforeEach(() => { h.data(C1, { triggers: [A, B] }); h.section('Triggers'); });

  test('lists triggers, opens effect-only ones, and indents effects', () => {
    expect(row('A').textContent).toContain('start · 1 effect');
    expect(row('A').textContent).toContain('Lua (3 chars)');
    expect(row('A').open).toBe(false);
    expect(row('B').open).toBe(true);
    expect(row('B').textContent).toContain('Lua (none)');
    expect(row('B').textContent).toContain('if x\n    set y');
    h.control('Add Lua', row('B'));
  });

  test('saves with the right source and index, and closes once confirmed', () => {
    h.control('Edit Lua', row('A')).click();
    expect(h.editor().value).toBe('a()');
    expect(document.activeElement).toBe(h.editor());
    h.type(h.editor(), 'a2()');
    ctrlEnter();
    ctrlEnter();
    expect(h.ofType('set_trigger_lua')).toEqual([{ type: 'set_trigger_lua', source: C1, triggerIndex: 0, lua: 'a2()' }]);
    h.data(C1, { triggers: [A, B] });
    expect(h.editor().value).toBe('a2()');
    h.data(C1, { triggers: [{ ...A, lua: 'a2()' }, B] });
    expect(h.editor()).toBeUndefined();
    expect(row('A').textContent).toContain('a2()');
    expect(row('A').open).toBe(true);
  });

  test('module triggers save under the module', () => {
    h.pick('module::m1');
    h.data(M1, { triggers: [A, B] });
    h.section('Triggers');
    h.control('Add Lua', row('B')).click();
    h.type(h.editor(), 'b()');
    h.control('Save').click();
    expect(h.sent.at(-1)).toEqual({ type: 'set_trigger_lua', source: M1, triggerIndex: 1, lua: 'b()' });
  });

  test('cancel closes without sending', () => {
    h.control('Edit Lua', row('A')).click();
    h.type(h.editor(), 'zzz');
    h.control('Cancel').click();
    expect(h.editor()).toBeUndefined();
    expect(h.ofType('set_trigger_lua')).toEqual([]);
    h.control('Edit Lua', row('A')).click();
    expect(h.editor().value).toBe('a()');
  });

  test('opening another trigger keeps the first draft', () => {
    h.control('Edit Lua', row('A')).click();
    h.type(h.editor(), 'draft');
    h.control('Add Lua', row('B')).click();
    expect(h.editor().value).toBe('');
    expect(row('A').textContent).toContain('Unsaved');
    h.control('Continue editing', row('A')).click();
    expect(h.editor().value).toBe('draft');
  });

  test('S-25: a draft follows its trigger when the order changes', () => {
    h.control('Edit Lua', row('A')).click();
    const editor = h.editor();
    h.type(editor, 'draft');
    h.data(C1, { triggers: [trigger('New', 'n()'), B, A] });
    expect(row('A').contains(h.editor())).toBe(true);
    expect(document.activeElement).toBe(editor);
    h.control('Save').click();
    expect(h.sent.at(-1)).toMatchObject({ triggerIndex: 2, lua: 'draft' });
  });

  test('S-25: a draft whose trigger is gone cannot be saved over another one', () => {
    h.control('Edit Lua', row('A')).click();
    h.type(h.editor(), 'draft');
    h.data(C1, { triggers: [B] });
    expect(h.editor()).toBeUndefined();
    expect(h.text()).toContain('"A" is no longer here');
    expect(h.text()).toContain('draft');
    h.control('Discard').click();
    expect(h.text()).not.toContain('no longer here');
  });

  test('unrelated pushes leave open rows open', () => {
    h.expand(row('A'));
    h.expand(row('B'), false);
    h.data(C1, { triggers: [A, { ...B, effectCount: 3 }] });
    expect([row('A').open, row('B').open]).toEqual([true, false]);
  });

  describe('triggers that look the same', () => {
    const twins = (...lua: (string | null)[]) => ({ triggers: lua.map((text, i) => trigger(`trigger #${i + 1}`, text)) });
    const open = (name: string): void => h.control(/^(Edit|Add) Lua$/, row(name)).click();
    const savedAt = (): unknown[] => h.ofType('set_trigger_lua').map(msg => [msg.triggerIndex, msg.lua]);
    beforeEach(() => { h.data(C1, twins(null, null)); open('trigger #1'); });

    test('the reply to an earlier save does not move the draft', () => {
      h.type(h.editor(), 'x');
      ctrlEnter();
      h.type(h.editor(), 'xy');
      ctrlEnter();
      h.data(C1, twins('x', null));
      expect(row('trigger #1').contains(h.editor())).toBe(true);
      h.type(h.editor(), 'xyz');
      ctrlEnter();
      expect(savedAt()).toEqual([[0, 'x'], [0, 'xy'], [0, 'xyz']]);
    });

    test('a reply after the timeout does not move the draft', () => {
      jest.useFakeTimers();
      h.type(h.editor(), 'x');
      ctrlEnter();
      jest.advanceTimersByTime(31_000);
      h.type(h.editor(), 'xy');
      h.data(C1, twins('x', null));
      ctrlEnter();
      expect(savedAt()).toEqual([[0, 'x'], [0, 'xy']]);
    });

    test('an unrelated error before the reply does not move the draft', () => {
      h.type(h.editor(), 'x');
      ctrlEnter();
      h.push({ type: 'error', request: 'import_card_from_upload', message: 'Import failed' });
      h.type(h.editor(), 'xy');
      h.data(C1, twins('x', null));
      ctrlEnter();
      expect(savedAt()).toEqual([[0, 'x'], [0, 'xy']]);
    });

    test('an ambiguous list keeps the text and blocks saving until a trigger is picked', () => {
      h.type(h.editor(), 'mine');
      h.data(C1, twins(null));
      expect(h.editor()).toBeUndefined();
      expect(h.text()).toContain('can no longer be told apart');
      expect(h.text()).toContain('mine');
      expect(savedAt()).toEqual([]);
      const picker = [...h.root.querySelectorAll<HTMLButtonElement>('[aria-haspopup=listbox]')].at(-1)!;
      picker.click();
      document.getElementById(picker.getAttribute('aria-controls')!)!.querySelector<HTMLElement>('[data-value="0"]')!.click();
      expect(h.text()).not.toContain('can no longer be told apart');
      expect(h.editor().value).toBe('mine');
      ctrlEnter();
      expect(savedAt()).toEqual([[0, 'mine']]);
    });

    test('a swap of two triggers is not followed blindly', () => {
      const [a, b] = twins('a', 'b').triggers;
      expect(matchTrigger([a!, b!], twins('b', 'a').triggers, 0, ['a'])).toBe('unclear');
      expect(matchTrigger([a!, b!], twins('edited', 'b').triggers, 0, ['a'])).toBe(0);
      expect(matchTrigger([a!, b!], twins('new', 'a', 'b').triggers, 0, ['a'])).toBe(1);
      expect(matchTrigger([a!, b!], twins('b').triggers, 0, ['a'])).toBe('unclear');
      expect(matchTrigger([A, B], [B], 0, ['a()'])).toBe('gone');
    });
  });
});
