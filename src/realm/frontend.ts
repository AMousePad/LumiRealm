import type { SpindleFrontendContext, SpindleModalHandle } from 'lumiverse-spindle-types';
import { currentTask, subscribeTask } from '../ui/busy.js';
import { el } from '../ui/kit/elements.js';
import { showToast } from '../ui/kit/toast.js';
import { guardModalPressRelease } from '../ui/modal-press-guard.js';
import { rememberFocus } from '../ui/owned-modal.js';
import { visibleTimeout } from '../ui/visible-timeout.js';
import { createBrowser, type BrowserHandle } from './browser.js';
import { cardName } from './cards.js';
import { createDetail, type DetailHandle } from './detail.js';
import { realmShareUrl, type RealmBackendToFrontend, type RealmCard, type RealmFrontendToBackend, type RealmSort } from './messages.js';
import { pagingLocked, type RealmState } from './state.js';
import { REALM_STYLES } from './styles.js';

const SEARCH_DEBOUNCE_MS = 350;
const TOAST_MS = 4000;
const SEARCH_TIMEOUT_MS = 30_000;
const VIEW_KEY = 'realm:view';

interface RealmFrontendLog {
  info(msg: string, ...rest: unknown[]): void;
  warn(msg: string, ...rest: unknown[]): void;
  error(msg: string, ...rest: unknown[]): void;
}

export interface RealmFrontendDeps {
  readonly ctx: SpindleFrontendContext;
  readonly sendToBackend: (msg: RealmFrontendToBackend) => void;
  readonly log: RealmFrontendLog;
  /** Returning false means another import already holds the busy lock. */
  readonly onImportStart?: (label: string, importId: string) => boolean | void;
}

export interface RealmFrontendHandle {
  open(): void;
  close(): void;
  isOpen(): boolean;
  handleBackendMessage(msg: RealmBackendToFrontend): void;
  destroy(): void;
}

interface Session {
  readonly modal: SpindleModalHandle;
  readonly root: HTMLElement;
  readonly browser: BrowserHandle;
  detail: DetailHandle | null;
}

const REALM_MESSAGES = new Set(['realm_search_result', 'realm_info_result', 'realm_download_started']);

export function isRealmBackendMessage(msg: { type: string }): msg is RealmBackendToFrontend {
  return REALM_MESSAGES.has(msg.type);
}

const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

function modalSize(): { width: number; maxHeight: number } {
  return {
    width: window.innerWidth ? Math.max(640, Math.min(1696, window.innerWidth - 64)) : 1180,
    maxHeight: window.innerHeight ? Math.max(400, Math.min(1600, window.innerHeight - 64)) : 880,
  };
}

/** The host draws its title bar and close button outside the root it hands out, so whole body-level layers are compared. */
function inOtherDialog(target: Element, modalRoot: HTMLElement): boolean {
  let layer = target;
  while (layer.parentElement && layer.parentElement !== document.body) layer = layer.parentElement;
  if (layer.contains(modalRoot)) return false;
  return target.closest?.('[role=dialog], [role=alertdialog], [aria-modal=true], dialog') != null
    || layer.querySelector('[data-spindle-modal]') !== null;
}

export function setupRealmModal(deps: RealmFrontendDeps): RealmFrontendHandle {
  const { ctx, sendToBackend, log } = deps;
  const settings = ctx.settings;
  if (!settings) throw new Error('RisuRealm requires the Lumiverse settings API');

  const state: RealmState = {
    search: '', page: 0, sort: 'recommended', nsfw: false, view: 'default',
    cards: null, banner: '', error: null, loading: false, queryPending: false, viewSaving: false, viewError: null,
  };
  let session: Session | null = null;
  let searchId: string | null = null;
  let downloadId: string | null = null;
  let downloading = false;
  let viewTouched = false;
  let destroyed = false;
  let stopWaiting = (): void => {};
  let debounce: ReturnType<typeof setTimeout> | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

  function render(change?: 'search' | 'results'): void {
    session?.browser.update(state, change);
    session?.detail?.update({ downloading, waitingFor: currentTask()?.label ?? null });
  }

  function startSearch(): void {
    clearTimeout(debounce);
    state.queryPending = false;
    state.loading = true;
    state.error = null;
    searchId = newId('search');
    const { search, page, nsfw, sort } = state;
    log.info('realm: search', { requestId: searchId, search, page, sort, nsfw });
    render('search');
    sendToBackend({ type: 'realm_search', requestId: searchId, search, page, nsfw, sort });
    stopWaiting();
    // The id stays, so a late result is still shown.
    stopWaiting = visibleTimeout(() => {
      state.loading = false;
      state.error = 'The server did not answer.';
      render();
    }, SEARCH_TIMEOUT_MS);
  }

  function submitQuery(): void {
    if (state.sort === 'recommended' || state.sort === 'random') state.sort = '';
    state.page = 0;
    startSearch();
  }

  function typeQuery(text: string): void {
    state.search = text;
    state.queryPending = true;
    clearTimeout(debounce);
    debounce = setTimeout(submitQuery, SEARCH_DEBOUNCE_MS);
    render();
  }

  function setSort(sort: RealmSort): void {
    state.sort = sort === state.sort && sort !== 'random' ? 'recommended' : sort;
    if (state.sort === 'recommended') state.nsfw = false;
    state.page = 0;
    startSearch();
  }

  function setNsfw(on: boolean): void {
    state.nsfw = on;
    if (on && state.sort === 'recommended') state.sort = 'trending';
    state.page = 0;
    startSearch();
  }

  function goToPage(page: number): void {
    // After a failure the same page is a retry.
    if (pagingLocked(state) || (page === state.page && state.error === null)) return;
    state.page = page;
    startSearch();
  }

  async function toggleView(): Promise<void> {
    if (state.viewSaving) return;
    viewTouched = true;
    state.view = state.view === 'grid' ? 'default' : 'grid';
    state.viewError = null;
    state.viewSaving = true;
    render();
    try {
      await settings!.set(VIEW_KEY, state.view);
    } catch (err) {
      if (destroyed) return;
      log.error('realm: saving the view preference failed:', err);
      state.viewError = 'Could not save the view preference.';
    }
    if (destroyed) return;
    state.viewSaving = false;
    render();
  }

  async function loadView(): Promise<void> {
    try {
      const saved: unknown = await settings!.get(VIEW_KEY);
      if (destroyed || viewTouched || (saved !== 'default' && saved !== 'grid')) return;
      state.view = saved;
    } catch (err) {
      if (destroyed) return;
      log.error('realm: loading the view preference failed:', err);
      if (viewTouched) return;
      state.viewError = 'Could not load the saved view preference.';
    }
    render();
  }

  function toast(message: string, tone: 'neutral' | 'bad' = 'neutral'): void {
    if (!session) return;
    clearToast();
    const node = el('div', 'lr-realm-toast', message);
    node.dataset['tone'] = tone;
    node.setAttribute('role', tone === 'bad' ? 'alert' : 'status');
    session.root.append(node);
    toastTimer = setTimeout(clearToast, TOAST_MS);
  }

  function clearToast(): void {
    clearTimeout(toastTimer);
    session?.root.querySelector(':scope > .lr-realm-toast')?.remove();
  }

  /** Returns why the import could not start, or null once it has. */
  function startImport(id: string, label: string): string | null {
    const task = currentTask();
    if (task) return `Waiting for ${task.label} to finish. Try again after that.`;
    if (downloading) return 'Another RisuRealm download is running. Try again when it finishes.';
    downloading = true;
    downloadId = newId('download');
    render();
    if (deps.onImportStart?.(label, downloadId) === false) {
      downloading = false;
      downloadId = null;
      render();
      return 'Another import is running. Try again when it finishes.';
    }
    log.info('realm: download', { requestId: downloadId, id });
    sendToBackend({ type: 'realm_download', requestId: downloadId, id });
    return null;
  }

  function openDetail(card: RealmCard): void {
    if (!session) return;
    session.detail?.root.remove();
    session.detail = createDetail(card, {
      back: () => closeDetail(),
      share: () => { void copyShareLink(card.id); },
      import: () => {
        const problem = startImport(card.id, cardName(card));
        if (problem) toast(problem, 'bad');
      },
    });
    session.browser.setCovered(true);
    session.root.append(session.detail.root);
    render();
    session.detail.focus();
  }

  function closeDetail(): boolean {
    if (!session?.detail) return false;
    const { root, card } = session.detail;
    // Disabling the import button moves focus from it to the body.
    const focused = root.contains(document.activeElement) || document.activeElement === document.body;
    root.remove();
    session.detail = null;
    session.browser.setCovered(false);
    if (focused && !session.browser.focusCard(card.id)) session.root.focus({ preventScroll: true });
    return true;
  }

  async function copyShareLink(id: string): Promise<void> {
    const url = realmShareUrl(id);
    if (!navigator.clipboard) { toast(url); return; }
    try {
      await navigator.clipboard.writeText(url);
      toast('Share link copied');
    } catch (err) {
      log.warn('realm: copying the share link failed:', err);
      toast(`Copy failed. The link is ${url}`, 'bad');
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.isComposing || !session) return;
    if (inOtherDialog(event.target as Element, session.modal.root)) return;
    if (!closeDetail() && !session.browser.closeLinkForm()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function open(): void {
    if (session || destroyed) return;
    const restoreFocus = rememberFocus();
    let modal: SpindleModalHandle;
    try {
      modal = ctx.ui.showModal({ title: 'RisuRealm', ...modalSize() });
    } catch (err) {
      log.error('realm: showModal failed:', err);
      showToast('RisuRealm could not open. Close any other LumiRealm dialog and try again.');
      return;
    }
    log.info('realm: opened');
    const browser = createBrowser(state, {
      typeQuery, submitQuery, setSort, setNsfw, goToPage,
      toggleView: () => { void toggleView(); },
      step: by => goToPage(state.page + by),
      retry: startSearch,
      dismissViewError: () => { state.viewError = null; render(); },
      openCard: openDetail,
      focusRoot: () => session?.root.focus({ preventScroll: true }),
      importLink: id => startImport(id, `RisuRealm character ${id}`),
    });
    modal.root.classList.add('lr-realm-host');
    const root = el('div', 'lr-surface lr-realm', browser.root);
    root.tabIndex = -1;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'RisuRealm');
    modal.root.append(root);
    session = { modal, root, browser, detail: null };
    const removeGuard = guardModalPressRelease(modal.root);
    document.addEventListener('keydown', onKeydown, true);
    modal.onDismiss(() => {
      log.info('realm: dismissed');
      // The typed text stays pending, so the next open searches for it.
      clearTimeout(debounce);
      clearToast();
      removeGuard();
      document.removeEventListener('keydown', onKeydown, true);
      root.remove();
      modal.root.classList.remove('lr-realm-host');
      session = null;
      restoreFocus();
    });
    render('results');
    root.focus({ preventScroll: true });
    if (state.queryPending) submitQuery();
    else if (!state.cards?.length && !searchId) startSearch();
  }

  function close(): void { session?.modal.dismiss(); }

  function handleBackendMessage(msg: RealmBackendToFrontend): void {
    if (destroyed) return;
    switch (msg.type) {
      case 'realm_search_result': {
        if (!searchId || msg.requestId !== searchId) return;
        searchId = null;
        stopWaiting();
        state.loading = false;
        state.error = msg.ok ? null : msg.error || 'Search failed';
        if (msg.ok) {
          state.cards = msg.cards;
          state.banner = msg.additionalHTML || state.banner;
        }
        render(msg.ok ? 'results' : undefined);
        return;
      }
      case 'realm_info_result': {
        if (!msg.ok || !msg.info) { toast(msg.error || 'Lookup failed', 'bad'); return; }
        open();
        openDetail(msg.info);
        return;
      }
      case 'realm_download_started': {
        // A second reply with no pending id reports that the import failed after the download succeeded.
        if (downloadId && msg.requestId !== downloadId) return;
        downloadId = null;
        downloading = false;
        render();
        if (msg.ok) {
          closeDetail();
          toast('Downloaded. Translating now.');
        } else {
          toast(msg.error || 'Download failed', 'bad');
        }
      }
    }
  }

  const removeStyles = ctx.dom.addStyle(REALM_STYLES);
  const unsubscribeTask = subscribeTask(() => {
    // Dismissing the progress window gives up on the download.
    if (currentTask() === null) downloading = false;
    render();
  });
  // The host drops messages while its socket is down.
  const offConnected = ctx.events.on('CONNECTED', () => {
    if (!searchId) return;
    if (state.queryPending) submitQuery();
    else startSearch();
  });
  void loadView();

  return {
    open,
    close,
    isOpen: () => session !== null,
    handleBackendMessage,
    destroy() {
      destroyed = true;
      clearTimeout(debounce);
      stopWaiting();
      for (const cleanup of [close, unsubscribeTask, offConnected, removeStyles]) {
        try { cleanup(); } catch (err) { log.error('realm: cleanup failed:', err); }
      }
    },
  };
}
