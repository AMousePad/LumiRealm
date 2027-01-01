import { button, el } from '../kit/elements.js';
import { fitRows, isComposing, uniqueId } from './dom.js';
import { isLuaKey, LUA_RULE } from './variable-row.js';

export interface AddVariable {
  readonly opener: HTMLButtonElement;
  readonly form: HTMLFormElement;
  isOpen(): boolean;
  /** Brings back a variable that could not be saved, unless another one is being typed. */
  restore(name: string, value: string): void;
  /** Whether the open form still contains exactly this variable. */
  holds(name: string, value: string): boolean;
  reset(): void;
}

export function createAddVariable(exists: (name: string) => boolean, onAdd: (name: string, value: string) => void, onToggle: () => void): AddVariable {
  const name = el('input', 'lr-input lr-var-mono');
  const value = el('textarea', 'lr-textarea lr-var-editor');
  const hint = el('p', 'lr-muted');
  name.type = 'text';
  name.id = uniqueId('lumirealm-variable');
  value.id = uniqueId('lumirealm-variable');
  hint.id = uniqueId('lumirealm-variable');
  for (const node of [name, value]) {
    node.spellcheck = false;
    node.autocomplete = 'off';
    node.setAttribute('aria-describedby', hint.id);
  }
  value.rows = 1;
  const nameLabel = el('label', 'lr-field-label', 'Name');
  nameLabel.htmlFor = name.id;
  const valueLabel = el('label', 'lr-field-label', 'Value');
  valueLabel.htmlFor = value.id;
  const submit = button('Add', () => {}, { variant: 'primary', small: true });
  submit.type = 'submit';
  const form = el('form', 'lr-group lr-var-add',
    el('div', 'lr-var-add-fields', nameLabel, name, valueLabel, value),
    hint,
    el('div', 'lr-actions lr-actions-end', button('Cancel', cancel, { variant: 'quiet', small: true }), submit));
  form.setAttribute('aria-label', 'Add a variable');
  form.noValidate = true;
  form.hidden = true;
  const opener = button('Add variable', () => { open(); name.focus(); }, { icon: 'plus', small: true });

  function paintHint(): void {
    const key = name.value.trim();
    hint.textContent = exists(key) ? `"${key}" already exists. Adding it replaces its value.` : isLuaKey(key) ? LUA_RULE : '';
    hint.removeAttribute('role');
    name.removeAttribute('aria-invalid');
  }

  function open(): void {
    form.hidden = false;
    opener.hidden = true;
    paintHint();
    onToggle();
  }

  function reset(): void {
    if (form.hidden) return;
    form.hidden = true;
    opener.hidden = false;
    name.value = '';
    value.value = '';
    fitRows(value);
    onToggle();
  }

  function cancel(): void {
    reset();
    opener.focus({ preventScroll: true });
  }

  function add(): void {
    const key = name.value.trim();
    if (!key) {
      hint.textContent = 'Enter a name first.';
      hint.setAttribute('role', 'alert');
      name.setAttribute('aria-invalid', 'true');
      name.focus();
      return;
    }
    const text = value.value;
    cancel();
    onAdd(key, text);
  }

  name.addEventListener('input', paintHint);
  value.addEventListener('input', () => fitRows(value));
  form.addEventListener('submit', event => { event.preventDefault(); add(); });
  form.addEventListener('keydown', event => {
    if (isComposing(event)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    } else if (event.key === 'Enter' && event.target === name) {
      event.preventDefault();
      value.focus();
    } else if (event.key === 'Enter' && event.target === value && !event.shiftKey) {
      event.preventDefault();
      add();
    }
  });

  return {
    opener, form, reset,
    isOpen: () => !form.hidden,
    holds: (key, text) => !form.hidden && name.value.trim() === key && value.value === text,
    restore(key, text) {
      if (!form.hidden) return;
      name.value = key;
      value.value = text;
      fitRows(value);
      open();
    },
  };
}
