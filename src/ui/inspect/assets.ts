import type { FrontendToBackend, ViewerAssetEntry, ViewerData, ViewerSourceRef } from '../../types/messages.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import { button, el, emptyState, iconButton, notice, searchField, setButtonLabel } from '../kit/elements.js';
import { createVirtualGrid } from '../virtual-grid.js';
import { assetKey, deletePrompt, describeFailures, matching, rangeBetween, type DeleteScope } from './asset-model.js';
import { listenForTileGestures } from './asset-select.js';
import { createAssetStatusStore } from './asset-status.js';
import { createAssetTile, type AssetTile, type RenameState, type TileState } from './asset-tile.js';
import { pickMediaFiles, uploadMediaFiles } from './asset-upload.js';
import { setText } from './dom.js';
import { NO_REPLY } from './drafts.js';
import { plural, reasonOf, sentence, sourceKey, sourceRef, type Section } from './source.js';

const FILTER_DELAY_MS = 80;
const RENAME_TIMEOUT_MS = 30_000;

export interface AssetsDeps {
  /** The panel element, used to tell whether the view is on screen. */
  readonly view: HTMLElement;
  readonly send: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
}

export interface AssetsSection extends Section {
  /** Ends whatever was waiting for this source, whether or not it is on screen. */
  settle(source: ViewerSourceRef): void;
  /** True when a pending asset operation took the error. */
  fail(message: string): boolean;
}

function isTouch(): boolean {
  try { return matchMedia('(hover: none) and (pointer: coarse)').matches; } catch { return false; }
}

export function createAssetsSection(deps: AssetsDeps): AssetsSection {
  const touch = isTouch();
  const abort = new AbortController();
  let data: ViewerData | null = null;
  let visible: readonly ViewerAssetEntry[] = [];
  let query = '';
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  let selecting = false;
  const selected = new Set<string>();
  let anchor: string | null = null;
  let rename: RenameState | null = null;
  let renameTimer: ReturnType<typeof setTimeout> | undefined;
  const statuses = createAssetStatusStore(paintStatus);
  const tiles = new WeakMap<Element, AssetTile>();

  const search = searchField('Search assets…', value => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => { query = value; paint(); }, FILTER_DELAY_MS);
  });
  search.input.spellcheck = false;
  const selectToggle = iconButton('select', '', () => setSelecting(!selecting));
  const add = button('Add', () => void addFiles(), { icon: 'plus', title: 'Add images, video or audio files' });
  const matches = el('span', 'lr-muted');
  matches.setAttribute('role', 'status');
  const deleteMatches = button('', () => remove(visible.map(asset => asset.name), { kind: 'matching', query }), { small: true, variant: 'danger' });
  const filterBar = el('div', 'lr-toolbar lr-assets-bar', matches, deleteMatches);

  const picked = el('strong');
  picked.setAttribute('role', 'status');
  const selectAll = button('', () => { for (const asset of visible) selected.add(asset.name); paint(); }, { small: true });
  const clear = button('Clear', () => { selected.clear(); anchor = null; paint(); }, { small: true, variant: 'quiet' });
  const deletePicked = button('', () => remove([...selected], { kind: 'selected' }), { small: true, variant: 'danger' });
  const selectBar = el('div', 'lr-assets-select', el('div', 'lr-toolbar', picked, selectAll, clear, deletePicked),
    el('small', 'lr-muted', touch ? 'Tap to select · hold to extend from the last one' : 'Shift-click for a range · Esc to exit'));
  const statusHost = el('div');
  const emptyHost = el('div');

  const grid = createVirtualGrid<ViewerAssetEntry>({
    hostClassName: 'lr-assets-grid', innerClassName: 'lr-assets-tiles',
    rowHeight: touch ? 208 : 178, minTileWidth: touch ? 146 : 120,
    getItems: () => visible,
    itemKey: assetKey,
    pinnedIndices: () => rename ? [visible.findIndex(asset => asset.name === rename!.oldName)] : [],
    renderItem(asset) {
      const tile = createAssetTile(asset, {
        onPick: extend => pick(asset.name, extend),
        onRename: () => startRename(asset.name),
        onRenameInput(text) { rename!.text = text; if (rename!.error) { rename!.error = null; paintTiles(); } },
        onRenameSave: commitRename,
        onRenameCancel: () => { endRename(); paint(); },
        onDelete: () => remove([asset.name], { kind: 'one' }),
      });
      tiles.set(tile.root, tile);
      tile.update(stateOf(asset.name));
      return tile.root;
    },
  });
  grid.inner.setAttribute('role', 'list');
  grid.inner.setAttribute('aria-label', 'Assets');
  const stopGestures = listenForTileGestures(grid.inner, {
    selecting: () => selecting,
    onPick: pick,
    onHold(name) {
      if (selecting) { pick(name, true, true); return; }
      setSelecting(true);
      pick(name, false);
    },
  });
  const root = el('div', 'lr-assets', el('div', 'lr-toolbar lr-assets-tools', search.root, selectToggle, add), filterBar, selectBar, statusHost, emptyHost, grid.host);

  function stateOf(name: string): TileState {
    return { selecting, selected: selected.has(name), rename: rename?.oldName === name ? rename : null };
  }
  function paintTiles(): void {
    for (const node of grid.inner.children) tiles.get(node)?.update(stateOf((node as HTMLElement).dataset['asset']!));
  }

  function paintStatus(): void {
    const status = data && statuses.get(sourceKey(data.source));
    const text = status?.text ?? '';
    if (statusHost.dataset['text'] === text) return;
    statusHost.dataset['text'] = text;
    statusHost.hidden = !status;
    statusHost.replaceChildren(...(status ? [notice(status.text, {
      tone: status.tone,
      ...(status.tone === 'neutral' ? {} : { onDismiss: () => statuses.set(sourceKey(data!.source), null) }),
    })] : []));
  }

  function paint(): void {
    if (!data) return;
    const total = data.assets.length;
    visible = matching(data.assets, query);
    const filtered = query.trim() !== '';
    const names = new Set(data.assets.map(asset => asset.name));
    for (const name of selected) if (!names.has(name)) selected.delete(name);
    if (rename && (!names.has(rename.oldName) || (rename.sent !== null && names.has(rename.sent)))) endRename();

    const placeholder = `Search ${plural(total, 'asset')}…`;
    if (search.input.placeholder !== placeholder) {
      search.input.placeholder = placeholder;
      search.input.setAttribute('aria-label', placeholder);
    }
    selectToggle.title = selecting ? 'Leave selection mode' : 'Select multiple assets to delete them in one pass';
    selectToggle.setAttribute('aria-label', selecting ? 'Leave selection mode' : 'Select assets');
    selectToggle.setAttribute('aria-pressed', String(selecting));
    setText(matches, filtered ? `${visible.length} of ${total}` : '');
    setButtonLabel(deleteMatches, `Delete all ${visible.length} matching`);
    deleteMatches.title = `Delete every asset matching "${query}"`;
    deleteMatches.hidden = selecting || !filtered || visible.length === 0;
    filterBar.hidden = !filtered;

    if (!selecting && selectBar.contains(document.activeElement)) selectToggle.focus();
    selectBar.hidden = !selecting;
    setText(picked, `${selected.size} selected`);
    setButtonLabel(selectAll, filtered ? `Select all ${visible.length} matching` : `Select all ${total}`);
    setButtonLabel(deletePicked, `Delete ${selected.size}`);
    clear.disabled = deletePicked.disabled = selected.size === 0;

    const message = total === 0 ? 'No assets' : visible.length === 0 ? `No matches for "${query}"` : '';
    if (emptyHost.dataset['text'] !== message) {
      emptyHost.dataset['text'] = message;
      emptyHost.replaceChildren(...(message ? [emptyState(total ? 'search' : 'image', message, total ? 'Try a shorter part of the name.' : 'Use Add to upload images, video or audio.')] : []));
    }
    emptyHost.hidden = !message;
    grid.host.hidden = message !== '';
    paintStatus();
    grid.invalidate();
    paintTiles();
  }

  function setSelecting(next: boolean): void {
    selecting = next;
    selected.clear();
    anchor = null;
    if (next) endRename();
    paint();
  }

  function pick(name: string, extend: boolean, keep = false): void {
    const range = extend ? rangeBetween(visible.map(asset => asset.name), anchor, name) : null;
    if (range) for (const item of range) selected.add(item);
    else if (selected.has(name) && !keep) selected.delete(name);
    else selected.add(name);
    anchor = name;
    paint();
  }

  function endRename(): void {
    clearTimeout(renameTimer);
    rename = null;
  }
  function startRename(name: string): void {
    endRename();
    rename = { oldName: name, text: name, sent: null, error: null };
    paint();
    for (const node of grid.inner.children) if ((node as HTMLElement).dataset['asset'] === name) tiles.get(node)?.focusRename();
  }
  function renameFailed(reason: string): void {
    clearTimeout(renameTimer);
    rename!.sent = null;
    rename!.error = reason;
    paint();
  }
  function commitRename(): void {
    const { oldName, text } = rename!;
    const newName = text.trim();
    if (!newName || newName === oldName) { endRename(); paint(); return; }
    // The backend refuses a taken name, and for characters it does so without telling anyone.
    if (data!.assets.some(asset => asset.name === newName)) { renameFailed('That name is taken.'); return; }
    rename!.sent = newName;
    rename!.error = null;
    renameTimer = setTimeout(() => renameFailed(NO_REPLY), RENAME_TIMEOUT_MS);
    deps.send({ type: 'rename_asset', oldName, newName, source: sourceRef(data!.source) });
    deps.log.info(`inspect: rename asset in ${sourceKey(data!.source)}`);
    paintTiles();
  }

  function remove(names: readonly string[], scope: DeleteScope): void {
    if (names.length === 0 || !confirm(deletePrompt(names, scope))) return;
    const source = sourceRef(data!.source);
    deps.send({ type: 'delete_assets', assetNames: [...names], source });
    deps.log.info(`inspect: delete ${names.length} asset(s) in ${sourceKey(source)}`);
    if (scope.kind !== 'one') setSelecting(false);
    statuses.wait(sourceKey(source), { text: `Deleting ${plural(names.length, 'asset')}…`, tone: 'neutral' },
      `Could not delete ${plural(names.length, 'asset')}`);
  }

  async function addFiles(): Promise<void> {
    // The chat can switch sources while the file picker is open, so the target is fixed before it opens.
    const source = sourceRef(data!.source);
    const key = sourceKey(source);
    const shown = data!.assets;
    let files: readonly File[];
    try {
      files = await pickMediaFiles(abort.signal);
    } catch (err) {
      deps.log.error('inspect: file pick failed', err);
      statuses.set(key, { text: `File pick failed: ${sentence(reasonOf(err))}`, tone: 'bad' });
      return;
    }
    if (files.length === 0) return;
    const current = data && sourceKey(data.source) === key ? data.assets : shown;
    const { entries, failures, attempted } = await uploadMediaFiles(files, current.map(asset => asset.name), deps.log, (done, total, failed) => {
      statuses.set(key, { text: `Uploading ${done}/${total}…${failed ? ` (${failed} failed)` : ''}`, tone: 'neutral' });
    });
    const failed = failures.length ? describeFailures(failures) : '';
    if (entries.length === 0) {
      statuses.set(key, {
        text: attempted ? `All ${plural(failures.length, 'upload')} failed. ${failed}` : `${plural(failures.length, 'file')} skipped, all over 50 MB. ${failed}`,
        tone: 'bad',
      });
      return;
    }
    deps.send({ type: 'add_assets', source, entries });
    deps.log.info(`inspect: add ${entries.length} asset(s) to ${key}`);
    const count = plural(entries.length, 'asset');
    statuses.wait(key, failed
      ? { text: `Saving ${count}. ${failures.length} failed: ${failed}`, tone: 'warn', then: { text: `Added ${count}. ${failures.length} failed: ${failed}`, tone: 'warn' } }
      : { text: `Saving ${count}…`, tone: 'neutral' }, `Could not add ${count}`);
  }

  // Tiles are not focusable, so Escape usually arrives with the focus on the body.
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !selecting || rename) return;
    const target = event.target as Node;
    if (root.hidden || deps.view.closest('[hidden]') || (target !== document.body && !deps.view.contains(target))) return;
    event.preventDefault();
    event.stopPropagation();
    setSelecting(false);
  };
  document.addEventListener('keydown', onKey, true);

  return {
    root,
    update(next) { data = next; paint(); },
    settle(source) { statuses.settle(sourceKey(source)); },
    fail(message) {
      const waiting = statuses.fail(message);
      if (!rename?.sent) return waiting;
      renameFailed(message);
      return true;
    },
    reset() {
      // A rename still on its way needs somewhere to report a failure.
      if (rename?.sent && data) statuses.wait(sourceKey(data.source), { text: `Renaming "${rename.oldName}"…`, tone: 'neutral' }, `Could not rename "${rename.oldName}"`);
      endRename();
      clearTimeout(filterTimer);
      query = search.input.value = '';
      selecting = false;
      selected.clear();
      anchor = null;
      data = null;
      visible = [];
      grid.invalidate();
      grid.host.scrollTop = 0;
      paintStatus();
    },
    leave() { if (selecting) setSelecting(false); },
    destroy() {
      document.removeEventListener('keydown', onKey, true);
      abort.abort();
      clearTimeout(filterTimer);
      clearTimeout(renameTimer);
      statuses.destroy();
      stopGestures();
      grid.destroy();
    },
  };
}
