import { el, disclosure, iconButton, switchField } from '../kit/elements.js';
import { createSearchableSelect } from '../searchable-select.js';
import { translateModuleToggleText } from '../translate-orchestrator.js';
import { bindText, fitRows, uniqueId } from './dom.js';
import type { Edits } from './edits.js';
import type { RowPlan, ToggleDef } from './toggle-plan.js';
import { TranslatedText } from './translated-text.js';
import { getTranslateEnabled } from '../translate-toggle.js';

export interface RowContext {
  readonly edits: Edits;
  /** Two rows can share a key, so an edit in one shows in the other. */
  readonly syncKey: (key: string) => void;
  readonly isPinned: (key: string) => boolean;
  readonly unpin: (key: string) => void;
}

export interface RowView {
  readonly node: HTMLElement;
  /** Where the rows of a group go. */
  readonly body?: HTMLElement;
  update(plan: RowPlan): void;
  sync(): void;
  retranslate(): void;
  destroy(): void;
}

type SelectDef = Extract<ToggleDef, { type: 'select' }>;

function source(text: string, cached: string | undefined, moduleId: string | null) {
  return { original: text, cached, request: moduleId ? () => translateModuleToggleText(moduleId, text) : null };
}

/** A row whose only dynamic part is its label. */
function labelled(node: HTMLElement, apply: (text: string) => void, fallback = '', rest: Partial<RowView> = {}): RowView {
  const label = new TranslatedText(apply);
  return {
    node,
    update: ({ def, moduleId }) => label.set(source(def.value || fallback, def.translatedValue, def.value ? moduleId : null)),
    sync() {},
    retranslate: () => label.refresh(),
    destroy: () => label.stop(),
    ...rest,
  };
}

function groupRow(): RowView {
  const title = el('strong');
  const view = disclosure([el('span', 'lr-row-copy', title)], { open: true, className: 'lr-toggle-group' });
  return labelled(view.root, text => { title.textContent = text; }, 'Group', { body: view.body });
}

function captionRow(): RowView {
  const node = el('p', 'lr-toggle-row lr-toggle-caption lr-muted');
  return labelled(node, text => { node.textContent = text; });
}

function dividerRow(): RowView {
  const label = el('span', 'lr-muted');
  const node = el('div', 'lr-toggle-row lr-toggle-divider', label);
  node.setAttribute('role', 'separator');
  return labelled(node, text => {
    label.textContent = text;
    label.hidden = !text;
    if (text) node.setAttribute('aria-label', text);
    else node.removeAttribute('aria-label');
  });
}

function checkboxRow(key: string, { edits, syncKey }: RowContext): RowView {
  const { root, input } = switchField('', null, false, checked => {
    edits.write(key, checked ? '1' : '0');
    syncKey(key);
  });
  root.classList.add('lr-toggle-row');
  const label = root.querySelector('.lr-field-label')!;
  label.id = uniqueId('lumirealm-toggle-label');
  // The wrapping label also holds the pin button, which must not become part of the name.
  input.removeAttribute('aria-label');
  input.setAttribute('aria-labelledby', label.id);
  return labelled(root, text => { label.textContent = text; }, '', {
    sync() { input.checked = edits.saved(key) === '1'; },
  });
}

function textRow(key: string, multiline: boolean, { edits, syncKey }: RowContext): RowView {
  const control = multiline ? el('textarea', 'lr-textarea') : el('input', 'lr-input');
  control.id = uniqueId('lumirealm-toggle');
  if (multiline) control.title = 'Ctrl+Enter or leaving the field saves. Escape undoes your edit.';
  const label = el('label', 'lr-field-label');
  label.htmlFor = control.id;
  const node = el('div', `lr-field lr-toggle-row${multiline ? ' lr-field-wide' : ''}`, el('div', 'lr-field-copy', label), control);
  const settle = (change: () => void) => (): void => { change(); syncKey(key); };
  bindText(control, {
    entersNewline: () => multiline,
    input: text => { edits.setDraft(key, text); syncKey(key); },
    commit: settle(() => edits.commit(key)),
    revert: settle(() => edits.revert(key)),
  });
  return labelled(node, text => { label.textContent = text; }, '', {
    sync() {
      const text = edits.shown(key);
      if (control.value !== text) control.value = text;
      control.toggleAttribute('data-unsaved', edits.hasFailed(key));
      if (control instanceof HTMLTextAreaElement) { fitRows(control); control.rows = Math.max(3, control.rows); }
    },
  });
}

function selectRow(key: string, { edits, syncKey }: RowContext): RowView {
  const id = uniqueId('lumirealm-toggle');
  const select = createSearchableSelect({
    items: [], id, placeholder: 'No options',
    onChange(value) {
      if (value === null || value === edits.saved(key)) return;
      edits.write(key, value);
      syncKey(key);
    },
  });
  const value = select.root.querySelector('.lr-select-label')!;
  value.id = `${id}-value`;
  const label = el('label', 'lr-field-label');
  label.id = `${id}-label`;
  label.htmlFor = id;
  select.root.setAttribute('aria-labelledby', `${label.id} ${value.id}`);
  const title = new TranslatedText(text => { label.textContent = text; });
  let plan: RowPlan;
  let version = 0;

  function sync(): void {
    const stored = edits.saved(key);
    const count = (plan.def as SelectDef).options.length;
    const known = stored != null && Array.from({ length: count }, (_, i) => String(i)).includes(stored);
    const next = known ? stored : count > 0 ? '0' : null;
    if (select.getValue() !== next) select.setValue(next);
  }

  function setOptions(translated: readonly (string | undefined)[]): void {
    const { options } = plan.def as SelectDef;
    select.setItems(options.map((original, index) => {
      const text = translated[index];
      return { value: String(index), label: text && text !== original ? text : original, ...(text && text !== original ? { secondary: original } : {}) };
    }));
    select.setDisabled(options.length === 0);
    sync();
  }

  function translateOptions(): void {
    const mine = ++version;
    const { options, translatedOptionsByOriginal: cached } = plan.def as SelectDef;
    const { moduleId } = plan;
    if (!getTranslateEnabled()) return setOptions([]);
    setOptions(options.map(option => cached?.[option]));
    if (!moduleId || options.every(option => cached?.[option] || !option.trim())) return;
    // Applied together, because replacing the items resets the highlighted one in an open list.
    void Promise.all(options.map(option => cached?.[option] || translateModuleToggleText(moduleId, option))).then(texts => {
      if (mine === version) setOptions(texts);
    });
  }

  return {
    node: el('div', 'lr-field lr-toggle-row', el('div', 'lr-field-copy', label), select.root),
    update(next) {
      plan = next;
      title.set(source(next.def.value ?? '', next.def.translatedValue, next.moduleId));
      translateOptions();
    },
    sync,
    retranslate() { title.refresh(); translateOptions(); },
    destroy() { version++; title.stop(); select.destroy(); },
  };
}

function withPin(key: string, view: RowView, { isPinned, unpin }: RowContext): RowView {
  const label = view.node.querySelector('.lr-field-label')!;
  const control = view.node.querySelector<HTMLElement>('input, textarea, button')!;
  const pin = iconButton('pin', 'Pinned to this chat. Click to use the shared value again.', () => unpin(key), 'lr-toggle-pin');
  // The pin can sit inside the label of a switch, which a click must not flip.
  pin.addEventListener('click', event => event.preventDefault());
  const line = el('span', 'lr-toggle-name');
  label.replaceWith(line);
  line.append(label, pin);
  return {
    ...view,
    sync() {
      const hide = !isPinned(key);
      if (hide && pin.matches(':focus-visible')) control.focus({ preventScroll: true });
      pin.hidden = hide;
      view.sync();
    },
  };
}

export function createRow({ def }: RowPlan, context: RowContext): RowView {
  switch (def.type) {
    case 'group': return groupRow();
    case 'caption': return captionRow();
    case 'divider': return dividerRow();
    case 'checkbox': return withPin(def.key, checkboxRow(def.key, context), context);
    case 'select': return withPin(def.key, selectRow(def.key, context), context);
    case 'text': return withPin(def.key, textRow(def.key, false, context), context);
    case 'textarea': return withPin(def.key, textRow(def.key, true, context), context);
  }
}
