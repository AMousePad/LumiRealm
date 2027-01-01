import type { BackendToFrontend } from '../../types/messages.js';
import { el, emptyState, skeleton, switchField } from '../kit/elements.js';
import { icon } from '../kit/icons.js';
import { dominantScriptLang } from '../browser-translator.js';
import { setModuleScopeLang, translateModuleName } from '../translate-orchestrator.js';
import { subscribeTranslateEnabled } from '../translate-toggle.js';
import { keepFocus, place, uniqueId } from './dom.js';
import { Edits } from './edits.js';
import { describeUnsaved, NO_ANSWER, type Failure } from './failure.js';
import { contributingModules, isInteractive, planToggles, type Attribution, type BlockPlan } from './toggle-plan.js';
import { createRow, type RowContext, type RowView } from './toggle-rows.js';
import { TranslatedText } from './translated-text.js';

export type Definitions = Extract<BackendToFrontend, { type: 'set_toggle_definitions' }>;
type Values = Readonly<Record<string, string | null>>;

export type LocalToggles = NonNullable<Extract<BackendToFrontend, { type: 'set_variables' }>['localToggles']>;

const FAILURE_PREFIX = 'set toggle failed: ';
const NO_LOCAL: LocalToggles = { enabled: false, pinned: [] };
// Local Toggles and its pins are saved, confirmed and resent like toggle values, under keys no toggle can have.
const LOCAL = '\0local';
const PIN = '\0pin:';
const pinKey = (key: string): string => `${PIN}${key.trim()}`;

export interface TogglesActions {
  readonly set: (key: string, value: string) => void;
  readonly setLocal: (enabled: boolean) => void;
  readonly unpin: (key: string) => void;
  readonly onFailure: (failure: Failure) => void;
}

export interface TogglesView {
  readonly root: HTMLElement;
  setDefinitions(definitions: Definitions | null): void;
  setValues(values: Values, local?: LocalToggles): void;
  /** Drops everything that belongs to the previous chat. */
  reset(): void;
  /** Returns whether the message was about a toggle written here in this chat. */
  handleError(message: string): boolean;
  resend(): void;
  destroy(): void;
}

interface SourceView {
  readonly node: HTMLElement;
  readonly name: TranslatedText;
  update(moduleId: string | null, attribution: Attribution): void;
}

function sourceLabel(tag: 'h3' | 'p'): SourceView {
  const text = el('span');
  const glyph = el('span', 'lr-toggle-source-icon');
  const node = el(tag, 'lr-toggle-source', glyph, text);
  node.id = uniqueId('lumirealm-toggle-source');
  const name = new TranslatedText(value => {
    text.textContent = value;
    node.title = `From: ${value}`;
  });
  return {
    node, name,
    update(moduleId, attribution) {
      glyph.replaceChildren(icon(moduleId?.startsWith('character:') ? 'person' : 'module'));
      name.set(nameSource(moduleId, attribution));
    },
  };
}

function nameSource(moduleId: string | null, attribution: Attribution) {
  const entry = Object.values(attribution).find(item => item.moduleId === moduleId);
  return {
    // A module whose toggles were all defined earlier by another one arrives without its name.
    original: entry?.name ?? 'Another module',
    cached: entry?.translatedName,
    request: entry ? () => translateModuleName(entry.moduleId, entry.name) : null,
  };
}

export function createTogglesView({ set, setLocal, unpin, onFailure }: TogglesActions): TogglesView {
  let values: Values = {};
  let local = NO_LOCAL;
  let loaded = false;
  let current: Definitions | null = null;
  let signature = '';
  const edits = new Edits({
    read(key) {
      if (key === LOCAL) return local.enabled ? '1' : '0';
      if (key.startsWith(PIN)) return local.pinned.includes(`toggle_${key.slice(PIN.length)}`) ? '1' : '0';
      const value = values[`toggle_${key}`];
      return typeof value === 'string' ? value : '';
    },
    send(key, value) {
      if (key === LOCAL) setLocal(value === '1');
      else if (key.startsWith(PIN)) unpin(key.slice(PIN.length));
      else set(key, value);
    },
    onUnconfirmed: () => showUnsaved(NO_ANSWER),
    keepsText: isText,
    // The backend stores the trimmed key, so a padded one never reads back as saved.
    confirmable: key => key === key.trim(),
    // An empty local value counts as absent, so the shared one shows through.
    yields: (_key, value) => local.enabled && (value === '' || value === 'null'),
  });

  const rows = new Map<string, { view: RowView; key: string | undefined }>();
  const sources = new Map<string, SourceView>();
  const blocks = new Map<string, { node: HTMLElement; heading: SourceView; list: HTMLElement }>();
  const syncKey = (key: string): void => { for (const row of rows.values()) if (row.key === key) row.view.sync(); };
  const context: RowContext = {
    edits, syncKey,
    isPinned: key => edits.saved(pinKey(key)) === '1',
    unpin(key) {
      edits.write(pinKey(key), '0');
      syncAll();
    },
  };

  const loading = skeleton(4, 'Loading toggles');
  const empty = emptyState('toggle', 'No toggles in this chat', 'Toggles come from modules. Attach a module that has them to this character in Library.');
  const onlyName = el('span');
  const onlySource = new TranslatedText(text => { onlyName.textContent = text; });
  const from = el('span', '', 'From ', onlyName, '. ');
  const hint = el('p', 'lr-muted', from);
  const localSwitch = switchField('Local Toggles', ' ', false, checked => {
    edits.write(LOCAL, checked ? '1' : '0');
    syncLocal();
  });
  const localHint = localSwitch.root.querySelector('small')!;
  localHint.id = uniqueId('lumirealm-local-toggles');
  localSwitch.input.setAttribute('aria-describedby', localHint.id);
  localSwitch.root.classList.add('lr-toggle-row');
  const localRow = el('div', 'lr-list', localSwitch.root);
  const list = el('div', 'lr-stack');
  const root = el('div', 'lr-stack lr-stack-tight', localRow, hint, loading, empty, list);

  function syncLocal(): void {
    const on = edits.saved(LOCAL) === '1';
    localSwitch.input.checked = on;
    localSwitch.input.disabled = !loaded;
    localHint.textContent = on ? 'Changes stay in this chat and are marked with a pin.' : 'Changes apply in every chat.';
    // Without toggles there is nothing to keep local, but a switch that is on must stay reachable.
    localRow.hidden = !current?.toggles.some(isInteractive) && !on;
  }

  function syncAll(): void {
    syncLocal();
    for (const row of rows.values()) row.view.sync();
  }

  function render(plan: readonly BlockPlan[], attribution: Attribution): void {
    const live = new Set<string>();
    const sourceFor = (id: string, moduleId: string | null, tag: 'h3' | 'p'): SourceView => {
      live.add(id);
      const view = sources.get(id) ?? sourceLabel(tag);
      sources.set(id, view);
      view.update(moduleId, attribution);
      return view;
    };
    const several = contributingModules(plan).size > 1;
    const rowFor = (item: BlockPlan['items'][number]): RowView => {
      live.add(item.id);
      const view = rows.get(item.id)?.view ?? createRow(item, context);
      rows.set(item.id, { view, key: isInteractive(item.def) ? item.def.key : undefined });
      view.update(item);
      if ('children' in item) {
        place(view.body!, item.children.map(child => 'def' in child ? rowFor(child).node : sourceFor(child.id, child.source, 'p').node));
      }
      return view;
    };
    place(list, plan.map(block => {
      const heading = sourceFor(block.id, block.moduleId, 'h3');
      const existing = blocks.get(block.id);
      const view = existing ?? { heading, list: el('div', 'lr-list'), node: el('section', 'lr-toggle-block') };
      if (!existing) {
        view.node.append(heading.node, view.list);
        view.node.setAttribute('aria-labelledby', heading.node.id);
        blocks.set(block.id, view);
      }
      heading.node.hidden = !several;
      place(view.list, block.items.map(item => rowFor(item).node));
      return view.node;
    }));
    for (const [id, row] of rows) if (!live.has(id)) { row.view.destroy(); rows.delete(id); }
    for (const [id, source] of sources) if (!live.has(id)) { source.name.stop(); sources.delete(id); blocks.delete(id); }
    from.hidden = several;
  }

  /** Each module is classified from all its own texts, which is more reliable than one short label. */
  function pinLanguages(definitions: Definitions): void {
    const texts = new Map<string, string[]>();
    for (const toggle of definitions.toggles) {
      if (!toggle.moduleId) continue;
      const list = texts.get(toggle.moduleId) ?? [];
      texts.set(toggle.moduleId, list);
      if (toggle.value) list.push(toggle.value);
      if (toggle.type === 'select') list.push(...toggle.options);
    }
    for (const [moduleId, list] of texts) setModuleScopeLang(moduleId, dominantScriptLang(list));
  }

  function setDefinitions(definitions: Definitions | null): void {
    const next = definitions ? JSON.stringify([definitions.toggles, definitions.attribution]) : '';
    if (next === signature) return;
    signature = next;
    current = definitions;
    const toggles = definitions?.toggles ?? [];
    const interactive = toggles.some(isInteractive);
    loading.hidden = definitions !== null;
    empty.hidden = definitions === null || interactive;
    if (definitions) pinLanguages(definitions);
    const attribution = definitions?.attribution ?? {};
    const plan = planToggles(toggles, attribution);
    edits.paused = true;
    try { keepFocus(root, () => render(plan, attribution)); } finally { edits.paused = false; }
    hint.hidden = !interactive || from.hidden;
    if (plan[0]) onlySource.set(nameSource(plan[0].moduleId, attribution));
    syncAll();
  }

  hint.hidden = true;
  empty.hidden = true;
  syncLocal();
  const unsubscribe = subscribeTranslateEnabled(() => {
    for (const row of rows.values()) row.view.retranslate();
    for (const source of sources.values()) source.name.refresh();
    onlySource.refresh();
  });

  function definitionOf(key: string) {
    return current?.toggles.find(toggle => toggle.key === key && isInteractive(toggle));
  }

  function isText(key: string): boolean {
    const type = definitionOf(key)?.type;
    return type === 'text' || type === 'textarea';
  }

  function nameOf(key: string): string {
    if (key === LOCAL) return 'Local Toggles';
    if (key.startsWith(PIN)) return `Unpin ${nameOf(key.slice(PIN.length))}`;
    return definitionOf(key)?.value ?? key;
  }

  function showUnsaved(cause: string): void {
    syncAll();
    onFailure(describeUnsaved(edits, cause, nameOf,
      key => isText(key) ? 'field' : key === LOCAL || key.startsWith(PIN) || definitionOf(key) ? 'reverted' : 'lost'));
  }

  return {
    root,
    setDefinitions,
    setValues(next, nextLocal = NO_LOCAL) {
      values = next;
      local = nextLocal;
      loaded = true;
      edits.settle();
      syncAll();
    },
    reset() {
      values = {};
      local = NO_LOCAL;
      loaded = false;
      edits.clear();
      setDefinitions(null);
    },
    handleError(message) {
      if (!message.startsWith(FAILURE_PREFIX) || edits.sentKeys().length === 0) return false;
      // The message does not say which toggle it is about.
      const pending = edits.pendingKeys();
      for (const key of pending.length ? pending : edits.sentKeys()) edits.fail(key);
      showUnsaved(`${message.slice(FAILURE_PREFIX.length)}.`);
      return true;
    },
    resend: () => edits.resend(),
    destroy() {
      unsubscribe();
      edits.clear();
      onlySource.stop();
      for (const row of rows.values()) row.view.destroy();
      for (const source of sources.values()) source.name.stop();
      root.remove();
    },
  };
}
