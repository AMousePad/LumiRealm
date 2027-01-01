import type { BackendToFrontend, ViewerData, ViewerSourceRef } from '../../types/messages.js';
import { button, el, emptyState, notice, segments, skeleton } from '../kit/elements.js';
import type { Panel, PanelDeps } from '../panel.js';
import { dominantScriptLang } from '../browser-translator.js';
import { visibleTimeout } from '../visible-timeout.js';
import { errorOwner, errorText, type ErrorMessage } from '../request-errors.js';
import { setCharacterScopeLang, setModuleScopeLang } from '../translate-orchestrator.js';
import { subscribeTranslateEnabled } from '../translate-toggle.js';
import { createAssetsSection } from './assets.js';
import { createDraftStore, DROPPED, NO_REPLY, REPLY_TIMEOUT_MS, type DraftField } from './drafts.js';
import { createLoreSection } from './lore.js';
import { createNotesSection } from './notes.js';
import { createPicker, sourceLabel } from './picker.js';
import { createRegexSection } from './regex.js';
import { sentence, sourceKey, sourceRef, type Library, type Section, type SectionId } from './source.js';
import { createDefaultsSection, createHtmlSection } from './text-sections.js';
import { createTriggersSection } from './triggers.js';

const SECTIONS = [
  { id: 'notes', label: 'Notes' }, { id: 'assets', label: 'Assets' }, { id: 'lore', label: 'Lore' }, { id: 'regex', label: 'Regex' },
  { id: 'triggers', label: 'Triggers' }, { id: 'defaults', label: 'Defaults' }, { id: 'html', label: 'HTML' },
] as const;
const SECTION_OF_FIELD: Readonly<Record<DraftField, SectionId>> = { defaults: 'defaults', html: 'html', trigger: 'triggers' };
const ASSET_REQUESTS: readonly (string | undefined)[] = ['add_assets', 'rename_asset', 'delete_assets'];

export interface InspectPanel extends Panel {
  showSource(source: ViewerSourceRef): void;
}

export interface InspectOptions extends PanelDeps {
  readonly openWorldBookEditor: (worldBookId: string, entryId?: string) => Promise<void>;
}

type State =
  | { readonly kind: 'idle' | 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly data: ViewerData };

function isAvailable(id: SectionId, data: ViewerData): boolean {
  const character = data.source.kind === 'character';
  return id === 'notes' ? character && Boolean(data.creatorNotes?.trim())
    : id === 'regex' ? !character
    : id === 'defaults' ? character
    : true;
}

export function mountInspect(opts: InspectOptions): InspectPanel {
  const { root, sendToBackend: send, log } = opts;
  const library: Library = { cards: null, modules: null, attached: new Map() };
  let selected: ViewerSourceRef | null = null;
  let state: State = { kind: 'idle' };
  let section: SectionId = 'notes';
  let refetchWhenLoaded = false;
  let refreshError: string | null = null;
  let stopWaiting = (): void => {};
  /** When the newest data held per source was read, because overlapping replies can arrive out of order. */
  const newest = new Map<string, number>();
  let chosenByHand = false;
  let chat: { readonly chatId: string | null; readonly characterId: string | null } | null = null;
  let followPending = false;

  const drafts = createDraftStore(render);
  const picker = createPicker({
    library,
    onPick: source => choose(source, 'picked'),
    onCurrent: () => {
      const characterId = chat?.characterId;
      if (characterId && !isSelected({ kind: 'character', characterId })) choose({ kind: 'character', characterId }, 'current chat');
    },
    onRefresh: () => { if (selected) load(selected, 'refresh'); },
  });
  const textDeps = { drafts, send, changed: render };
  const assets = createAssetsSection({ view: root, send, log });
  const lore = createLoreSection({ library, send, log, openWorldBookEditor: opts.openWorldBookEditor, changed: render });
  const sections: Readonly<Record<SectionId, Section>> = {
    notes: createNotesSection(), assets, lore, regex: createRegexSection(),
    triggers: createTriggersSection(textDeps), defaults: createDefaultsSection(textDeps), html: createHtmlSection(textDeps),
  };

  const elsewhere = el('div', 'lr-inspect-elsewhere');
  const status = el('div');
  const warnings = el('div');
  const announcer = el('div', 'lr-inspect-announcer');
  announcer.setAttribute('role', 'status');
  const pills = segments('pills', 'Contents', SECTIONS, id => {
    if (id === section) return;
    sections[section].leave?.();
    section = id;
    render();
  });
  const page = el('div', 'lr-inspect-page');
  page.id = 'lumirealm-inspect-page';
  page.setAttribute('role', 'tabpanel');
  for (const { id } of SECTIONS) {
    const pill = pills.button(id);
    pill.id = `lumirealm-inspect-${id}`;
    pill.setAttribute('aria-controls', page.id);
    sections[id].root.hidden = true;
    page.append(sections[id].root);
  }
  const body = el('div', 'lr-stack lr-inspect', picker.root, elsewhere, status, warnings, pills.root, page, announcer);
  root.append(body);

  function isSelected(source: ViewerSourceRef): boolean {
    return selected !== null && sourceKey(selected) === sourceKey(source);
  }
  function request(source: ViewerSourceRef): void {
    send({ type: 'request_viewer_data', source });
    if (state.kind !== 'loading') return;
    stopWaiting();
    stopWaiting = visibleTimeout(() => { failLoading(NO_REPLY); render(); }, REPLY_TIMEOUT_MS);
  }
  function failLoading(message: string): void {
    stopWaiting();
    state = { kind: 'failed', message };
    refetchWhenLoaded = false;
  }

  function load(source: ViewerSourceRef, reason: string, at: SectionId | null = null): void {
    log.info(`inspect: load ${sourceKey(source)} (${reason})`);
    if (selected) drafts.closeTriggers(selected);
    selected = sourceRef(source);
    state = { kind: 'loading' };
    refetchWhenLoaded = false;
    refreshError = null;
    for (const item of Object.values(sections)) item.reset();
    section = at ?? (source.kind === 'character' ? 'notes' : 'assets');
    request(selected);
    render();
    root.scrollTop = 0;
  }
  function choose(source: ViewerSourceRef, reason: string, at: SectionId | null = null): void {
    chosenByHand = true;
    followPending = false;
    load(source, reason, at);
  }
  /** Keeps what is on screen until the reply arrives. */
  function refetch(): void {
    if (state.kind === 'loading') refetchWhenLoaded = true;
    else if (selected) request(selected);
  }

  function exists(source: ViewerSourceRef): boolean {
    // A list that has not arrived yet cannot rule a source out.
    return source.kind === 'character'
      ? library.cards?.some(card => card.character_id === source.characterId) ?? true
      : library.modules?.some(mod => mod.id === source.moduleId) ?? true;
  }
  /** Returns true when the selection had to change. */
  function ensureSelection(): boolean {
    if (selected && exists(selected)) return false;
    const card = library.cards?.[0];
    const mod = library.modules?.[0];
    if (card) load({ kind: 'character', characterId: card.character_id }, 'default');
    else if (mod) load({ kind: 'module', moduleId: mod.id }, 'default');
    else if (selected) {
      selected = null;
      stopWaiting();
      state = { kind: 'idle' };
      for (const item of Object.values(sections)) item.reset();
    }
    return true;
  }
  function follow(): boolean {
    const characterId = chat?.characterId;
    if (!characterId) return false;
    followPending = !library.cards?.some(card => card.character_id === characterId);
    if (followPending || isSelected({ kind: 'character', characterId })) return false;
    load({ kind: 'character', characterId }, 'open chat changed');
    return true;
  }

  function receive(data: ViewerData): void {
    const key = sourceKey(data.source);
    if (data.ts < (newest.get(key) ?? 0)) { log.info(`inspect: ignored older data for ${key}`); return; }
    newest.set(key, data.ts);
    assets.settle(data.source);
    for (const draft of drafts.reconcile(data)) announcer.textContent = `Saved ${draft.trigger?.label ?? (draft.field === 'html' ? 'background HTML' : 'default variables')}`;
    if (selected && !isSelected(data.source)) {
      log.info(`inspect: ignored a push for ${key}`);
      render();
      return;
    }
    stopWaiting();
    refreshError = null;
    state = { kind: 'ready', data };
    const texts = data.lorebook.flatMap(group => [group.groupName, ...group.entries.map(entry => entry.comment ?? '')]).filter(Boolean);
    const lang = dominantScriptLang(texts);
    if (data.source.kind === 'character') setCharacterScopeLang(data.source.characterId, lang);
    else setModuleScopeLang(data.source.moduleId, lang);
    render();
    if (refetchWhenLoaded) { refetchWhenLoaded = false; refetch(); }
  }

  function receiveError(msg: ErrorMessage): void {
    if (errorOwner(msg) !== 'inspect') return;
    const message = errorText(msg);
    if (msg.request === 'request_viewer_data') {
      if (state.kind === 'loading') failLoading(message);
      else if (state.kind === 'ready') refreshError = message;
    } else {
      const taken = ASSET_REQUESTS.includes(msg.request) ? assets.fail(message) : drafts.fail(msg.request!, message);
      if (!taken) log.warn(`inspect: late ${msg.request} error: ${message}`);
    }
    render();
  }

  function setSlot(slot: HTMLElement, signature: string, build?: () => Node): void {
    if (slot.dataset['shows'] === signature) return;
    slot.dataset['shows'] = signature;
    slot.hidden = signature === '';
    slot.replaceChildren(...(signature && build ? [build()] : []));
  }

  function renderStatus(): void {
    const name = selected ? sourceLabel(selected, library) : '';
    if (state.kind === 'failed') {
      const { message } = state;
      setSlot(status, `failed:${message}`, () => notice(message, {
        tone: 'bad', title: 'Could not load this source',
        actions: [button('Try again', () => { if (selected) load(selected, 'retry'); }, { small: true, icon: 'refresh' })],
      }));
    } else if (state.kind === 'loading' || (state.kind === 'idle' && (!library.cards || !library.modules))) {
      setSlot(status, 'loading', () => skeleton(4, name ? `Loading ${name}` : 'Loading'));
    } else if (state.kind === 'idle') {
      const empty = !library.cards?.length && !library.modules?.length;
      setSlot(status, `idle:${empty}`, () => empty
        ? emptyState('inspect', 'Nothing to inspect yet', 'Import a character or upload a .risum module in the Library first.')
        : emptyState('inspect', 'Nothing selected', 'Pick a source above.'));
    } else setSlot(status, '');
  }

  function renderElsewhere(): void {
    const others = drafts.unsaved().filter(draft => !selected || draft.key !== sourceKey(selected));
    const first = others.find(draft => draft.error) ?? others[0];
    if (!first) { setSlot(elsewhere, ''); return; }
    const count = new Set(others.map(draft => draft.key)).size - 1;
    // A failed host listing looks like a deletion, so edits outlive their source until the user discards them.
    const present = exists(first.source);
    const label = present ? sourceLabel(first.source, library) : first.name;
    const text = first.error ? `Could not save changes in ${label}: ${sentence(first.error)}`
      : `Unsaved changes in ${label}${count > 0 ? ` and ${count} more` : ''}.`
      + (present ? '' : ' That source is not in the library right now.');
    setSlot(elsewhere, `${first.key}:${first.field}:${present}:${text}`, () => notice(text, {
      tone: first.error ? 'bad' : 'warn',
      actions: [present
        ? button('Go back to it', () => choose(first.source, 'unsaved changes', SECTION_OF_FIELD[first.field]), { small: true })
        : button('Discard', () => {
          if (!confirm(`Discard all unsaved changes in ${label}? This cannot be undone.`)) return;
          drafts.discardSource(first.key);
          render();
        }, { small: true, variant: 'danger' })],
    }));
  }

  function render(): void {
    const unsaved = drafts.unsaved();
    picker.update({ selected, active: chat?.characterId ?? null, unsaved: new Set(unsaved.map(draft => draft.key)) });
    renderElsewhere();
    renderStatus();
    const data = state.kind === 'ready' ? state.data : null;
    const warning = refreshError ?? data?.fetchWarnings.join(' ') ?? '';
    setSlot(warnings, warning, () => notice(warning, {
      tone: 'warn', title: refreshError ? 'This could not be refreshed and may be out of date' : 'Some of this could not be loaded',
    }));
    pills.root.hidden = page.hidden = !data;
    root.classList.toggle('lr-inspect-fill', data !== null && section === 'assets');
    if (!data) return;

    if (!isAvailable(section, data)) section = SECTIONS.find(({ id }) => isAvailable(id, data))!.id;
    root.classList.toggle('lr-inspect-fill', section === 'assets');
    pills.setCount('assets', data.assets.length);
    pills.setCount('lore', data.lorebook.reduce((sum, group) => sum + group.entries.length, 0));
    pills.setCount('regex', data.regex.length);
    pills.setCount('triggers', data.triggers.length);
    for (const { id } of SECTIONS) {
      pills.setHidden(id, !isAvailable(id, data));
      const edited = unsaved.some(draft => draft.key === sourceKey(data.source) && SECTION_OF_FIELD[draft.field] === id);
      const pill = pills.button(id);
      pill.toggleAttribute('data-unsaved', edited);
      pill.title = edited ? 'Unsaved changes' : '';
      sections[id].root.hidden = id !== section;
    }
    pills.select(section);
    page.setAttribute('aria-labelledby', pills.button(section).id);
    sections[section].update(data);
  }

  function handleBackendMessage(msg: BackendToFrontend): void {
    switch (msg.type) {
      case 'cards_updated': {
        library.cards = msg.cards;
        picker.translateNames();
        const requested = ensureSelection();
        if (!(followPending && follow()) && !requested && selected?.kind === 'character') refetch();
        render();
        return;
      }
      case 'modules_pushed': {
        library.modules = msg.modules;
        for (const [id, attached] of Object.entries(msg.attached_by_character ?? {})) library.attached.set(id, attached.length);
        picker.translateNames();
        if (!ensureSelection() && selected?.kind === 'character' && msg.attached_by_character?.[selected.characterId]) refetch();
        render();
        return;
      }
      case 'attached_modules_pushed':
        library.attached.set(msg.characterId, msg.attached.length);
        if (isSelected({ kind: 'character', characterId: msg.characterId })) refetch();
        render();
        return;
      case 'set_active_chat': {
        const last = chat;
        chat = { chatId: msg.chatId, characterId: msg.characterId ?? null };
        if (last && last.characterId === chat.characterId) return;
        followPending = false;
        // Learning which chat was already open must not undo a choice made by hand.
        if (!(chosenByHand && (!last || last.chatId === chat.chatId))) follow();
        render();
        return;
      }
      case 'viewer_data_pushed':
        receive(msg.data);
        return;
      case 'viewer_lorebook_entry_disabled_result': {
        if (!isSelected(msg.source)) return;
        if (msg.ok && state.kind === 'ready') {
          const { data } = state;
          state = { kind: 'ready', data: { ...data, lorebook: data.lorebook.map(group => group.groupId !== msg.worldBookId ? group
            : { ...group, entries: group.entries.map(entry => entry.id === msg.entryId ? { ...entry, disabled: msg.disabled } : entry) }) } };
        }
        lore.toggleResult(msg);
        render();
        return;
      }
      case 'error':
        receiveError(msg);
        return;
    }
  }

  const stopTranslate = subscribeTranslateEnabled(() => { picker.translateNames(); render(); });
  render();
  log.info('inspect: mounted');
  send({ type: 'get_cards' });
  send({ type: 'request_modules' });

  return {
    handleBackendMessage,
    showSource(source) {
      if (isSelected(source) && state.kind !== 'failed') {
        chosenByHand = true;
        followPending = false;
        refetch();
      } else choose(source, 'opened from the library');
    },
    onReconnect() {
      log.info('inspect: reconnected, asking again');
      drafts.reconnected();
      assets.fail(DROPPED);
      lore.reconnected();
      refetchWhenLoaded = false;
      send({ type: 'get_cards' });
      send({ type: 'request_modules' });
      if (selected) request(selected);
      render();
    },
    destroy() {
      stopTranslate();
      stopWaiting();
      drafts.destroy();
      for (const item of Object.values(sections)) item.destroy();
      picker.destroy();
      root.classList.remove('lr-inspect-fill');
      body.remove();
    },
  };
}
