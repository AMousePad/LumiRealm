import { badge, button, el, iconButton } from '../kit/elements.js';
import { bindText, fitRows, uniqueId } from './dom.js';
import type { Edits } from './edits.js';

export const LUA_RULE = 'Names that start with __ hold Lua state. Their values must be valid JSON, so text needs quotes: "like this".';
const LONG_VALUE = 60;

export function isLuaKey(key: string): boolean {
  return key.startsWith('__');
}

export interface VariableRow {
  readonly node: HTMLElement;
  sync(stored: string | null): void;
  /** Returns the row to normal after a delete that did not go through. */
  cancelDelete(): void;
  focusDelete(): void;
}

export function createVariableRow(key: string, edits: Edits, onDelete: () => void): VariableRow {
  const editor = el('textarea', 'lr-textarea lr-var-editor');
  editor.id = uniqueId('lumirealm-variable');
  let long = false;
  let current: string | null | undefined;

  function paint(): void {
    const text = edits.shown(key);
    if (editor.value !== text) editor.value = text;
    if (!edits.hasDraft(key)) long = text.length > LONG_VALUE;
    editor.placeholder = (edits.saved(key) ?? null) === null ? 'null (never set)' : 'Empty';
    editor.title = long || text.includes('\n') ? 'Ctrl+Enter or leaving the field saves. Escape undoes your edit.' : 'Enter or leaving the field saves. Escape undoes your edit.';
    editor.toggleAttribute('data-unsaved', edits.hasFailed(key));
    fitRows(editor);
  }

  bindText(editor, {
    entersNewline: () => long || editor.value.includes('\n'),
    input(text) { edits.setDraft(key, text); paint(); },
    commit() { edits.commit(key); paint(); },
    revert() { edits.revert(key); paint(); },
  });

  const name = el('label', 'lr-var-name', key);
  name.htmlFor = editor.id;
  name.title = key;
  const remove = iconButton('trash', `Delete ${key}`, askDelete, 'lr-icon-button-danger lr-var-delete');
  const confirm = el('div', 'lr-var-confirm');
  confirm.hidden = true;
  const node = el('div', 'lr-var',
    el('div', 'lr-var-head', name, isLuaKey(key) ? badge('Lua', 'accent', LUA_RULE) : null),
    editor, remove, confirm);
  node.dataset['key'] = key;

  function closeConfirm(): void {
    confirm.hidden = true;
    confirm.replaceChildren();
    remove.focus({ preventScroll: true });
  }

  function askDelete(): void {
    if (!confirm.hidden) return closeConfirm();
    const accept = button('Delete', () => {
      closeConfirm();
      node.setAttribute('aria-busy', 'true');
      remove.disabled = true;
      onDelete();
    }, { variant: 'danger', small: true });
    confirm.replaceChildren(
      el('p', '', `Delete "${key}"? If the character has a default for it, getChatVar returns that. Otherwise it returns the text "null".`),
      el('div', 'lr-actions', accept, button('Keep', closeConfirm, { variant: 'quiet', small: true })));
    confirm.setAttribute('role', 'group');
    confirm.setAttribute('aria-label', `Delete ${key}`);
    confirm.hidden = false;
    accept.focus({ preventScroll: true });
  }

  confirm.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeConfirm();
  });

  function cancelDelete(): void {
    node.removeAttribute('aria-busy');
    remove.disabled = false;
  }

  return {
    node,
    sync(stored) {
      if (current !== undefined && stored !== current) cancelDelete();
      current = stored;
      paint();
    },
    cancelDelete,
    focusDelete: () => remove.focus({ preventScroll: true }),
  };
}
