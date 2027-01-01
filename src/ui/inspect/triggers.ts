import type { FrontendToBackend, ViewerData, ViewerTriggerEntry } from '../../types/messages.js';
import { badge, button, disclosure, el, emptyState, notice, rowCopy, setButtonLabel, type DisclosureHandle } from '../kit/elements.js';
import { createCodeEditor, type CodeEditorHandle } from './code-editor.js';
import { codeBlock, syncChildren } from './dom.js';
import { isDirty, type Draft, type DraftStore } from './drafts.js';
import { createSearchableSelect, type SearchableSelectHandle } from '../searchable-select.js';
import { plural, sourceRef, type Section } from './source.js';

const INDENT_MAX = 12;

interface Row extends DisclosureHandle {
  readonly signature: string;
  readonly edit: HTMLButtonElement;
  readonly unsaved: HTMLElement;
  readonly lua: HTMLElement;
  editor: CodeEditorHandle | null;
}

export interface TriggersDeps {
  readonly drafts: DraftStore;
  readonly send: (msg: FrontendToBackend) => void;
  readonly changed: () => void;
}

function effectLines(trigger: ViewerTriggerEntry): string {
  return trigger.effects.map(effect => '  '.repeat(Math.min(effect.indent, INDENT_MAX)) + effect.summary).join('\n');
}

function luaHeading(trigger: ViewerTriggerEntry): string {
  return trigger.lua ? `Lua (${trigger.lua.length} chars)` : trigger.effects.length ? 'Lua (none)' : 'Lua (empty)';
}

export function createTriggersSection(deps: TriggersDeps): Section {
  let data: ViewerData | null = null;
  let rows: Row[] = [];
  let pickers: SearchableSelectHandle[] = [];
  const editors = new WeakMap<Draft, CodeEditorHandle>();
  const list = el('div', 'lr-list');
  const empty = emptyState('bolt', 'No triggers', 'This source does not define any triggers.');
  const orphans = el('div', 'lr-stack');
  const root = el('div', 'lr-stack', orphans, list, empty);

  function createEditor(draft: Draft): CodeEditorHandle {
    return createCodeEditor({
      label: `Lua for ${draft.trigger!.label}`, maxRows: 24, saveTitle: 'Save (Ctrl+Enter)',
      revertLabel: 'Cancel', revertTitle: 'Close the editor and discard edits (Esc)', revertAlways: true,
      onInput(text) {
        draft.text = text;
        draft.error = null;
        deps.changed();
      },
      onSave() {
        deps.drafts.saving(draft, 'exact');
        deps.send({ type: 'set_trigger_lua', source: sourceRef(draft.source), triggerIndex: draft.trigger!.index!, lua: draft.text });
        deps.changed();
      },
      onRevert() {
        deps.drafts.discard(draft);
        deps.changed();
      },
    });
  }

  function editorFor(draft: Draft): CodeEditorHandle {
    let editor = editors.get(draft);
    if (!editor) editors.set(draft, editor = createEditor(draft));
    return editor;
  }

  function createRow(trigger: ViewerTriggerEntry, index: number, signature: string, open: boolean): Row {
    const unsaved = badge('Unsaved', 'warn');
    const row = disclosure([rowCopy(trigger.name, `${trigger.bindingType} · ${plural(trigger.effectCount, 'effect')}`), unsaved], { open });
    row.root.dataset['trigger'] = String(index);
    const edit = button('', () => {
      const draft = deps.drafts.openTrigger(data!.source, data!.triggers, index);
      deps.changed();
      editorFor(draft).input.focus();
    }, { small: true, icon: 'edit' });
    const lua = el('div', 'lr-inspect-lua', trigger.lua ? codeBlock(luaHeading(trigger), trigger.lua) : el('span', 'lr-muted', luaHeading(trigger)));
    row.body.append(lua, ...(trigger.effects.length ? [codeBlock(plural(trigger.effects.length, 'V2 effect'), effectLines(trigger))] : []),
      el('div', 'lr-actions', edit));
    return { ...row, signature, edit, unsaved, lua, editor: null };
  }

  function paintRow(row: Row, trigger: ViewerTriggerEntry, draft: Draft | null): void {
    const editor = draft?.trigger!.open ? editorFor(draft) : null;
    row.unsaved.hidden = !draft || !(isDirty(draft) || draft.error);
    setButtonLabel(row.edit, draft && !editor ? 'Continue editing' : trigger.lua ? 'Edit Lua' : 'Add Lua');
    row.edit.hidden = editor !== null;
    row.lua.hidden = editor !== null;
    if (row.editor && row.editor !== editor && row.body.contains(row.editor.root)) row.editor.root.remove();
    row.editor = editor;
    if (!editor) return;
    if (!row.body.contains(editor.root)) {
      row.lua.after(editor.root);
      row.root.open = true;
    }
    editor.update(trigger.lua ?? '', draft, '');
  }

  function orphanNotice(draft: Draft): HTMLElement {
    const { label, lost } = draft.trigger!;
    const taken = new Set(deps.drafts.triggers(draft.source).map(other => other.trigger!.index));
    const picker = createSearchableSelect({
      items: data!.triggers.map((trigger, index) => ({
        value: String(index), label: `${index + 1}. ${trigger.name}`, secondary: trigger.bindingType, disabled: taken.has(index),
      })),
      placeholder: 'Pick its trigger', searchPlaceholder: 'Search triggers…',
      onChange(value) {
        deps.drafts.assignTrigger(draft, data!.triggers, Number(value));
        deps.changed();
        editorFor(draft).input.focus();
      },
    });
    picker.root.setAttribute('aria-label', `Pick the trigger for the unsaved Lua of ${label}`);
    picker.setDisabled(data!.triggers.length === 0);
    pickers.push(picker);
    return notice(codeBlock('Your unsaved Lua', draft.text), {
      tone: 'warn',
      title: lost === 'gone' ? `The trigger list changed and "${label}" is no longer here. Pick another trigger to save this Lua there, or discard it.`
        : `The trigger list changed and "${label}" can no longer be told apart. Pick the trigger this Lua belongs to before saving.`,
      actions: [picker.root, button('Discard', () => { deps.drafts.discard(draft); deps.changed(); }, { small: true, variant: 'danger' })],
    });
  }

  function showOrphans(lost: readonly Draft[], signature: string): void {
    if (orphans.dataset['signature'] === signature) return;
    orphans.dataset['signature'] = signature;
    for (const picker of pickers) picker.destroy();
    pickers = [];
    orphans.replaceChildren(...lost.map(orphanNotice));
    orphans.hidden = lost.length === 0;
  }

  return {
    root,
    update(next) {
      data = next;
      const drafts = deps.drafts.triggers(next.source);
      const active = document.activeElement as HTMLElement | null;
      const activeRow = rows.findIndex(row => row.root.contains(active));
      rows = next.triggers.map((trigger, index) => {
        const old = rows[index];
        const signature = JSON.stringify(trigger);
        return old?.signature === signature ? old
          : createRow(trigger, index, signature, old ? old.root.open : !trigger.lua && trigger.effects.length > 0);
      });
      syncChildren(list, rows.map(row => row.root));
      rows.forEach((row, index) => paintRow(row, next.triggers[index]!, drafts.find(draft => draft.trigger!.index === index) ?? null));
      if (activeRow >= 0 && document.activeElement !== active) {
        if (active!.isConnected) active!.focus({ preventScroll: true });
        else rows[activeRow]?.edit.focus({ preventScroll: true });
      }
      list.hidden = rows.length === 0;
      empty.hidden = rows.length > 0;
      const lost = drafts.filter(draft => draft.trigger!.index === null);
      showOrphans(lost, lost.length === 0 ? '' : JSON.stringify([
        lost.map(draft => [draft.trigger!.label, draft.text]), drafts.map(draft => draft.trigger!.index), next.triggers.map(trigger => [trigger.name, trigger.bindingType]),
      ]));
    },
    reset() {
      rows = [];
      list.replaceChildren();
      showOrphans([], '');
    },
    destroy() { showOrphans([], ''); },
  };
}
