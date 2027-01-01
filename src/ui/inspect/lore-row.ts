import type { ViewerLorebookEntry } from '../../types/messages.js';
import { button, disclosure, el, rowCopy, type DisclosureHandle } from '../kit/elements.js';
import { icon } from '../kit/icons.js';
import { setButtonBusy } from '../busy.js';
import { codeBlock, setText } from './dom.js';
import { fallbackTitle, positionLabel, STATUS_LABEL, statusOf, type LoreNode, type LoreStatus } from './lore-model.js';

/** Everything a row shows besides its entry. */
export interface RowView {
  /** Translated or original title, or null when the entry has none. */
  readonly title: string | null;
  readonly live: boolean;
  /** The requested disabled value while a toggle is in flight. */
  readonly toggling: boolean | null;
  readonly opening: boolean;
}

export interface RowActions {
  onExpand(open: boolean): void;
  onToggle(entry: ViewerLorebookEntry): void;
  onOpen(entry: ViewerLorebookEntry): void;
}

export interface LoreRow {
  readonly root: HTMLElement;
  /** Holds child rows when this is a folder. */
  readonly body: HTMLElement | null;
  update(node: LoreNode, view: RowView): void;
  setTitle(title: string): void;
}

export function statusDot(): HTMLSpanElement {
  const dot = el('span', 'lr-lore-dot');
  dot.setAttribute('role', 'img');
  return dot;
}

export function paintDot(dot: HTMLElement, status: LoreStatus): void {
  dot.dataset['status'] = status;
  dot.title = STATUS_LABEL[status];
  dot.setAttribute('aria-label', STATUS_LABEL[status]);
}

function facts(entry: ViewerLorebookEntry): HTMLElement | null {
  const rows: [string, string][] = [];
  if (!entry.constant && entry.key.length) rows.push(['Activation keys', entry.key.join(', ')]);
  const position = positionLabel(entry);
  if (position) rows.push(['Position', position]);
  if (entry.orderValue !== undefined) rows.push(['Insert order', String(entry.orderValue)]);
  return rows.length ? el('dl', 'lr-lore-facts', ...rows.flatMap(([name, value]) => [el('dt', '', name), el('dd', '', value)])) : null;
}

function createHeadingRow(name: 'folder' | 'book'): LoreRow {
  const title = el('strong');
  return {
    root: el('div', 'lr-row lr-inspect-heading', icon(name), el('span', 'lr-row-copy', title)),
    body: null,
    update(node, view) { setText(title, view.title ?? fallbackTitle(node)); },
    setTitle(text) { setText(title, text); },
  };
}

function createFolderRow(open: boolean, actions: RowActions): LoreRow {
  const copy = rowCopy('');
  const count = el('span', 'lr-count');
  const row = disclosure([icon('folder'), copy, count], { open, onToggle: actions.onExpand, className: 'lr-lore-folder' });
  const title = copy.querySelector('strong')!;
  return {
    root: row.root, body: row.body,
    update(node, view) {
      setText(title, view.title ?? fallbackTitle(node));
      setText(count, String(node.children.length));
    },
    setTitle(text) { setText(title, text); },
  };
}

function createEntryRow(open: boolean, actions: RowActions): LoreRow {
  let entry: ViewerLorebookEntry;
  let view: RowView;
  let shown = '';
  const dot = statusDot();
  const title = el('strong');
  const keys = el('small', 'lr-muted');
  const detail = el('div', 'lr-stack');
  const toggle = button('', () => actions.onToggle(entry), { small: true });
  const openEntry = button('Open in Lumiverse', () => actions.onOpen(entry), {
    small: true, variant: 'quiet', icon: 'external', title: 'Open this entry in Lumiverse\'s World Book Editor',
  });
  const buttons = el('div', 'lr-actions', toggle, openEntry);
  const row: DisclosureHandle = disclosure([dot, el('span', 'lr-row-copy', title, keys)], {
    open,
    onToggle(next) { paintBody(); actions.onExpand(next); },
  });

  // Books can hold thousands of entries, so the text of a closed row is not rendered.
  function paintBody(): void {
    if (!row.root.open) return;
    const signature = JSON.stringify([entry.key, entry.constant, entry.position, entry.depth, entry.orderValue, entry.content]);
    if (signature !== shown) {
      shown = signature;
      const info = facts(entry);
      detail.replaceChildren(...(info ? [info] : []), codeBlock('Prompt', entry.content));
    }
    if (!detail.isConnected) row.body.append(detail, buttons);
    buttons.hidden = !view.live;
    const target = view.toggling ?? !entry.disabled;
    setButtonBusy(toggle, view.toggling === null ? (target ? 'Disable entry' : 'Enable entry') : target ? 'Disabling…' : 'Enabling…', view.toggling !== null);
    setButtonBusy(openEntry, view.opening ? 'Opening…' : 'Open in Lumiverse', view.opening);
  }

  return {
    root: row.root, body: null,
    update(node, next) {
      entry = node.entry;
      view = next;
      paintDot(dot, statusOf(entry));
      setText(title, view.title ?? fallbackTitle(node));
      const joined = entry.constant ? '' : entry.key.join(', ');
      setText(keys, view.title ? joined : '');
      keys.hidden = !view.title || !joined;
      row.root.toggleAttribute('data-off', Boolean(entry.disabled));
      paintBody();
    },
    setTitle(text) { setText(title, text); },
  };
}

/** Which row shape a node needs. A node whose shape changes gets a new row. */
export function rowShape(node: LoreNode): 'folder' | 'heading' | 'link' | 'entry' {
  return node.kind === 'folder' && !node.entry.risuFolderKey ? 'heading' : node.kind;
}

export function createLoreRow(node: LoreNode, open: boolean, actions: RowActions): LoreRow {
  switch (rowShape(node)) {
    case 'heading': return createHeadingRow('folder');
    case 'link': return createHeadingRow('book');
    case 'folder': return createFolderRow(open, actions);
    case 'entry': return createEntryRow(open, actions);
  }
}
