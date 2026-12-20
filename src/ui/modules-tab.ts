import type {
  AttachedModuleSummary,
  BackendToFrontend,
  CardSummary,
  FrontendToBackend,
  ModuleSummary,
} from '../types/messages.js';
import type { FrontendLog } from './drawer.js';
import { errMsg } from '../util/coerce.js';
import { getTranslateEnabled, subscribeTranslateEnabled } from './translate-toggle.js';
import { translateModuleName, translateModuleDescription, translateCharacterName, setModuleScopeLang, setCharacterScopeLang } from './translate-orchestrator.js';
import { dominantScriptLang } from './browser-translator.js';
import { createSearchableSelect, type SearchableSelectHandle } from './searchable-select.js';
import { createChipMultiSelect, type ChipMultiSelectHandle } from './chip-multi-select.js';
import { renderDescription } from '../realm/markdown.js';
import { sendImportText } from './import-text-upload.js';
import * as tus from 'tus-js-client';
import { pickNativeFile } from './native-file-picker.js';
import { currentTask, startTask, finishTask, subscribeTask, setButtonBusy } from './busy.js';
import { newUuid } from '../util/uuid.js';

type ConnectionWire = Extract<BackendToFrontend, { type: 'connections_list_pushed' }>['connections'][number];

// Mounts into a host element provided by ui/sidebar.ts.

const UPLOAD_ENDPOINT = '/api/v1/spindle-uploads';
const UPLOAD_CHUNK_BYTES = 16 * 1024 * 1024;
const EXTENSION_IDENTIFIER = 'lumirealm';
// Server processing (decode + asset upload + world-book creation) can be slow.
const PROCESSING_TIMEOUT_MS = 120_000;

const ACCEPT_EXTENSIONS = ['.risum', '.charx'];

function invalidResumeResponse(error: Error): boolean {
  if (!(error instanceof tus.DetailedError) || error.originalRequest.getMethod() !== 'HEAD') return false;
  const response = error.originalResponse;
  return response?.getStatus() === 200 && ['Upload-Offset', 'Upload-Length'].some(
    header => !/^\d+$/.test(response.getHeader(header) ?? ''),
  );
}

async function forgetUploadResume(upload: tus.Upload): Promise<void> {
  for (const previous of await upload.findPreviousUploads()) {
    if (previous.uploadUrl === upload.url) await upload.options.urlStorage?.removeUpload(previous.urlStorageKey);
  }
}


// Browsers (Chrome especially) throttle background-tab timers heavily, so a
// plain setTimeout fires the abort even though the BE is responding fine.
// Track elapsed only while visible, pause + resume on visibility change.
interface VizTimer {
  remainingMs: number;
  startedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  onFire: () => void;
  cancelled: boolean;
}
const liveVizTimers = new Set<VizTimer>();
function vizStartTimer(t: VizTimer): void {
  t.startedAt = Date.now();
  t.timer = setTimeout(() => {
    t.timer = null;
    if (t.cancelled) return;
    liveVizTimers.delete(t);
    t.onFire();
  }, t.remainingMs);
}
function vizSetTimeout(ms: number, onFire: () => void): VizTimer {
  const t: VizTimer = { remainingMs: ms, startedAt: 0, timer: null, onFire, cancelled: false };
  liveVizTimers.add(t);
  if (typeof document === 'undefined' || document.visibilityState === 'visible') {
    vizStartTimer(t);
  }
  return t;
}
function vizClearTimeout(t: VizTimer): void {
  t.cancelled = true;
  if (t.timer !== null) {
    clearTimeout(t.timer);
    t.timer = null;
  }
  liveVizTimers.delete(t);
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    const visible = document.visibilityState === 'visible';
    for (const t of liveVizTimers) {
      if (t.cancelled) continue;
      if (visible && t.timer === null) {
        vizStartTimer(t);
      } else if (!visible && t.timer !== null) {
        const elapsed = Date.now() - t.startedAt;
        t.remainingMs = Math.max(0, t.remainingMs - elapsed);
        clearTimeout(t.timer);
        t.timer = null;
      }
    }
  });
}

export interface ModulesPanelHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

export interface MountModulesPanelOptions {
  readonly root: HTMLElement;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: FrontendLog;
  /** Optional slot mounted at the top of the Characters section.
   *  Used by the Import tab to inject the cards-panel (Upload card button +
   *  status/progress) inside the Characters dropdown. */
  readonly mountCharactersHeader?: (root: HTMLElement) => {
    readonly handleBackendMessage: (msg: BackendToFrontend) => void;
    readonly destroy: () => void;
  };
  readonly onImportStart?: (label: string, onCancel?: () => boolean | void, totalBytes?: number) => boolean | void;
  readonly onPresetUpgradeStart?: (uploadId: string) => void;
  readonly onImportError?: (message: string) => void;
  readonly onUploadProgress?: (sent: number, total: number) => void;
}

export function mountModulesPanel(opts: MountModulesPanelOptions): ModulesPanelHandle {
  const { sendToBackend, log } = opts;
  log.info('modules-panel: mounting');

  const root = opts.root;
  root.classList.add('lr-modules-drawer');

  let modules: readonly ModuleSummary[] | null = null;
  let globalModuleIds: readonly string[] = [];
  let globalPickerHandle: ChipMultiSelectHandle | null = null;
  let cards: readonly CardSummary[] = [];
  const attachedByCharacter = new Map<string, readonly AttachedModuleSummary[]>();
  let activeTus: tus.Upload | null = null;
  let processingTimer: VizTimer | null = null;
  const expandedCharacters = new Set<string>();
  const expandedModules = new Set<string>();
  let lastError: string | null = null;
  let moduleImportInFlight = false;
  let pendingAction: { id: string; key: string } | null = null;

  function sendModuleAction(message: Extract<FrontendToBackend, { type: 'attach_module' | 'detach_module' | 'delete_module' | 'set_global_modules' }>, label: string, key: string): void {
    if (currentTask()) return;
    const id = newUuid();
    pendingAction = { id, key };
    if (!startTask({ id, kind: 'module', label })) { pendingAction = null; return; }
    try { sendToBackend({ ...message, requestId: id }); }
    catch (error) { pendingAction = null; finishTask(id); setStatus(errMsg(error), true); }
  }

  // Subtab nav (Characters / Modules / Lorebooks). Each subtab is a flat
  // body , no outer `<details>` chrome since the tab itself isolates content.
  type ImportSubTabId = 'characters' | 'modules' | 'presets' | 'lorebooks' | 'regex';
  const SUB_TABS: ReadonlyArray<{ id: ImportSubTabId; label: string; title: string }> = [
    { id: 'characters', label: 'Characters', title: 'Imported Risu cards. Click any row to manage attached modules.' },
    { id: 'modules',    label: 'Modules',    title: 'Module library. Click any row for details / delete.' },
    { id: 'presets',    label: 'Presets',    title: 'Import RisuAI presets (.risup) into Lumiverse Loom presets.' },
    { id: 'lorebooks',  label: 'Lorebooks',  title: 'Standalone lorebook import. Creates an unattached world_book; attach via Lumiverse.' },
    { id: 'regex',      label: 'Regex',      title: 'Standalone Risu regex import. Installs global regex rules grouped under a folder.' },
  ];
  const subnav = document.createElement('div');
  subnav.className = 'lr-subtabs';
  subnav.setAttribute('role', 'tablist');
  root.appendChild(subnav);
  const subnavBtns = new Map<ImportSubTabId, HTMLButtonElement>();
  for (const def of SUB_TABS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lr-subtab';
    btn.textContent = def.label;
    btn.title = def.title;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', 'false');
    btn.addEventListener('click', () => activateSubTab(def.id));
    subnav.appendChild(btn);
    subnavBtns.set(def.id, btn);
  }
  let activeSubTab: ImportSubTabId = 'characters';

  // ---- Characters subtab ---------------------------------------------------
  const charBody = document.createElement('section');
  charBody.className = 'lrm-section-body lrm-tab-body';

  const charDesc = document.createElement('div');
  charDesc.className = 'lrm-section-desc';
  charDesc.textContent =
    'Upload Risu character cards (.charx, .png, .json, .jpg/.jpeg). Delete characters through Lumiverse.';
  charBody.appendChild(charDesc);

  const charHeaderSlot = document.createElement('div');
  charHeaderSlot.className = 'lrm-character-header-slot';
  charBody.appendChild(charHeaderSlot);
  const charHeaderHandle = opts.mountCharactersHeader
    ? opts.mountCharactersHeader(charHeaderSlot)
    : null;

  let charSearchTerm = '';
  const charFilterRow = document.createElement('div');
  charFilterRow.className = 'lrm-list-filter';
  const charSearch = document.createElement('input');
  charSearch.type = 'search';
  charSearch.className = 'lrm-list-search';
  charSearch.placeholder = 'Search characters…';
  charSearch.spellcheck = false;
  charFilterRow.appendChild(charSearch);
  const charFilterCount = document.createElement('span');
  charFilterCount.className = 'lrm-list-filter-count';
  charFilterRow.appendChild(charFilterCount);
  charBody.appendChild(charFilterRow);

  const charList = document.createElement('div');
  charList.className = 'lrm-characters-list';
  charBody.appendChild(charList);

  // ---- Modules subtab ------------------------------------------------------
  const libBody = document.createElement('section');
  libBody.className = 'lrm-section-body lrm-tab-body';

  const libToolbar = document.createElement('div');
  libToolbar.className = 'lrm-toolbar';
  const uploadBtn = document.createElement('button');
  uploadBtn.type = 'button';
  uploadBtn.className = 'lrm-btn lrm-btn-primary';
  uploadBtn.textContent = 'Upload .risum / .charx';
  uploadBtn.title = 'Pick a legacy .risum or CharX module file.';
  libToolbar.appendChild(uploadBtn);
  const refreshBtn = document.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'lrm-btn';
  refreshBtn.textContent = 'Refresh';
  refreshBtn.title = 'Re-fetch the module list.';
  libToolbar.appendChild(refreshBtn);
  libBody.appendChild(libToolbar);
  const moduleStatus = document.createElement('div');
  moduleStatus.className = 'lrm-status';
  moduleStatus.setAttribute('role', 'status');
  libBody.appendChild(moduleStatus);

  let moduleSearchTerm = '';
  const libFilterRow = document.createElement('div');
  libFilterRow.className = 'lrm-list-filter';
  const moduleSearch = document.createElement('input');
  moduleSearch.type = 'search';
  moduleSearch.className = 'lrm-list-search';
  moduleSearch.placeholder = 'Search modules…';
  moduleSearch.spellcheck = false;
  libFilterRow.appendChild(moduleSearch);
  const libFilterCount = document.createElement('span');
  libFilterCount.className = 'lrm-list-filter-count';
  libFilterRow.appendChild(libFilterCount);
  libBody.appendChild(libFilterRow);

  const globalBox = document.createElement('div');
  globalBox.className = 'lrm-globalbox';
  libBody.insertBefore(globalBox, libFilterRow);

  const libList = document.createElement('div');
  libList.className = 'lrm-modules-list';
  libBody.appendChild(libList);

  // ---- Lorebooks subtab ----------------------------------------------------
  const lorebooksBody = document.createElement('section');
  lorebooksBody.className = 'lrm-section-body lrm-tab-body';

  const lbToolbar = document.createElement('div');
  lbToolbar.className = 'lrm-toolbar';
  const lbUploadBtn = document.createElement('button');
  lbUploadBtn.type = 'button';
  lbUploadBtn.className = 'lrm-btn lrm-btn-primary';
  lbUploadBtn.textContent = 'Upload lorebook…';
  lbUploadBtn.title = 'Pick a Risu native or CCSv3 lorebook JSON file.';
  lbToolbar.appendChild(lbUploadBtn);
  lorebooksBody.appendChild(lbToolbar);

  const lbStatus = document.createElement('div');
  lbStatus.className = 'lrm-lorebook-status';
  lorebooksBody.appendChild(lbStatus);

  // ---- Regex subtab --------------------------------------------------------
  const regexBody = document.createElement('section');
  regexBody.className = 'lrm-section-body lrm-tab-body';

  const rxDesc = document.createElement('div');
  rxDesc.className = 'lrm-section-desc';
  rxDesc.textContent =
    'Upload a Risu regex export (.json). Choose Global (applies to every chat) or a character.';
  regexBody.appendChild(rxDesc);

  const rxToolbar = document.createElement('div');
  rxToolbar.className = 'lrm-toolbar';
  const regexTargetSelect = createSearchableSelect({
    className: 'lrm-regex-target',
    placeholder: 'Global (all chats)',
    searchPlaceholder: 'Search characters…',
    emptyMessage: 'No characters',
    items: [{ value: '', label: 'Global (all chats)' }],
    value: '',
    onChange: () => { /* read on upload */ },
  });
  rxToolbar.appendChild(regexTargetSelect.root);
  const rxUploadBtn = document.createElement('button');
  rxUploadBtn.type = 'button';
  rxUploadBtn.className = 'lrm-btn lrm-btn-primary';
  rxUploadBtn.textContent = 'Upload regex…';
  rxUploadBtn.title = 'Pick a Risu regex export JSON file.';
  rxToolbar.appendChild(rxUploadBtn);
  regexBody.appendChild(rxToolbar);

  const rxStatus = document.createElement('div');
  rxStatus.className = 'lrm-lorebook-status';
  regexBody.appendChild(rxStatus);

  // ---- Presets subtab ------------------------------------------------------
  const presetsBody = document.createElement('section');
  presetsBody.className = 'lrm-section-body lrm-tab-body';

  const presetDesc = document.createElement('div');
  presetDesc.className = 'lrm-section-desc';
  presetDesc.textContent =
    'Import RisuAI prompt presets (.risup, .risupreset, or .json). Presets are converted into native Lumiverse Loom presets with prompt blocks, categories, custom variables, sampler overrides, and embedded regex rules.';
  presetsBody.appendChild(presetDesc);

  const presetToolbar = document.createElement('div');
  presetToolbar.className = 'lrm-toolbar';
  const presetUploadBtn = document.createElement('button');
  presetUploadBtn.type = 'button';
  presetUploadBtn.className = 'lrm-btn lrm-btn-primary';
  presetUploadBtn.textContent = 'Upload preset (.risup)…';
  presetUploadBtn.title = 'Pick a RisuAI preset (.risup, .risupreset, or .json) file to import into Lumiverse Loom presets.';
  presetToolbar.appendChild(presetUploadBtn);
  presetsBody.appendChild(presetToolbar);

  // Opt-in label translation. Risu presets are usually authored in the card's
  // own language, so the labels a Loom category renders are translated at
  // import through a connection profile the user picks here. Keys, stored
  // option values and block content are never touched.
  let presetConnections: readonly ConnectionWire[] | null = null;
  let presetConnectionId: string | null = null;
  const presetLabelRow = document.createElement('div');
  presetLabelRow.className = 'lrm-preset-labels';
  const presetTranslateCheck = document.createElement('input');
  presetTranslateCheck.type = 'checkbox';
  presetTranslateCheck.className = 'lrm-preset-translate-check';
  presetTranslateCheck.id = 'lr-preset-translate-labels';
  const presetTranslateText = document.createElement('label');
  presetTranslateText.className = 'lrm-preset-translate-text';
  presetTranslateText.htmlFor = presetTranslateCheck.id;
  presetTranslateText.textContent = 'Translate?';
  presetTranslateText.title =
    'Translate this preset toggle group, variable and option labels into English. Variables, option values and prompt content are kept as imported.';
  presetLabelRow.appendChild(presetTranslateCheck);
  presetLabelRow.appendChild(presetTranslateText);
  presetsBody.appendChild(presetLabelRow);

  const presetConnectionSelect = createSearchableSelect({
    className: 'lrm-preset-connection',
    placeholder: 'Loading connections…',
    searchPlaceholder: 'Search connections…',
    emptyMessage: 'No connections. Set one up in Lumi.',
    items: [],
    value: null,
    onChange: (value) => { presetConnectionId = value; },
  });
  presetsBody.appendChild(presetConnectionSelect.root);

  const presetStatus = document.createElement('div');
  presetStatus.className = 'lrm-lorebook-status';
  presetsBody.appendChild(presetStatus);

  const presetUpgradeList = document.createElement('div');
  presetUpgradeList.className = 'lrm-preset-list';
  presetsBody.appendChild(presetUpgradeList);
  let risuPresets: readonly import('../types/messages.js').RisuPresetSummary[] = [];
  let hostSupportsOwnedPresets = false;

  // ---- Subtab activation ---------------------------------------------------
  const panelsHost = document.createElement('div');
  panelsHost.className = 'lr-subtab-panels';
  panelsHost.appendChild(charBody);
  panelsHost.appendChild(libBody);
  panelsHost.appendChild(presetsBody);
  panelsHost.appendChild(lorebooksBody);
  panelsHost.appendChild(regexBody);
  root.appendChild(panelsHost);

  function activateSubTab(id: ImportSubTabId): void {
    activeSubTab = id;
    for (const [k, btn] of subnavBtns) {
      const sel = k === id;
      btn.classList.toggle('lr-subtab-active', sel);
      btn.setAttribute('aria-selected', sel ? 'true' : 'false');
    }
    charBody.hidden = id !== 'characters';
    libBody.hidden = id !== 'modules';
    presetsBody.hidden = id !== 'presets';
    lorebooksBody.hidden = id !== 'lorebooks';
    regexBody.hidden = id !== 'regex';
    // The Presets panel owns its own copy of the profile list; asking only when
    // the tab is opened keeps the import panel from polling the host on mount.
    if (id === 'presets') {
      if (presetConnections === null) sendToBackend({ type: 'request_connections_list' });
      sendToBackend({ type: 'request_risu_presets' });
    }
  }
  activateSubTab(activeSubTab);

  function setStatus(message: string | null, isError = false): void {
    moduleStatus.textContent = message ?? '';
    moduleStatus.classList.toggle('lrm-status-error', isError);
  }

  // Chips + an add dropdown. Mirrors the per-character attach control rather
  // than introducing a second idiom for "pick a module".
  // Its own handle, NOT attachSelectHandles: that array is owned by
  // renderCharacterList, which destroys every entry on each pass and would kill
  // this dropdown before the user could open it.
  function renderGlobalBox(): void {
    if (globalPickerHandle) {
      globalPickerHandle.destroy();
      globalPickerHandle = null;
    }
    globalBox.replaceChildren();
    if (modules === null) return;

    const head = document.createElement('div');
    head.className = 'lrm-globalbox-head';
    const title = document.createElement('span');
    title.className = 'lrm-globalbox-title';
    title.textContent = 'Global modules';
    head.appendChild(title);
    const hint = document.createElement('span');
    hint.className = 'lrm-globalbox-hint';
    hint.textContent = 'Applied to all LumiRealm characters.';
    head.appendChild(hint);
    globalBox.appendChild(head);

    const picker = createChipMultiSelect({
      items: modules.slice().sort((a, b) => b.uploaded_at - a.uploaded_at).map((m) => {
        const display = pickModuleDisplayName(m) || m.id;
        const aliases: string[] = [];
        if (m.name && m.name !== display) aliases.push(m.name);
        if (m.translatedName && m.translatedName !== display) aliases.push(m.translatedName);
        return {
          value: m.id,
          label: display,
          ...(m.translatedName && m.name && m.translatedName !== m.name
            ? { secondary: m.name }
            : {}),
          ...(aliases.length > 0 ? { searchTerms: aliases } : {}),
        };
      }),
      selectedValues: globalModuleIds,
      placeholder: `Search global modules… (${modules.length})`,
      searchPlaceholder: 'Search modules…',
      emptySearchMessage: 'No matching modules',
      emptySelectionMessage: 'None',
      showBulkActions: false,
      collapsedChipLimit: 8,
      onChange: sendGlobalModules,
    });
    globalPickerHandle = picker;
    picker.setDisabled(currentTask() !== null);
    head.classList.toggle('lr-busy', pendingAction?.key === 'global');
    globalBox.appendChild(picker.root);
  }

  function sendGlobalModules(next: readonly string[]): void {
    log.info(`modules-panel: set_global_modules count=${next.length}`);
    sendModuleAction({ type: 'set_global_modules', moduleIds: next }, 'Updating global modules', 'global');
  }

  function renderModuleList(): void {
    renderGlobalBox();
    libList.replaceChildren();
    if (modules === null) {
      libFilterCount.textContent = '';
      const loading = document.createElement('div');
      loading.className = 'lrm-empty';
      loading.textContent = 'Loading…';
      libList.appendChild(loading);
      return;
    }
    if (modules.length === 0) {
      libFilterCount.textContent = '';
      const empty = document.createElement('div');
      empty.className = 'lrm-empty';
      empty.textContent = 'No modules uploaded yet.';
      libList.appendChild(empty);
      return;
    }
    const filtered = moduleSearchTerm.trim().length === 0
      ? modules.slice()
      : modules.filter((m) => matchesSearch(moduleSearchTerm, m.name, m.translatedName, m.id, m.filename));
    libFilterCount.textContent = moduleSearchTerm.trim().length > 0
      ? `${filtered.length} of ${modules.length}`
      : '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'lrm-empty';
      empty.textContent = `No matches for "${moduleSearchTerm}".`;
      libList.appendChild(empty);
      return;
    }
    for (const m of filtered) {
      libList.appendChild(renderModuleRow(m));
    }
  }

  function pickModuleDisplayName(m: ModuleSummary): string {
    if (getTranslateEnabled() && m.translatedName) return m.translatedName;
    return m.name;
  }
  function pickModuleDisplayDescription(m: ModuleSummary): string {
    if (getTranslateEnabled() && m.translatedDescription) return m.translatedDescription;
    return m.description;
  }
  function pickAttachedDisplayName(a: AttachedModuleSummary): string {
    if (getTranslateEnabled() && a.translatedName) return a.translatedName;
    return a.name;
  }

  function renderModuleRow(m: ModuleSummary): HTMLDetailsElement {
    const det = document.createElement('details');
    det.className = 'lrm-module';
    det.open = expandedModules.has(m.id);
    det.addEventListener('toggle', () => {
      if (det.open) expandedModules.add(m.id);
      else expandedModules.delete(m.id);
    });

    const sum = document.createElement('summary');
    sum.className = 'lrm-module-summary';
    const nameEl = document.createElement('span');
    nameEl.className = 'lrm-module-name';
    const displayName = pickModuleDisplayName(m);
    nameEl.textContent = displayName || '(unnamed)';
    nameEl.title = `${m.name}\nid: ${m.id}\nfilename: ${m.filename}`;
    sum.appendChild(nameEl);
    if (getTranslateEnabled() && !m.translatedName && m.name) {
      void translateModuleName(m.id, m.name).then((tx) => {
        if (tx && tx !== m.name && nameEl.isConnected) {
          nameEl.textContent = tx;
        }
      });
    }
    const attachedTo = countAttachments(m.id);
    if (attachedTo > 0) {
      const badge = document.createElement('span');
      badge.className = 'lrm-module-attached-badge';
      badge.textContent = `${attachedTo} attached`;
      sum.appendChild(badge);
    }
    det.appendChild(sum);

    const body = document.createElement('div');
    body.className = 'lrm-module-body';

    const sub = document.createElement('div');
    sub.className = 'lrm-module-sub';
    const parts: string[] = [];
    if (m.lorebook_count > 0) parts.push(`${m.lorebook_count} lore`);
    if (m.regex_count > 0) parts.push(`${m.regex_count} regex`);
    if (m.trigger_count > 0) parts.push(`${m.trigger_count} trigger`);
    if (m.asset_count > 0) parts.push(`${m.asset_count} asset`);
    sub.textContent = parts.join(' · ') || '(empty)';
    body.appendChild(sub);

    if (m.description) {
      const desc = document.createElement('div');
      desc.className = 'lrm-module-desc';
      const setDesc = (text: string): void => {
        desc.replaceChildren(renderDescription(text));
      };
      setDesc(pickModuleDisplayDescription(m) || m.description);
      body.appendChild(desc);
      if (getTranslateEnabled() && !m.translatedDescription) {
        void translateModuleDescription(m.id, m.description).then((tx) => {
          if (tx && tx !== m.description && desc.isConnected) {
            setDesc(tx);
          }
        });
      }
    }

    const actions = document.createElement('div');
    actions.className = 'lrm-module-actions';
    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'lrm-btn';
    exportBtn.textContent = 'Export';
    exportBtn.disabled = currentTask() !== null;
    exportBtn.title = `Download "${displayName}" as a .lumirealm.module.charx archive.`;
    exportBtn.addEventListener('click', () => {
      log.info(`modules-panel: export_module id=${m.id}`);
      sendToBackend({ type: 'export_module', moduleId: m.id });
    });
    actions.appendChild(exportBtn);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'lrm-btn lrm-btn-danger';
    del.textContent = 'Delete';
    setButtonBusy(del, pendingAction?.key === `delete:${m.id}` ? 'Deleting…' : 'Delete', pendingAction?.key === `delete:${m.id}`, currentTask() !== null);
    del.title = `Remove "${displayName}" and detach from all characters.`;
    del.addEventListener('click', () => {
      if (!window.confirm(`Delete module "${displayName}"?`)) return;
      log.info(`modules-panel: delete_module id=${m.id}`);
      sendModuleAction({ type: 'delete_module', moduleId: m.id }, 'Deleting module', `delete:${m.id}`);
    });
    actions.appendChild(del);
    body.appendChild(actions);
    det.appendChild(body);

    return det;
  }

  function countAttachments(moduleId: string): number {
    let n = 0;
    for (const list of attachedByCharacter.values()) {
      if (list.some((a) => a.id === moduleId)) n += 1;
    }
    return n;
  }

  const attachSelectHandles: SearchableSelectHandle[] = [];
  function destroyAttachSelects(): void {
    for (const h of attachSelectHandles) h.destroy();
    attachSelectHandles.length = 0;
  }

  function matchesSearch(term: string, ...parts: ReadonlyArray<string | undefined | null>): boolean {
    const q = term.trim().toLocaleLowerCase();
    if (q.length === 0) return true;
    for (const p of parts) {
      if (p && p.toLocaleLowerCase().includes(q)) return true;
    }
    return false;
  }

  function renderCharacterList(): void {
    destroyAttachSelects();
    charList.replaceChildren();
    if (cards.length === 0) {
      charFilterCount.textContent = '';
      const empty = document.createElement('div');
      empty.className = 'lrm-empty';
      empty.textContent = 'No Risu cards imported yet.';
      charList.appendChild(empty);
      return;
    }
    const filtered = charSearchTerm.trim().length === 0
      ? cards.slice()
      : cards.filter((c) => matchesSearch(charSearchTerm, c.character_name, c.translated_character_name, c.character_id));
    charFilterCount.textContent = charSearchTerm.trim().length > 0
      ? `${filtered.length} of ${cards.length}`
      : '';
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'lrm-empty';
      empty.textContent = `No matches for "${charSearchTerm}".`;
      charList.appendChild(empty);
      return;
    }
    for (const c of filtered) {
      charList.appendChild(renderCharacterRow(c));
    }
  }

  function renderCharacterRow(card: CardSummary): HTMLDetailsElement {
    const det = document.createElement('details');
    det.className = 'lrm-character';
    det.open = expandedCharacters.has(card.character_id);
    det.addEventListener('toggle', () => {
      if (det.open) expandedCharacters.add(card.character_id);
      else expandedCharacters.delete(card.character_id);
    });

    const summary = document.createElement('summary');
    summary.className = 'lrm-character-summary';
    const summaryName = document.createElement('span');
    summaryName.className = 'lrm-character-name';
    const original = card.character_name ?? '(character missing)';
    const useTranslated = getTranslateEnabled() && card.translated_character_name;
    summaryName.textContent = useTranslated ? card.translated_character_name! : original;
    if (useTranslated) summaryName.title = original;
    summary.appendChild(summaryName);
    if (getTranslateEnabled() && !card.translated_character_name && card.character_name) {
      setCharacterScopeLang(card.character_id, dominantScriptLang([card.character_name]));
      void translateCharacterName(card.character_id, card.character_name).then((tx) => {
        if (tx && tx !== card.character_name && summaryName.isConnected) {
          summaryName.textContent = tx;
          summaryName.title = card.character_name ?? '';
        }
      });
    }
    const attachedList = attachedByCharacter.get(card.character_id) ?? [];
    const summaryCount = document.createElement('span');
    summaryCount.className = 'lrm-character-count';
    summaryCount.textContent =
      attachedList.length === 0
        ? 'manage modules'
        : `manage modules · ${attachedList.length} attached`;
    summaryCount.title = 'Open to attach or detach modules for this character.';
    summary.appendChild(summaryCount);
    det.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'lrm-character-body';

    const charActions = document.createElement('div');
    charActions.className = 'lrm-module-actions';
    const exportCharBtn = document.createElement('button');
    exportCharBtn.type = 'button';
    exportCharBtn.className = 'lrm-btn';
    exportCharBtn.textContent = 'Export card';
    exportCharBtn.disabled = currentTask() !== null;
    exportCharBtn.title =
      `Download "${original}" as a .lumirealm.charx archive. Attached modules are not included.`;
    exportCharBtn.addEventListener('click', () => {
      log.info(`modules-panel: export_character id=${card.character_id}`);
      sendToBackend({ type: 'export_character', characterId: card.character_id });
    });
    charActions.appendChild(exportCharBtn);
    body.appendChild(charActions);

    if (attachedList.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'lrm-character-empty';
      empty.textContent = 'No modules attached to this character.';
      body.appendChild(empty);
    } else {
      const ul = document.createElement('ul');
      ul.className = 'lrm-attached-list';
      for (const a of attachedList) {
        const li = document.createElement('li');
        li.className = 'lrm-attached-row';
        const label = document.createElement('span');
        label.className = 'lrm-attached-name';
        const displayAttached = pickAttachedDisplayName(a);
        label.textContent = displayAttached || a.id;
        li.appendChild(label);
        if (getTranslateEnabled() && !a.translatedName && a.name) {
          void translateModuleName(a.id, a.name).then((tx) => {
            if (tx && tx !== a.name && label.isConnected) {
              label.textContent = tx;
            }
          });
        }
        const detach = document.createElement('button');
        detach.type = 'button';
        detach.className = 'lrm-btn-mini lrm-btn-danger';
        detach.textContent = 'Detach';
        const detachKey = `detach:${card.character_id}:${a.id}`;
        setButtonBusy(detach, pendingAction?.key === detachKey ? 'Removing…' : 'Detach', pendingAction?.key === detachKey, currentTask() !== null);
        detach.title = `Detach "${displayAttached || a.name}" from this character.`;
        detach.addEventListener('click', () => {
          log.info(`modules-panel: detach_module char=${card.character_id} module=${a.id}`);
          sendModuleAction({
            type: 'detach_module',
            characterId: card.character_id,
            moduleId: a.id,
          }, 'Removing module', detachKey);
        });
        li.appendChild(detach);
        ul.appendChild(li);
      }
      body.appendChild(ul);
    }

    // Newest upload first. Alphabetical buried the module you just added at
    // whatever letter its name happens to start with.
    const attachable = (modules ?? [])
      .filter((m) => !attachedList.some((a) => a.id === m.id))
      .slice()
      .sort((a, b) => b.uploaded_at - a.uploaded_at);
    if (attachable.length > 0) {
      const attachWrap = document.createElement('div');
      attachWrap.className = 'lrm-attach-wrap';
      const label = document.createElement('label');
      label.className = 'lrm-attach-label';
      label.textContent = 'Attach module:';
      const selectId = `lrm-attach-select-${card.character_id}`;
      label.htmlFor = selectId;
      attachWrap.appendChild(label);

      for (const m of attachable) {
        if (getTranslateEnabled() && !m.translatedName && m.name) {
          void translateModuleName(m.id, m.name);
        }
      }

      const attachBtn = document.createElement('button');
      attachBtn.type = 'button';
      attachBtn.className = 'lrm-btn-mini lrm-btn-primary';
      attachBtn.textContent = 'Attach';
      attachBtn.title = 'Attach the selected module.';
      attachBtn.disabled = true;
      setButtonBusy(attachBtn, pendingAction?.key === `attach:${card.character_id}` ? 'Attaching…' : 'Attach', pendingAction?.key === `attach:${card.character_id}`, true);

      const ss = createSearchableSelect({
        id: selectId,
        className: 'lrm-attach-trigger',
        placeholder: `Select a module… (${attachable.length})`,
        searchPlaceholder: 'Search modules…',
        emptyMessage: 'No matching modules',
        items: attachable.map((m) => {
          const display = pickModuleDisplayName(m) || m.id;
          const aliases: string[] = [];
          if (m.name && m.name !== display) aliases.push(m.name);
          if (m.translatedName && m.translatedName !== display) aliases.push(m.translatedName);
          return {
            value: m.id,
            label: display,
            ...(m.translatedName && m.name && m.translatedName !== m.name
              ? { secondary: m.name }
              : {}),
            ...(aliases.length > 0 ? { searchTerms: aliases } : {}),
          };
        }),
        onChange(selected) {
          attachBtn.disabled = selected === null || currentTask() !== null;
        },
      });
      attachSelectHandles.push(ss);
      ss.setDisabled(currentTask() !== null);
      attachWrap.appendChild(ss.root);

      attachBtn.addEventListener('click', () => {
        const moduleId = ss.getValue();
        if (!moduleId) return;
        log.info(`modules-panel: attach_module char=${card.character_id} module=${moduleId}`);
        sendModuleAction({
          type: 'attach_module',
          characterId: card.character_id,
          moduleId,
        }, 'Attaching module', `attach:${card.character_id}`);
      });
      attachWrap.appendChild(attachBtn);
      body.appendChild(attachWrap);
    } else if ((modules ?? []).length > 0) {
      const all = document.createElement('div');
      all.className = 'lrm-character-empty';
      all.textContent = 'Every available module is already attached.';
      body.appendChild(all);
    }

    det.appendChild(body);
    return det;
  }

  function render(): void {
    populateRegexTarget();
    renderModuleList();
    renderCharacterList();
    if (lastError) setStatus(lastError, true);
  }

  const unsubTranslate = subscribeTranslateEnabled(() => render());

  let charSearchTimer: number | undefined;
  charSearch.addEventListener('input', () => {
    if (charSearchTimer !== undefined) window.clearTimeout(charSearchTimer);
    charSearchTimer = window.setTimeout(() => {
      charSearchTerm = charSearch.value;
      renderCharacterList();
    }, 80);
  });

  let moduleSearchTimer: number | undefined;
  moduleSearch.addEventListener('input', () => {
    if (moduleSearchTimer !== undefined) window.clearTimeout(moduleSearchTimer);
    moduleSearchTimer = window.setTimeout(() => {
      moduleSearchTerm = moduleSearch.value;
      renderModuleList();
    }, 80);
  });

  uploadBtn.addEventListener('click', () => { void onUploadClicked(); });
  refreshBtn.addEventListener('click', () => {
    log.info('modules-panel: refresh clicked');
    sendToBackend({ type: 'request_modules' });
  });

  // Standalone preset import (.risup / .risupreset / .json)
  let presetImportInFlight = false;
  let pendingUpgrade: string | null = null;
  presetUploadBtn.addEventListener('click', () => { void onPresetUploadClicked(); });
  presetTranslateCheck.addEventListener('change', () => { renderPresetLabelControls(); });

  // The first connection is the host default, so an untouched select still
  // names a profile instead of silently sending the import without a target.
  function renderPresetLabelControls(): void {
    const list = presetConnections ?? [];
    presetConnectionSelect.setItems(list.map((c) => ({
      value: c.id,
      label: c.name,
      ...(c.model ? { secondary: c.model } : {}),
    })));
    if (presetConnectionId === null || !list.some((c) => c.id === presetConnectionId)) {
      presetConnectionId = (list.find((c) => c.is_default) ?? list[0])?.id ?? null;
    }
    presetConnectionSelect.setValue(presetConnectionId);
    const ready = list.length > 0;
    if (!ready) presetTranslateCheck.checked = false;
    presetTranslateCheck.disabled = !ready;
    presetConnectionSelect.setDisabled(!ready || !presetTranslateCheck.checked);
  }
  renderPresetLabelControls();

  function renderRisuPresetsList(): void {
    presetUpgradeList.replaceChildren();
    const legacy = risuPresets.filter((p) => p.mode !== 'owned-verbatim');
    if (legacy.length === 0 || !hostSupportsOwnedPresets) return;
    for (const preset of legacy) {
      const row = document.createElement('div');
      row.className = 'lrm-toolbar';
      const label = document.createElement('span');
      label.textContent = `${preset.name} (legacy)`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lrm-btn';
      btn.textContent = 'Upgrade from .risup…';
      btn.title = 'Upgrade this preset in place using its original .risup file while preserving toggles, bindings, and edits.';
      btn.disabled = presetImportInFlight;
      btn.addEventListener('click', () => { void uploadPresetFile(preset.id); });
      row.appendChild(label);
      row.appendChild(btn);
      presetUpgradeList.appendChild(row);
    }
  }

  async function onPresetUploadClicked(): Promise<void> {
    await uploadPresetFile(undefined);
  }

  async function uploadPresetFile(upgradePresetId: string | undefined): Promise<void> {
    if (presetImportInFlight || currentTask()) return;
    let file: File | null = null;
    try {
      file = await pickNativeFile(['.risup', '.risupreset', '.json']);
    } catch (err) {
      setPresetStatus(`File pick failed: ${errMsg(err)}`, true);
      return;
    }
    if (!file) return;

    presetImportInFlight = true;
    presetUploadBtn.disabled = true;
    renderRisuPresetsList();
    const fileName = file.name;
    const totalBytes = file.size;
    setPresetStatus(`Uploading "${fileName}" (${(totalBytes / 1024).toFixed(1)} KB)…`, false);

    let cancelled = false;
    const accepted = opts.onImportStart?.(fileName, () => {
      cancelled = true;
      if (activeTus) { void activeTus.abort(true).catch(() => {}); activeTus = null; }
      presetImportInFlight = false;
      presetUploadBtn.disabled = false;
      renderRisuPresetsList();
      setPresetStatus('Import cancelled', false);
    }, totalBytes);
    if (accepted === false) { presetImportInFlight = false; updateBusyControls(); renderRisuPresetsList(); return; }

    const upload = new tus.Upload(file, {
      endpoint: UPLOAD_ENDPOINT,
      chunkSize: UPLOAD_CHUNK_BYTES,
      retryDelays: [0, 1000, 3000, 5000, 10000],
      removeFingerprintOnSuccess: true,
      metadata: {
        filename: fileName,
        extension: EXTENSION_IDENTIFIER,
      },
      onError: (err) => {
        activeTus = null;
        if (cancelled) return;
        presetImportInFlight = false;
        presetUploadBtn.disabled = false;
        renderRisuPresetsList();
        setPresetStatus(`Upload failed: ${errMsg(err)}`, true);
        opts.onImportError?.(`Upload failed: ${errMsg(err)}`);
      },
      onProgress: (bytesSent, bytesTotal) => {
        opts.onUploadProgress?.(bytesSent, bytesTotal);
      },
      onSuccess: () => {
        activeTus = null;
        if (cancelled) return;
        const uploadId = upload.url?.split('/').pop();
        if (!uploadId) {
          presetImportInFlight = false;
          presetUploadBtn.disabled = false;
          renderRisuPresetsList();
          setPresetStatus('Could not read upload ID from endpoint', true);
          opts.onImportError?.('Could not read upload ID from endpoint');
          return;
        }
        if (upgradePresetId !== undefined) {
          pendingUpgrade = uploadId;
          opts.onPresetUpgradeStart?.(uploadId);
          setPresetStatus(`Upgrading preset from "${fileName}"…`, false);
          sendToBackend({
            type: 'upgrade_preset_from_upload',
            presetId: upgradePresetId,
            uploadId,
            fileName,
          });
          return;
        }
        const labelTranslation = presetTranslateCheck.checked && presetConnectionId !== null
          ? { connectionId: presetConnectionId }
          : null;
        setPresetStatus(
          labelTranslation === null
            ? `Processing "${fileName}" on server…`
            : `Processing "${fileName}" on server (translating labels)…`,
          false,
        );
        sendToBackend({
          type: 'import_card_from_upload',
          uploadId,
          fileName,
          ...(labelTranslation !== null ? { presetLabelTranslation: labelTranslation } : {}),
        });
      },
    });

    activeTus = upload;
    upload.start();
  }

  function setPresetStatus(msg: string, isError: boolean): void {
    presetStatus.textContent = msg;
    presetStatus.classList.toggle('lrm-status-error', isError);
  }

  // Standalone lorebook import. Large files upload via tus (sendImportText)
  // so they survive the 4MB single-frame WS cap.
  let lorebookImportInFlight = false;
  lbUploadBtn.addEventListener('click', () => { void onLorebookUploadClicked(); });

  async function onLorebookUploadClicked(): Promise<void> {
    if (lorebookImportInFlight || currentTask()) return;
    let file: File | null;
    try {
      file = await pickLorebookFile();
    } catch (err) {
      setLorebookStatus(`File pick failed: ${errMsg(err)}`, true);
      return;
    }
    if (!file) return;
    let text: string;
    try {
      text = await file.text();
    } catch (err) {
      setLorebookStatus(`Read failed: ${errMsg(err)}`, true);
      return;
    }
    if (currentTask()) return;
    lorebookImportInFlight = true;
    lbUploadBtn.disabled = true;
    setLorebookStatus(`Importing "${file.name}" (${(text.length / 1024).toFixed(1)} KB)…`, false);
    try {
      const sent = await sendImportText(sendToBackend, { kind: 'lorebook', text, filename: file.name, characterId: null });
      log.info(`modules-panel: import_lorebook standalone file=${file.name} bytes=${text.length} viaUpload=${sent.chunked}`);
    } catch (err) {
      lorebookImportInFlight = false;
      lbUploadBtn.disabled = false;
      setLorebookStatus(`Upload failed: ${errMsg(err)}`, true);
    }
  }

  function setLorebookStatus(msg: string, isError: boolean): void {
    lbStatus.textContent = msg;
    lbStatus.classList.toggle('lrm-lorebook-status-error', isError);
    updateBusyControls();
  }

  // Backend parses + translates, the FE POSTs the resulting rows since only the
  // FE carries the session cookie. Large files upload via tus (sendImportText).
  let regexImportInFlight = false;
  rxUploadBtn.addEventListener('click', () => { void onRegexUploadClicked(); });

  // Rebuilds the target dropdown (Global + each character). setItems keeps the
  // prior value if still present, else falls back to Global.
  function populateRegexTarget(): void {
    regexTargetSelect.setItems([
      { value: '', label: 'Global (all chats)' },
      ...cards.map((c) => ({ value: c.character_id, label: c.character_name ?? c.character_id })),
    ]);
    if (regexTargetSelect.getValue() === null) regexTargetSelect.setValue('');
  }

  async function onRegexUploadClicked(): Promise<void> {
    if (regexImportInFlight || currentTask()) return;
    let file: File | null;
    try {
      file = await pickLorebookFile();
    } catch (err) {
      setRegexStatus(`File pick failed: ${errMsg(err)}`, true);
      return;
    }
    if (!file) return;
    let text: string;
    try {
      text = await file.text();
    } catch (err) {
      setRegexStatus(`Read failed: ${errMsg(err)}`, true);
      return;
    }
    if (currentTask()) return;
    const targetId = regexTargetSelect.getValue() || null;
    regexImportInFlight = true;
    rxUploadBtn.disabled = true;
    setRegexStatus(`Importing "${file.name}" (${(text.length / 1024).toFixed(1)} KB)…`, false);
    try {
      const sent = await sendImportText(sendToBackend, { kind: 'regex', text, filename: file.name, characterId: targetId });
      log.info(`modules-panel: import_regex file=${file.name} target=${targetId ?? 'global'} bytes=${text.length} viaUpload=${sent.chunked}`);
    } catch (err) {
      regexImportInFlight = false;
      rxUploadBtn.disabled = false;
      setRegexStatus(`Upload failed: ${errMsg(err)}`, true);
    }
  }

  function setRegexStatus(msg: string, isError: boolean): void {
    rxStatus.textContent = msg;
    rxStatus.classList.toggle('lrm-lorebook-status-error', isError);
    updateBusyControls();
  }

  async function onStandaloneRegexInstall(
    msg: Extract<BackendToFrontend, { type: 'standalone_regex_install' }>,
  ): Promise<void> {
    if (!msg.ok || msg.scripts.length === 0) {
      regexImportInFlight = false;
      rxUploadBtn.disabled = false;
      setRegexStatus(msg.reason ?? 'Import failed.', true);
      return;
    }
    setRegexStatus(`Installing ${msg.scripts.length} rule(s)…`, false);
    try {
      const dropSuffix = msg.dropped > 0 ? `, ${msg.dropped} runtime-only rule(s) dropped` : '';
      const where = msg.characterId
        ? `for "${cards.find((c) => c.character_id === msg.characterId)?.character_name ?? msg.characterId}"`
        : 'global';
      log.info(
        `modules-panel: regex install verified=${msg.scripts.length} target=${msg.characterId ?? 'global'}`,
      );
      setRegexStatus(
        `Installed ${msg.scripts.length} ${where} rule(s) under folder "${msg.folder}"${dropSuffix}.`,
        false,
      );
    } catch (err) {
      log.error('modules-panel: regex install status failed', err);
      setRegexStatus(`Install failed: ${errMsg(err)}`, true);
    } finally {
      regexImportInFlight = false;
      updateBusyControls();
    }
  }

  async function onUploadClicked(): Promise<void> {
    if (uploadBtn.disabled || currentTask()) return;
    log.info('modules-panel: upload clicked');
    let file: File | null = null;
    try {
      file = await pickNativeFile(ACCEPT_EXTENSIONS);
    } catch (err) {
      log.error('modules-panel: file pick failed', err);
      lastError = `File pick failed: ${errMsg(err)}`;
      render();
      return;
    }
    if (!file) {
      log.info('modules-panel: pick dismissed');
      return;
    }

    lastError = null;
    moduleImportInFlight = true;
    const fileName = file.name;
    const totalBytes = file.size;
    setStatus(`Uploading ${fileName}…`);
    uploadBtn.disabled = true;
    log.info(`modules-panel: upload file=${fileName} bytes=${totalBytes}`);

    let cancelled = false;
    let processingUploadId: string | null = null;
    const accepted = opts.onImportStart?.(fileName, () => {
      if (processingUploadId) {
        sendToBackend({ type: 'cancel_module_import', uploadId: processingUploadId });
        setStatus('Cancelling module import…');
        return true;
      }
      cancelled = true;
      setStatus(null);
      clearProcessingTimer();
      if (activeTus) {
        const stopped = activeTus;
        const uploadId = (stopped.url ?? '').split('/').filter(Boolean).pop();
        activeTus = null;
        void stopped.abort(false).then(() => forgetUploadResume(stopped)).catch(err => { log.warn('Module upload abort failed', err); }).finally(() => {
          if (uploadId) sendToBackend({ type: 'cancel_module_import', uploadId, stagedUpload: true });
        });
        if (uploadId) return true;
      }
      moduleImportInFlight = false;
      uploadBtn.disabled = false;
      log.info('modules-panel: upload cancel requested');
    }, totalBytes);
    if (accepted === false) { moduleImportInFlight = false; updateBusyControls(); return; }

    const upload = new tus.Upload(file, {
      endpoint: UPLOAD_ENDPOINT,
      chunkSize: UPLOAD_CHUNK_BYTES,
      retryDelays: [0, 1000, 3000, 5000, 10000],
      onShouldRetry: (error, attempt, options) => !invalidResumeResponse(error) && tus.defaultOptions.onShouldRetry!(error, attempt, options),
      removeFingerprintOnSuccess: true,
      metadata: {
        filename: fileName,
        extension: EXTENSION_IDENTIFIER,
        ...(fileName.toLowerCase().endsWith('.risum')
          ? { spindle_read_mode: 'chunked' }
          : {}),
      },
      onError: async (err) => {
        if (cancelled) return;
        let message = `Upload failed: ${errMsg(err)}`;
        if (invalidResumeResponse(err)) {
          try {
            await forgetUploadResume(upload);
            message = 'The server cannot resume this upload. Select the file again to restart from the beginning.';
          } catch (cleanupError) {
            message += ` Could not clear the saved upload: ${errMsg(cleanupError)}`;
          }
        }
        if (cancelled) return;
        activeTus = null;
        log.error('modules-panel: tus upload failed', err);
        lastError = message;
        moduleImportInFlight = false;
        setStatus(lastError, true);
        opts.onImportError?.(lastError);
        uploadBtn.disabled = false;
      },
      onProgress: (sent, total) => {
        if (cancelled) return;
        const pct = total > 0 ? Math.round((sent / total) * 100) : 0;
        setStatus(`Uploading ${fileName}… (${pct}%)`);
        opts.onUploadProgress?.(sent, total);
      },
      onSuccess: () => {
        if (cancelled) return;
        activeTus = null;
        const uploadId = (upload.url ?? '').split('/').filter(Boolean).pop() ?? '';
        if (!uploadId) {
          lastError = 'Upload finished but no id was returned';
          moduleImportInFlight = false;
          setStatus(lastError, true);
          opts.onImportError?.(lastError);
          uploadBtn.disabled = false;
          return;
        }
        log.info(`modules-panel: upload complete uploadId=${uploadId} — requesting processing`);
        setStatus('Processing on server…');
        processingUploadId = uploadId;
        sendToBackend({ type: 'process_module_from_upload', uploadId, fileName });
        // List refreshes can arrive before attachment refresh and asset processing finish.
        armProcessingTimer();
      },
    });
    activeTus = upload;

    try {
      const prev = await upload.findPreviousUploads();
      if (cancelled) return;
      if (prev[0]) upload.resumeFromPreviousUpload(prev[0]);
    } catch { /* no resumable state, start fresh */ }
    if (!cancelled) upload.start();
  }

  function clearProcessingTimer(): void {
    if (processingTimer) { vizClearTimeout(processingTimer); processingTimer = null; }
  }

  function armProcessingTimer(): void {
    clearProcessingTimer();
    processingTimer = vizSetTimeout(PROCESSING_TIMEOUT_MS, () => {
      processingTimer = null;
      lastError = 'Server did not respond after upload. The module may still be processing.';
      setStatus(lastError, true);
    });
  }

  function finishModuleUpload(): void {
    if (!moduleImportInFlight) return;
    moduleImportInFlight = false;
    clearProcessingTimer();
    uploadBtn.disabled = false;
    setStatus(null);
  }

  function handleBackendMessage(msg: BackendToFrontend): void {
    if (charHeaderHandle) {
      try { charHeaderHandle.handleBackendMessage(msg); } catch (err) { log.warn('characters header handler threw:', err); }
    }
    switch (msg.type) {
      case 'cards_updated': {
        cards = msg.cards;
        // Attachment records live on the character and die with it, so a card
        // that is gone must stop contributing to module attachment counts.
        const liveIds = new Set(msg.cards.map((c) => c.character_id));
        for (const charId of [...attachedByCharacter.keys()]) {
          if (!liveIds.has(charId)) attachedByCharacter.delete(charId);
        }
        render();
        break;
      }
      case 'connections_list_pushed':
        presetConnections = msg.connections;
        renderPresetLabelControls();
        break;
      case 'modules_pushed':
        modules = msg.modules;
        globalModuleIds = msg.global_module_ids ?? [];
        for (const m of modules) {
          setModuleScopeLang(m.id, dominantScriptLang([m.name, m.description]));
        }
        if (msg.attached_by_character) {
          // Full snapshot, not a delta: merging would strand entries for
          // characters that no longer have the module (or no longer exist).
          attachedByCharacter.clear();
          for (const [charId, list] of Object.entries(msg.attached_by_character)) {
            attachedByCharacter.set(charId, list);
          }
        }
        render();
        break;
      case 'attached_modules_pushed':
        attachedByCharacter.set(msg.characterId, msg.attached);
        render();
        break;
      case 'lorebook_import_result':
        // Only consume standalone results , per-character imports are still
        // handled by the viewer's redirect-section button (Phase F removes that).
        if (msg.characterId === null) {
          lorebookImportInFlight = false;
          lbUploadBtn.disabled = false;
          if (msg.ok) {
            const nameSuffix = msg.worldBookName ? ` as "${msg.worldBookName}"` : '';
            const dropSuffix = msg.dropped > 0 ? ` (${msg.dropped} dropped)` : '';
            setLorebookStatus(
              `Imported ${msg.written} entr${msg.written === 1 ? 'y' : 'ies'}${nameSuffix}${dropSuffix}. Attach via Lumiverse to use.`,
              false,
            );
          } else {
            setLorebookStatus(msg.reason ?? 'Import failed.', true);
          }
        }
        break;
      case 'standalone_regex_install':
        void onStandaloneRegexInstall(msg);
        break;
      case 'risu_presets_pushed':
        risuPresets = msg.presets;
        hostSupportsOwnedPresets = msg.hostSupportsOwnedPresets;
        renderRisuPresetsList();
        break;
      case 'preset_upgrade_result':
        if (pendingUpgrade !== msg.uploadId) break;
        pendingUpgrade = null;
        presetImportInFlight = false;
        presetUploadBtn.disabled = false;
        if (msg.ok) {
          const editsNote = msg.preservedUserEdits && msg.preservedUserEdits.length > 0
            ? ` (preserved user edits: ${msg.preservedUserEdits.join(', ')})`
            : '';
          setPresetStatus(`Upgraded "${msg.presetName ?? msg.presetId}" in place${editsNote}`, false);
        } else {
          setPresetStatus(msg.error || 'Preset upgrade failed', true);
        }
        renderRisuPresetsList();
        break;
      case 'import_progress':
        if (presetImportInFlight && pendingUpgrade === null) {
          if (msg.phase === 'done') {
            presetImportInFlight = false;
            presetUploadBtn.disabled = false;
            setPresetStatus(msg.message, false);
            sendToBackend({ type: 'request_risu_presets' });
          } else if (msg.phase === 'error') {
            presetImportInFlight = false;
            presetUploadBtn.disabled = false;
            setPresetStatus(msg.message || msg.error || 'Import failed', true);
          } else {
            setPresetStatus(msg.message, false);
          }
        }
        if (moduleImportInFlight) {
          if (msg.phase === 'done') {
            finishModuleUpload();
          } else if (msg.phase === 'error') {
            moduleImportInFlight = false;
            clearProcessingTimer();
            uploadBtn.disabled = false;
            lastError = msg.error ?? msg.message;
            setStatus(lastError, true);
          } else {
            // Server is alive (asset uploads emit these), push the deadline out.
            armProcessingTimer();
          }
        }
        break;
      case 'error':
        if (lastError === null) {
          lastError = msg.message;
          setStatus(lastError, true);
        }
        break;
      case 'operation_progress':
        if (pendingAction?.id === msg.operationId && (msg.phase === 'done' || msg.phase === 'error')) {
          const id = pendingAction.id;
          pendingAction = null;
          finishTask(id);
          if (msg.phase === 'error') setStatus(msg.error ?? msg.message, true);
          render();
        }
        break;
    }
    updateBusyControls();
  }

  function destroy(): void {
    log.info('modules-panel: destroy');
    unsubBusy();
    if (pendingAction) { const id = pendingAction.id; pendingAction = null; finishTask(id); }
    clearProcessingTimer();
    if (charSearchTimer !== undefined) window.clearTimeout(charSearchTimer);
    if (moduleSearchTimer !== undefined) window.clearTimeout(moduleSearchTimer);
    destroyAttachSelects();
    try { globalPickerHandle?.destroy(); } catch { void 0; }
    globalPickerHandle = null;
    try { regexTargetSelect.destroy(); } catch { void 0; }
    if (charHeaderHandle) {
      try { charHeaderHandle.destroy(); } catch { void 0; }
    }
    try { unsubTranslate(); } catch { void 0; }
    try { root.replaceChildren(); } catch { /* ignore */ }
  }

  sendToBackend({ type: 'get_cards' });
  sendToBackend({ type: 'request_modules' });

  function updateBusyControls(): void {
    const busy = currentTask() !== null;
    setButtonBusy(uploadBtn, moduleImportInFlight ? 'Importing module…' : 'Upload .risum / .charx', moduleImportInFlight, busy || moduleImportInFlight);
    setButtonBusy(presetUploadBtn, presetImportInFlight ? 'Importing preset…' : 'Upload preset (.risup)…', presetImportInFlight, busy || presetImportInFlight);
    setButtonBusy(lbUploadBtn, lorebookImportInFlight ? 'Importing lorebook…' : 'Upload lorebook…', lorebookImportInFlight, busy || lorebookImportInFlight);
    setButtonBusy(rxUploadBtn, regexImportInFlight ? 'Importing regex…' : 'Upload regex…', regexImportInFlight, busy || regexImportInFlight);
  }
  const unsubBusy = subscribeTask(() => { updateBusyControls(); render(); });
  updateBusyControls();
  render();
  log.info('modules-panel: ready');

  return { handleBackendMessage, destroy };
}


function pickLorebookFile(): Promise<File | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.lorebook,application/json';
    input.style.display = 'none';
    document.body.appendChild(input);
    let settled = false;
    const done = (f: File | null, err?: Error): void => {
      if (settled) return;
      settled = true;
      try { document.body.removeChild(input); } catch { /* */ }
      if (err) reject(err);
      else resolve(f);
    };
    input.addEventListener('change', () => {
      const list = input.files;
      done(list && list.length > 0 ? list.item(0) : null);
    });
    input.addEventListener('cancel', () => done(null));
    input.click();
  });
}

