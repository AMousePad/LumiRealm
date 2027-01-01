import type { BackendToFrontend, ViewerSourceRef } from '../../types/messages.js';
import { dominantScriptLang } from '../browser-translator.js';
import { subscribeTask } from '../busy.js';
import { button, el, notice, segments } from '../kit/elements.js';
import type { ImportHooks, Panel, PanelDeps } from '../panel.js';
import { errorOwner, errorText } from '../request-errors.js';
import { setModuleScopeLang } from '../translate-orchestrator.js';
import { subscribeTranslateEnabled } from '../translate-toggle.js';
import { createModuleActions } from './actions.js';
import { mountCharacters } from './characters.js';
import type { LibraryContext, LibraryState, Section } from './context.js';
import { mountImports } from './imports.js';
import { mountModules } from './modules.js';

export interface LibraryOptions extends PanelDeps, ImportHooks {
  readonly onBrowseRealm: () => void;
  readonly onInspect: (source: ViewerSourceRef) => void;
}

const ECHO_MS = 2000;

type SectionId = 'characters' | 'modules' | 'import';

export function mountLibrary(opts: LibraryOptions): Panel {
  const { root: host, sendToBackend, log } = opts;
  const state: LibraryState = { cards: null, modules: null, globalIds: [], attached: new Map() };
  const actions = createModuleActions({
    sendToBackend,
    onStart: clearError,
    onChange: render,
    onError(message, detail) { showError(message); expectEcho(detail); },
  });
  const ctx: LibraryContext = { root: host, sendToBackend, log, state, actions, onInspect: opts.onInspect };

  const errors = el('div', 'lr-library-errors');
  // The backend repeats some failures right away as a generic error that ends with the same detail.
  let echo = { detail: '', until: 0 };
  const openImport = (): void => show('import');
  const imports = mountImports(ctx, opts);
  const sections: Record<SectionId, Section> = {
    characters: mountCharacters(ctx, openImport),
    modules: mountModules(ctx, openImport),
    import: imports,
  };
  const pills = segments<SectionId>('pills', 'Library sections', [
    { id: 'characters', label: 'Characters', title: 'Your imported Risu characters and the modules attached to them.' },
    { id: 'modules', label: 'Modules', title: 'Your module library.' },
    { id: 'import', label: 'Import', title: 'Import a file from this device.' },
  ], show);
  const stack = el('div', 'lr-stack',
    el('div', 'lr-actions',
      button('Browse RisuRealm', opts.onBrowseRealm, { variant: 'primary', icon: 'globe', title: 'Find characters, modules and presets online.' }),
      button('Import file', openImport, { icon: 'upload', title: 'Import a card, module, preset, lorebook or regex file.' })),
    errors, pills.root);
  const entries = Object.entries(sections) as [SectionId, Section][];
  for (const [id, section] of entries) {
    const tab = pills.button(id);
    tab.id = `lr-library-tab-${id}`;
    section.root.id = `lr-library-${id}`;
    section.root.hidden = true;
    section.root.setAttribute('role', 'tabpanel');
    section.root.setAttribute('aria-labelledby', tab.id);
    tab.setAttribute('aria-controls', section.root.id);
    stack.append(section.root);
  }
  host.append(stack);

  let current: SectionId = 'characters';
  const scroll = new Map<SectionId, number>();

  function show(id: SectionId): void {
    scroll.set(current, host.scrollTop);
    current = id;
    pills.select(id);
    for (const [key, section] of entries) section.root.hidden = key !== id;
    host.scrollTop = scroll.get(id) ?? 0;
    if (id === 'import') imports.opened();
  }

  /** The newest error replaces the one before it and stays until it is dismissed. */
  function showError(text: string): void {
    errors.replaceChildren(notice(text, { tone: 'bad', onDismiss: clearError }));
  }

  function clearError(): void { errors.replaceChildren(); }

  function expectEcho(detail: string): void { echo = { detail, until: Date.now() + ECHO_MS }; }

  function render(): void {
    for (const [, section] of entries) section.render();
    pills.setCount('characters', state.cards?.length ?? null);
    pills.setCount('modules', state.modules?.length ?? null);
  }

  function requestLists(): void {
    sendToBackend({ type: 'get_cards' });
    sendToBackend({ type: 'request_modules' });
  }

  const unsubscribeTask = subscribeTask(() => {
    imports.onLockChange();
    render();
  });
  const unsubscribeTranslate = subscribeTranslateEnabled(render);
  show('characters');
  render();
  requestLists();

  return {
    handleBackendMessage(msg: BackendToFrontend) {
      actions.handleBackendMessage(msg);
      imports.handleBackendMessage(msg);
      switch (msg.type) {
        case 'cards_updated': {
          state.cards = msg.cards;
          const known = new Set(msg.cards.map(card => card.character_id));
          for (const id of state.attached.keys()) if (!known.has(id)) state.attached.delete(id);
          break;
        }
        case 'modules_pushed':
          state.modules = msg.modules;
          state.globalIds = msg.global_module_ids ?? [];
          if (msg.attached_by_character) {
            state.attached.clear();
            for (const [id, attached] of Object.entries(msg.attached_by_character)) state.attached.set(id, attached);
          }
          for (const mod of msg.modules) setModuleScopeLang(mod.id, dominantScriptLang([mod.name, mod.description]));
          break;
        case 'attached_modules_pushed':
          state.attached.set(msg.characterId, msg.attached);
          break;
        case 'error':
          if (errorOwner(msg) !== 'library') return;
          log.error(`library: ${msg.request ?? 'backend'} error: ${msg.message}`);
          if (Date.now() > echo.until || !msg.message.endsWith(echo.detail)) showError(errorText(msg));
          return;
        case 'import_progress':
          if (msg.phase === 'error') expectEcho(msg.error ?? msg.message);
          return;
        default:
          return;
      }
      render();
    },
    onReconnect() {
      requestLists();
      if (current === 'import') imports.opened();
    },
    destroy() {
      unsubscribeTask();
      unsubscribeTranslate();
      actions.destroy();
      for (const [, section] of entries) section.destroy();
      host.replaceChildren();
    },
  };
}
