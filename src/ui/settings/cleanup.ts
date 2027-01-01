import { button, el, group, setButtonLabel } from '../kit/elements.js';
import { icon } from '../kit/icons.js';
import { currentTask, setButtonBusy } from '../busy.js';
import { createVirtualGrid, type VirtualGridHandle } from '../virtual-grid.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import type { BackendToFrontend, FrontendToBackend, OrphanAssetEntry } from '../../types/messages.js';
import type { Activity } from './activity.js';
import { plural, sentence } from './controls.js';

type ScanResult = Extract<BackendToFrontend, { type: 'orphan_scan_result' }>;
type DeleteResult = Extract<BackendToFrontend, { type: 'orphan_delete_result' }>;

const ROW_HEIGHT = 74;

export interface CleanupHandle {
  readonly root: HTMLElement;
  handleBackendMessage(msg: BackendToFrontend): void;
  reveal(): void;
  onReconnect(): void;
  destroy(): void;
}

interface CleanupDeps {
  readonly activity: Activity;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
}

const foundText = (count: number): string => `${plural(count, 'leftover image')} found.`;

function scanText({ orphans, summary }: ScanResult): string {
  const live = summary.liveCharacterRefs + summary.liveModuleRefs + summary.liveJournalRefs;
  const parts = [
    orphans.length ? foundText(orphans.length) : 'No leftover images found.',
    `Checked ${plural(summary.scannedTotal, 'image')} against ${plural(live, 'reference')} in ${plural(summary.charactersScanned, 'character')} and ${plural(summary.modulesScanned, 'module')} (${summary.elapsedMs}ms).`,
  ];
  if (summary.truncated) parts.push(`Showing the newest ${orphans.length} of ${summary.totalOrphans}. Delete these, then scan again for the rest.`);
  const rows = summary.orphanRegexCleaned ?? 0;
  if (rows > 0) parts.push(`The scan also removed ${plural(rows, 'regex rule')} left behind by deleted modules.`);
  return parts.join(' ');
}

function countsText(result: DeleteResult): string {
  return [`Requested ${result.requested}`, `deleted ${result.deleted}`,
    result.absent > 0 && `already gone ${result.absent}`,
    result.failed > 0 && `failed ${result.failed}`,
    result.skipped > 0 && `skipped ${result.skipped} (now in use)`,
  ].filter(Boolean).join(', ');
}

export function mountCleanup({ activity, sendToBackend, log }: CleanupDeps): CleanupHandle {
  let orphans: readonly OrphanAssetEntry[] = [];
  let selected = new Set<string>();
  let submitted: readonly string[] | null = null;
  let grid: VirtualGridHandle | null = null;

  const scanButton = button('Scan for leftover images', () => scan(), { icon: 'search' });
  const deleteButton = button('Delete selected (0)', remove, { variant: 'danger', icon: 'trash' });
  const allButton = button('Select all', () => select(orphans.map(orphan => orphan.id)), { variant: 'quiet', small: true });
  const noneButton = button('Select none', () => select([]), { variant: 'quiet', small: true });
  const status = el('p', 'lr-muted', 'No scan run yet.');
  status.setAttribute('role', 'status');
  const results = el('div', 'lr-stack lr-stack-tight', el('div', 'lr-toolbar', allButton, noneButton, deleteButton));
  const root = group('Leftover images', 'Images LumiRealm uploaded that no character or module uses. They come from cards deleted while the extension was off and from interrupted imports.',
    el('div', 'lr-actions', scanButton), status, results);

  function refresh(): void {
    const blocked = activity.blocked();
    const scanning = activity.running('orphan-scan');
    const deleting = activity.running('orphan-delete');
    setButtonBusy(scanButton, scanning ? 'Scanning…' : 'Scan for leftover images', scanning, blocked);
    setButtonLabel(deleteButton, `Delete selected (${selected.size})`);
    deleteButton.disabled = selected.size === 0 || blocked;
    allButton.disabled = orphans.length === 0 || blocked;
    noneButton.disabled = selected.size === 0 || blocked;
    results.hidden = orphans.length === 0;
    for (const input of grid?.inner.querySelectorAll('input') ?? []) {
      input.checked = selected.has(input.value);
      input.disabled = deleting;
    }
  }

  function select(ids: readonly string[]): void {
    selected = new Set(ids);
    refresh();
  }

  function row(orphan: OrphanAssetEntry): HTMLElement {
    const name = orphan.filename || '(no filename)';
    const input = el('input', 'lr-check');
    input.type = 'checkbox';
    input.value = orphan.id;
    input.checked = selected.has(orphan.id);
    input.disabled = activity.running('orphan-delete');
    input.setAttribute('aria-label', name);
    input.addEventListener('change', () => {
      if (input.checked) selected.add(orphan.id);
      else selected.delete(orphan.id);
      refresh();
    });
    const preview = el('span', 'lr-avatar lr-orphan-preview');
    if (orphan.url && (!orphan.mime || orphan.mime.startsWith('image/'))) {
      const image = el('img');
      image.loading = 'lazy';
      image.decoding = 'async';
      image.alt = orphan.filename || orphan.id;
      image.src = orphan.url;
      image.addEventListener('error', () => image.replaceWith(icon('image')));
      preview.append(image);
    } else preview.append(orphan.mime.replace('/', '/\u200b') || '?');
    const details = [
      orphan.mime,
      orphan.width !== null && orphan.height !== null && `${orphan.width}x${orphan.height}`,
      orphan.createdAt > 0 && new Date(orphan.createdAt).toLocaleString(),
    ].filter(Boolean).join(' · ');
    const title = el('strong', '', name);
    title.title = name;
    const owner = el('small', 'lr-muted', `${orphan.id.slice(0, 8)}… · ${orphan.ownerCharacterId ? `was tagged for character ${orphan.ownerCharacterId.slice(0, 8)}…` : 'no owner tag'}`);
    owner.title = `${orphan.id}${orphan.ownerCharacterId ? `\nowner: ${orphan.ownerCharacterId}` : ''}`;
    return el('label', 'lr-row lr-orphan', input, preview,
      el('span', 'lr-row-copy', title, details ? el('small', 'lr-muted', details) : null, owner));
  }

  function show(next: readonly OrphanAssetEntry[]): void {
    orphans = next;
    if (next.length > 0 && !grid) {
      grid = createVirtualGrid({ hostClassName: 'lr-list lr-orphans', rowHeight: ROW_HEIGHT, overscanRows: 4, getItems: () => orphans, renderItem: row });
      results.append(grid.host);
    }
    results.hidden = next.length === 0;
    grid?.refresh();
  }

  function scan(): void {
    if (activity.running('orphan-scan') || activity.running('orphan-delete') || currentTask()) return;
    log.info('settings: orphan scan requested');
    selected = new Set();
    show([]);
    status.textContent = 'Scanning…';
    activity.set('orphan-scan', true);
    sendToBackend({ type: 'request_orphan_scan' });
  }

  function remove(): void {
    if (selected.size === 0 || activity.blocked()) return;
    const ids = [...selected];
    if (!confirm(`Delete ${plural(ids.length, 'leftover image')}? This cannot be undone.`)) return;
    if (activity.blocked()) return;
    log.info(`settings: orphan delete requested count=${ids.length}`);
    submitted = ids;
    status.textContent = `Deleting ${plural(ids.length, 'image')}…`;
    activity.set('orphan-delete', true);
    sendToBackend({ type: 'delete_orphan_assets', imageIds: ids });
  }

  function onScanResult(msg: ScanResult): void {
    log.info(`settings: orphan scan result count=${msg.orphans.length} total=${msg.summary.totalOrphans}${msg.error ? ` error=${msg.error}` : ''}`);
    selected = new Set();
    show(msg.error ? [] : msg.orphans);
    status.textContent = msg.error ? `Scan failed: ${sentence(msg.error)}` : scanText(msg);
    activity.set('orphan-scan', false);
    refresh();
  }

  function onDeleteResult(msg: DeleteResult): void {
    const ids = submitted;
    submitted = null;
    const counts = countsText(msg);
    log.info(`settings: orphan delete result ${counts}${msg.error ? ` error=${msg.error}` : ''}`);
    selected = new Set();
    if (msg.error) status.textContent = `Delete failed: ${sentence(`${msg.error.trim().replace(/\.$/, '')} (${counts})`)}`;
    else if (msg.failed > 0 || !ids) {
      // The result only counts failures, so nothing can be taken off the list safely.
      status.textContent = `${sentence(counts)} The list may be out of date. Scan again to see what is left.`;
    } else {
      const gone = new Set(ids);
      for (const id of msg.skippedIds) gone.delete(id);
      show(orphans.filter(orphan => !gone.has(orphan.id)));
      status.textContent = `${orphans.length ? `${foundText(orphans.length)} ` : ''}${sentence(counts)}`;
    }
    activity.set('orphan-delete', false);
    refresh();
  }

  activity.subscribe(refresh);
  refresh();

  return {
    root,
    handleBackendMessage(msg) {
      if (msg.type === 'orphan_scan_started') activity.set('orphan-scan', true);
      // A scan that was asked for again after a reconnect can answer twice.
      else if (msg.type === 'orphan_scan_result' && !activity.running('orphan-delete')) onScanResult(msg);
      else if (msg.type === 'orphan_delete_result') onDeleteResult(msg);
    },
    reveal() {
      root.scrollIntoView?.({ block: 'start' });
      scan();
    },
    onReconnect() {
      if (activity.running('orphan-scan')) sendToBackend({ type: 'request_orphan_scan' });
      if (!activity.running('orphan-delete')) return;
      submitted = null;
      activity.set('orphan-delete', false);
      scan();
      status.textContent = `The connection dropped before the result of the deletion arrived. ${activity.running('orphan-scan') ? 'Scanning for what is left…' : 'Scan again to see what is left.'}`;
    },
    destroy() { grid?.destroy(); },
  };
}
