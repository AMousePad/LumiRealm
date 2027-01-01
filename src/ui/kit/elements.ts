import { icon, type IconName } from './icons.js';

export type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className = '', ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children) if (child) node.append(child);
  return node;
}

export type Tone = 'neutral' | 'accent' | 'good' | 'warn' | 'bad';

export interface ButtonOptions {
  readonly variant?: 'default' | 'primary' | 'danger' | 'quiet';
  readonly icon?: IconName;
  readonly title?: string;
  readonly small?: boolean;
}

export function button(label: string, onClick: () => void, options: ButtonOptions = {}): HTMLButtonElement {
  const node = el('button', 'lr-button', options.icon ? icon(options.icon) : null, el('span', 'lr-button-label', label));
  node.type = 'button';
  if (options.variant && options.variant !== 'default') node.classList.add(`lr-button-${options.variant}`);
  if (options.small) node.classList.add('lr-button-small');
  if (options.title) node.title = options.title;
  node.addEventListener('click', onClick);
  return node;
}

export function iconButton(name: IconName, label: string, onClick: () => void, className = ''): HTMLButtonElement {
  const node = el('button', `lr-icon-button ${className}`.trim(), icon(name));
  node.type = 'button';
  node.title = label;
  node.setAttribute('aria-label', label);
  node.addEventListener('click', onClick);
  return node;
}

export function setButtonLabel(node: HTMLButtonElement, label: string): void {
  const target = node.querySelector('.lr-button-label');
  if (target) target.textContent = label;
  else node.textContent = label;
}

export function badge(text: string, tone: Tone = 'neutral', title?: string): HTMLSpanElement {
  const node = el('span', 'lr-badge', text);
  node.dataset['tone'] = tone;
  if (title) node.title = title;
  return node;
}

export interface NoticeOptions {
  readonly tone?: Tone;
  readonly title?: string;
  readonly actions?: readonly HTMLElement[];
  readonly onDismiss?: () => void;
}

export function notice(body: string | Node, options: NoticeOptions = {}): HTMLDivElement {
  const tone = options.tone ?? 'neutral';
  const copy = el('div', 'lr-notice-copy', options.title ? el('strong', '', options.title) : null, el('div', '', body));
  const node = el('div', 'lr-notice', icon(tone === 'good' ? 'check' : tone === 'warn' || tone === 'bad' ? 'warning' : 'info'), copy);
  node.dataset['tone'] = tone;
  node.setAttribute('role', tone === 'bad' ? 'alert' : 'status');
  if (options.actions?.length) copy.append(el('div', 'lr-actions', ...options.actions));
  if (options.onDismiss) node.append(iconButton('close', 'Dismiss', options.onDismiss));
  return node;
}

export function emptyState(name: IconName, title: string, text?: string, ...actions: HTMLElement[]): HTMLDivElement {
  return el('div', 'lr-empty', icon(name), el('h3', '', title), text ? el('p', 'lr-muted', text) : null,
    actions.length ? el('div', 'lr-actions', ...actions) : null);
}

export function skeleton(rows = 3, label = 'Loading'): HTMLDivElement {
  const node = el('div', 'lr-skeleton');
  node.setAttribute('role', 'status');
  node.setAttribute('aria-label', label);
  for (let i = 0; i < rows; i++) node.append(el('div'));
  return node;
}

/** Titled block of related controls. */
export function group(title: string, hint: string | null, ...children: Child[]): HTMLElement {
  const node = el('section', 'lr-group', el('header', 'lr-group-head', el('h3', '', title), hint ? el('p', 'lr-muted', hint) : null), ...children);
  node.setAttribute('aria-label', title);
  return node;
}

let fieldId = 0;

/** Label and hint beside a control, stacked when the drawer is narrow. */
export function field(label: string, hint: string | null, control: HTMLElement, className = ''): HTMLDivElement {
  const title = el('span', 'lr-field-label', label);
  const target = control.matches('input,select,textarea,button') ? control : control.querySelector('input,select,textarea,button');
  if (target?.matches('.lr-select')) {
    // A plain label would hide the picked value, which is the button's own text.
    title.id = `lr-field-${++fieldId}`;
    target.id ||= `${title.id}-value`;
    target.setAttribute('aria-labelledby', `${title.id} ${target.id}`);
  } else if (target && !target.hasAttribute('aria-label')) target.setAttribute('aria-label', label);
  return el('div', `lr-field ${className}`.trim(), el('div', 'lr-field-copy', title, hint ? el('small', 'lr-muted', hint) : null), control);
}

export interface SwitchHandle {
  readonly root: HTMLLabelElement;
  readonly input: HTMLInputElement;
}

export function switchField(label: string, hint: string | null, checked: boolean, onChange: (checked: boolean) => void): SwitchHandle {
  const input = el('input', 'lr-switch');
  input.type = 'checkbox';
  input.checked = checked;
  input.setAttribute('role', 'switch');
  input.setAttribute('aria-label', label);
  input.addEventListener('change', () => onChange(input.checked));
  const root = el('label', 'lr-field lr-field-switch',
    el('span', 'lr-field-copy', el('span', 'lr-field-label', label), hint ? el('small', 'lr-muted', hint) : null), input);
  return { root, input };
}

export interface DisclosureHandle {
  readonly root: HTMLDetailsElement;
  readonly summary: HTMLElement;
  readonly body: HTMLDivElement;
}

export function disclosure(summary: readonly Child[], options: { open?: boolean; onToggle?: (open: boolean) => void; className?: string } = {}): DisclosureHandle {
  const head = el('summary', 'lr-row', icon('chevron', 'lr-chevron'), ...summary);
  const body = el('div', 'lr-row-body');
  const root = el('details', `lr-disclosure ${options.className ?? ''}`.trim(), head, body);
  root.open = options.open ?? false;
  // The toggle event is asynchronous and also fires for the initial open, so compare against the last known state.
  let known = root.open;
  root.addEventListener('toggle', () => {
    if (root.open === known) return;
    known = root.open;
    options.onToggle?.(known);
  });
  return { root, summary: head, body };
}

export function rowCopy(title: Child, ...meta: Child[]): HTMLSpanElement {
  return el('span', 'lr-row-copy', el('strong', '', title), meta.some(Boolean) ? el('small', 'lr-muted', ...meta) : null);
}

export interface SearchHandle {
  readonly root: HTMLDivElement;
  readonly input: HTMLInputElement;
}

export function searchField(placeholder: string, onInput: (value: string) => void): SearchHandle {
  const input = el('input', 'lr-input');
  input.type = 'search';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', placeholder);
  input.addEventListener('input', () => onInput(input.value));
  return { root: el('div', 'lr-search', icon('search'), input), input };
}

export interface SegmentItem<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly icon?: IconName;
  readonly title?: string;
}

export interface SegmentsHandle<T extends string> {
  readonly root: HTMLDivElement;
  select(id: T | null): void;
  setCount(id: T, count: number | null): void;
  setHidden(id: T, hidden: boolean): void;
  button(id: T): HTMLButtonElement;
}

/** Tab list with roving focus. `tabs` is the drawer's main bar and `pills` switches views inside a page. */
export function segments<T extends string>(
  kind: 'tabs' | 'pills', label: string, items: readonly SegmentItem<T>[], onSelect: (id: T) => void,
): SegmentsHandle<T> {
  const root = el('div', `lr-${kind}`);
  root.setAttribute('role', 'tablist');
  root.setAttribute('aria-label', label);
  const buttons = new Map<T, HTMLButtonElement>();
  for (const item of items) {
    const node = el('button', `lr-${kind === 'tabs' ? 'tab' : 'pill'}`, item.icon ? icon(item.icon) : null, el('span', '', item.label));
    node.type = 'button';
    node.dataset['id'] = item.id;
    node.setAttribute('role', 'tab');
    node.setAttribute('aria-selected', 'false');
    node.tabIndex = -1;
    if (item.title) node.title = item.title;
    node.addEventListener('click', () => onSelect(item.id));
    buttons.set(item.id, node);
    root.append(node);
  }
  root.addEventListener('keydown', event => {
    const visible = [...buttons.values()].filter(node => !node.hidden);
    const at = visible.indexOf(event.target as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1
      : event.key === 'ArrowRight' ? at + 1 : event.key === 'ArrowLeft' ? at - 1 : null;
    if (at < 0 || next === null) return;
    event.preventDefault();
    const target = visible[(next + visible.length) % visible.length]!;
    target.click();
    target.focus();
  });
  const first = (): HTMLButtonElement | undefined => [...buttons.values()].find(node => !node.hidden);
  const get = (id: T): HTMLButtonElement => buttons.get(id)!;
  return {
    root,
    button: get,
    select(id) {
      for (const [key, node] of buttons) {
        node.setAttribute('aria-selected', String(key === id));
        node.tabIndex = key === id ? 0 : -1;
      }
      // With nothing selected the list still needs one tab stop.
      if (id === null) { const node = first(); if (node) node.tabIndex = 0; }
    },
    setCount(id, count) {
      const node = get(id);
      node.querySelector('.lr-count')?.remove();
      if (count !== null) node.append(el('span', 'lr-count', String(count)));
    },
    setHidden(id, hidden) { get(id).hidden = hidden; },
  };
}
