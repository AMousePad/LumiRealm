import type { BackendToFrontend, FrontendToBackend, ViewerData, ViewerLorebookEntry, ViewerLorebookGroup } from '../../types/messages.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import { button, disclosure, el, emptyState, notice, type DisclosureHandle } from '../kit/elements.js';
import { icon } from '../kit/icons.js';
import { showToast } from '../kit/toast.js';
import { setButtonBusy } from '../busy.js';
import { translateLorebookComment } from '../translate-orchestrator.js';
import { getTranslateEnabled } from '../translate-toggle.js';
import { visibleTimeout } from '../visible-timeout.js';
import { setText, syncChildren } from './dom.js';
import { NO_REPLY, REPLY_TIMEOUT_MS } from './drafts.js';
import { buildTree, groupTitle, isLiveBook, primaryBook, STATUS_LABEL, type LoreNode, type LoreStatus } from './lore-model.js';
import { createLoreRow, paintDot, rowShape, statusDot, type LoreRow } from './lore-row.js';
import { reasonOf, sentence, sourceKey, sourceRef, type Library, type Section } from './source.js';

type ToggleResult = Extract<BackendToFrontend, { type: 'viewer_lorebook_entry_disabled_result' }>;

interface Book extends DisclosureHandle {
  readonly title: HTMLElement;
  readonly count: HTMLElement;
  readonly userHeading: HTMLElement;
}

export interface LoreDeps {
  readonly library: Library;
  readonly send: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
  readonly openWorldBookEditor: (worldBookId: string, entryId?: string) => Promise<void>;
  /** Called after something changed without new data. */
  readonly changed: () => void;
}

export interface LoreSection extends Section {
  toggleResult(msg: ToggleResult): void;
  /** Results of toggles sent before this are lost. */
  reconnected(): void;
}

export function createLoreSection(deps: LoreDeps): LoreSection {
  let data: ViewerData | null = null;
  let destroyed = false;
  const collapsed = new Set<string>();
  const expanded = new Set<string>();
  const toggling = new Map<string, { readonly disabled: boolean; readonly stopWaiting: () => void }>();
  const opening = new Set<string>();
  let books = new Map<string, Book>();
  let rows = new Map<string, { shape: string; row: LoreRow }>();
  // Translations that arrived before the backend cached them.
  const titles = new Map<string, string>();

  const openBook = button('Open book', () => {
    const book = primaryBook(data!.lorebook);
    if (book) void navigate(book);
  }, { small: true, icon: 'external' });
  const legend = el('div', 'lr-lore-legend', ...(Object.keys(STATUS_LABEL) as LoreStatus[]).map(status => {
    const dot = statusDot();
    paintDot(dot, status);
    dot.setAttribute('aria-hidden', 'true');
    return el('span', '', dot, STATUS_LABEL[status]);
  }));
  legend.setAttribute('role', 'group');
  legend.setAttribute('aria-label', 'Lorebook entry status legend');
  const alerts = el('div');
  const list = el('div', 'lr-stack lr-stack-tight');
  const content = el('div', 'lr-stack', el('div', 'lr-toolbar lr-lore-bar', legend, openBook), alerts, list);
  const legacy = notice('This card was imported before 0.3.0. Import it again to see its lore here.', { tone: 'warn' });
  const empty = emptyState('book', 'No lore', 'No lorebook entries available here.');
  const root = el('div', 'lr-stack', legacy, content);

  function showError(message: string | null): void {
    alerts.replaceChildren(...(message ? [notice(message, { tone: 'bad', onDismiss: () => showError(null) })] : []));
    alerts.hidden = !message;
  }

  async function navigate(group: ViewerLorebookGroup, entry?: ViewerLorebookEntry): Promise<void> {
    const from = sourceKey(data!.source);
    const key = `${group.groupId}::${entry?.id ?? ''}`;
    if (opening.has(key)) return;
    opening.add(key);
    showError(null);
    paint();
    let failure: string | null = null;
    try {
      await (entry ? deps.openWorldBookEditor(group.groupId, entry.id) : deps.openWorldBookEditor(group.groupId));
    } catch (err) {
      failure = `Could not open this ${entry ? 'entry' : 'lorebook'} in Lumiverse: ${sentence(reasonOf(err))}`;
      deps.log.error('inspect: opening the World Book Editor failed', err);
    }
    if (destroyed) return;
    if (data && sourceKey(data.source) === from) {
      opening.delete(key);
      if (failure) showError(failure);
      paint();
    } else if (failure) showToast(failure);
  }

  function toggle(group: ViewerLorebookGroup, entry: ViewerLorebookEntry): void {
    const disabled = !entry.disabled;
    const key = `${group.groupId}::${entry.id}`;
    toggling.set(key, { disabled, stopWaiting: visibleTimeout(() => {
      toggling.delete(key);
      showError(`${NO_REPLY} Check the entry and try again if needed.`);
      deps.changed();
    }, REPLY_TIMEOUT_MS) });
    showError(null);
    deps.send({ type: 'set_viewer_lorebook_entry_disabled', source: sourceRef(data!.source), worldBookId: group.groupId, entryId: entry.id, disabled });
    deps.log.info(`inspect: set lore entry ${entry.id} disabled=${disabled}`);
    paint();
  }

  function titleOf(key: string, entry: ViewerLorebookEntry): string | null {
    const original = entry.comment;
    if (!original || !getTranslateEnabled()) return original || null;
    if (entry.translatedComment) return entry.translatedComment;
    if (!entry.sourceHash) return original;
    const source = sourceRef(data!.source);
    const cacheKey = `${sourceKey(source)}|${entry.sourceHash}|${original}`;
    const cached = titles.get(cacheKey);
    if (cached) return cached;
    translateLorebookComment(source, entry.sourceHash, original).then(translated => {
      if (!translated || translated === original) return;
      titles.set(cacheKey, translated);
      if (!destroyed && data && sourceKey(data.source) === sourceKey(source) && getTranslateEnabled()) rows.get(key)?.row.setTitle(translated);
    }).catch((err: unknown) => deps.log.warn('inspect: translating a lore title failed', err));
    return original;
  }

  function syncNodes(parent: HTMLElement, nodes: readonly LoreNode[], group: ViewerLorebookGroup, used: typeof rows, extra: { at: number; node: Node } | null = null): void {
    const roots: Node[] = nodes.map(node => {
      const key = `${group.groupId}::${node.entry.id}`;
      const shape = rowShape(node);
      let slot = rows.get(key);
      if (slot?.shape !== shape) {
        slot = { shape, row: createLoreRow(node, expanded.has(key), {
          onExpand(open) { if (open) expanded.add(key); else expanded.delete(key); },
          onToggle: entry => toggle(group, entry),
          onOpen: entry => void navigate(group, entry),
        }) };
        slot.row.root.dataset['entryId'] = node.entry.id;
      }
      used.set(key, slot);
      slot.row.update(node, {
        title: titleOf(key, node.entry), live: isLiveBook(group), toggling: toggling.get(key)?.disabled ?? null, opening: opening.has(key),
      });
      if (slot.row.body) syncNodes(slot.row.body, node.children, group, used);
      return slot.row.root;
    });
    if (extra) roots.splice(extra.at, 0, extra.node);
    syncChildren(parent, roots);
  }

  function createBook(groupId: string): Book {
    const title = el('strong');
    const count = el('span', 'lr-count');
    const handle = disclosure([icon('book'), el('span', 'lr-row-copy', title), count], {
      open: !collapsed.has(groupId), className: 'lr-list lr-lore-book',
      onToggle(open) { if (open) collapsed.delete(groupId); else collapsed.add(groupId); },
    });
    handle.root.dataset['groupId'] = groupId;
    return { ...handle, title, count, userHeading: el('div', 'lr-row lr-inspect-heading') };
  }

  function paint(): void {
    if (!data) return;
    const needsReimport = data.source.kind === 'character' && data.lorebookNeedsReimport === true;
    legacy.hidden = !needsReimport;
    content.hidden = needsReimport;
    if (needsReimport) return;

    const target = primaryBook(data.lorebook);
    openBook.hidden = !target;
    if (target) {
      const busy = opening.has(`${target.groupId}::`);
      openBook.title = `Open ${target.groupName} in Lumiverse's World Book Editor`;
      setButtonBusy(openBook, busy ? 'Opening…' : 'Open book', busy);
    }

    const nextBooks: typeof books = new Map();
    const nextRows: typeof rows = new Map();
    for (const group of data.lorebook) {
      const book = books.get(group.groupId) ?? createBook(group.groupId);
      nextBooks.set(group.groupId, book);
      const title = groupTitle(group, data.source, deps.library, getTranslateEnabled());
      setText(book.title, title);
      book.title.title = title === group.groupName ? '' : group.groupName;
      setText(book.count, String(group.entries.length));
      const own = group.entries.filter(entry => entry.fromRisu !== false);
      const added = group.entries.filter(entry => entry.fromRisu === false);
      const tree = buildTree(own);
      setText(book.userHeading, `User additions (${added.length})`);
      syncNodes(book.body, [...tree, ...buildTree(added)], group, nextRows, added.length ? { at: tree.length, node: book.userHeading } : null);
    }
    books = nextBooks;
    rows = nextRows;
    syncChildren(list, books.size ? [...books.values()].map(book => book.root) : [empty]);
  }

  function forgetToggles(): void {
    for (const { stopWaiting } of toggling.values()) stopWaiting();
    toggling.clear();
  }

  showError(null);
  return {
    root,
    update(next) { data = next; paint(); },
    toggleResult(msg) {
      const key = `${msg.worldBookId}::${msg.entryId}`;
      toggling.get(key)?.stopWaiting();
      toggling.delete(key);
      showError(msg.ok ? null : `Could not update lorebook entry: ${sentence(msg.error ?? 'unknown error')}`);
    },
    reconnected() {
      if (toggling.size === 0) return;
      forgetToggles();
      showError('The connection dropped before the change was confirmed. Check the entry and try again if needed.');
    },
    reset() {
      data = null;
      forgetToggles();
      for (const state of [collapsed, expanded, opening]) state.clear();
      books.clear();
      rows.clear();
      list.replaceChildren();
      showError(null);
    },
    destroy() { destroyed = true; forgetToggles(); },
  };
}
