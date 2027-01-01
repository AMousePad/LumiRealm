import type { AttachedModuleSummary, CardSummary } from '../../types/messages.js';
import { currentTask, setButtonBusy } from '../busy.js';
import { badge, button, disclosure, el, emptyState, iconButton } from '../kit/elements.js';
import { icon } from '../kit/icons.js';
import { createSearchableSelect } from '../searchable-select.js';
import { translateModuleName } from '../translate-orchestrator.js';
import { lockReason } from './actions.js';
import type { LibraryContext, Section } from './context.js';
import { cardOriginalName, moduleItems, moduleName, paintCardName, paintTranslated, timeAgo } from './names.js';
import { RowList, type Row } from './rows.js';
import { createSearchList } from './search-list.js';
import { selectField } from './select-field.js';

export function mountCharacters(ctx: LibraryContext, openImport: () => void): Section {
  const list = createSearchList<CardSummary>({
    placeholder: 'Search characters…',
    loadingLabel: 'Loading characters',
    searchFrom: 1,
    empty: emptyState('person', 'No characters yet', 'Import a Risu card from a file, or browse RisuRealm.',
      button('Import a card', openImport, { icon: 'upload' })),
    key: card => card.character_id,
    terms: card => [card.character_name, card.translated_character_name, card.character_id],
    createRow: card => createCharacterRow(ctx, card),
  });
  const footnote = el('p', 'lr-muted', 'To delete a character, use the Lumiverse character list.');
  return {
    root: el('div', 'lr-stack', list.root, footnote),
    render() {
      list.render(ctx.state.cards);
      footnote.hidden = !ctx.state.cards?.length;
    },
    destroy: list.destroy,
  };
}

function avatar(card: CardSummary): HTMLElement {
  const node = el('span', 'lr-avatar', icon('person'));
  if (card.character_name === null) return node;
  const image = el('img');
  image.alt = '';
  image.loading = 'lazy';
  image.addEventListener('error', () => node.replaceChildren(icon('person')));
  image.src = `/api/v1/characters/${encodeURIComponent(card.character_id)}/avatar?size=sm`;
  node.replaceChildren(image);
  return node;
}

function createCharacterRow(ctx: LibraryContext, initial: CardSummary): Row<CardSummary> {
  let card = initial;
  let body: Row<CardSummary> | null = null;
  const name = el('strong');
  const meta = el('small', 'lr-muted');
  const lua = badge('Lua', 'neutral', 'This card runs Lua scripts.');
  const row = disclosure([avatar(card), el('span', 'lr-row-copy', name, meta), lua]);
  row.summary.title = 'Open to attach or detach modules for this character.';
  row.root.dataset['characterId'] = card.character_id;

  // The toggle event comes a frame late, so a click fills the body before it shows.
  function fill(): void {
    if (body) return;
    body = createCharacterBody(ctx, card);
    row.body.append(body.root);
    body.update(card);
  }
  row.summary.addEventListener('click', fill);
  row.root.addEventListener('toggle', () => { if (row.root.open) fill(); });

  return {
    root: row.root,
    update(next) {
      card = next;
      paintCardName(name, card);
      const count = ctx.state.attached.get(card.character_id)?.length ?? 0;
      const modules = ctx.state.modules === null ? null : count === 0 ? 'No modules' : `${count} ${count === 1 ? 'module' : 'modules'} attached`;
      const opened = card.last_opened_at ? `opened ${timeAgo(card.last_opened_at)}` : 'never opened';
      meta.textContent = [modules, opened].filter(Boolean).join(' · ');
      lua.hidden = !card.uses_lua;
      body?.update(card);
    },
    destroy() { body?.destroy(); },
  };
}

function createCharacterBody(ctx: LibraryContext, initial: CardSummary): Row<CardSummary> {
  let card = initial;
  const id = card.character_id;
  const attachKey = `attach:${id}`;
  const chips = el('div', 'lr-chips-list');
  const none = el('p', 'lr-muted', 'No modules attached to this character.');
  const allAttached = el('p', 'lr-muted', 'Every available module is already attached.');
  const attached = new RowList<AttachedModuleSummary>(chips, mod => mod.id, mod => createAttachedChip(ctx, card, mod, () => picker.root));

  const picker = createSearchableSelect({
    items: [],
    placeholder: 'Select a module…',
    searchPlaceholder: 'Search modules…',
    emptyMessage: 'No matching modules',
    onChange: () => updateAttach(),
  });
  let itemsKey = '';
  const attachButton = button('Attach', () => {
    const moduleId = picker.getValue();
    if (!moduleId) return;
    ctx.log.info(`library: attach module=${moduleId} char=${id}`);
    ctx.actions.run({
      key: attachKey, label: 'Attaching module', focusAfter: () => picker.root,
      message: requestId => ({ type: 'attach_module', characterId: id, moduleId, requestId }),
    });
  });
  const attachField = selectField('Attach module', null, picker, 'lr-field-wide');
  const attachLabel = attachField.querySelector('.lr-field-label')!;
  const attach = el('div', 'lr-library-attach', attachField, attachButton);

  const exportButton = button('Export', () => {
    if (currentTask()) return;
    ctx.log.info(`library: export char=${id}`);
    ctx.sendToBackend({ type: 'export_character', characterId: id });
  }, { icon: 'download', small: true });
  const inspectButton = button('Inspect', () => ctx.onInspect({ kind: 'character', characterId: id }),
    { icon: 'inspect', small: true, title: 'Look at the lorebook, triggers and assets of this character.' });
  const root = el('div', 'lr-stack', el('div', 'lr-stack lr-stack-tight', chips, none), attach, allAttached,
    el('div', 'lr-actions', inspectButton, exportButton));

  function updateAttach(): void {
    const reason = lockReason();
    const running = ctx.actions.isRunning(attachKey);
    setButtonBusy(attachButton, running ? 'Attaching…' : 'Attach', running, reason !== null || !picker.getValue());
    attachButton.title = reason ?? (picker.getValue() ? 'Attach the selected module.' : 'Select a module first.');
  }

  return {
    root,
    update(next) {
      card = next;
      const mine = ctx.state.attached.get(id) ?? [];
      const ids = new Set(mine.map(mod => mod.id));
      const library = ctx.state.modules ?? [];
      const items = moduleItems(library.filter(mod => !ids.has(mod.id)));
      const reason = lockReason();
      attached.sync(mine);
      none.hidden = mine.length > 0 || ctx.state.modules === null;
      chips.hidden = mine.length === 0;
      attach.hidden = items.length === 0;
      attachLabel.textContent = `Attach module (${items.length} available)`;
      allAttached.hidden = library.length === 0 || items.length > 0;
      // Replacing equal items would reset the highlight of an open list.
      const key = JSON.stringify(items);
      if (key !== itemsKey) { itemsKey = key; picker.setItems(items); }
      picker.setDisabled(reason !== null);
      picker.root.title = reason ?? '';
      updateAttach();
      exportButton.disabled = reason !== null;
      exportButton.title = reason ?? `Download "${cardOriginalName(card)}" as a .lumirealm.charx archive. Attached modules are not included.`;
    },
    destroy() {
      attached.destroy();
      picker.destroy();
    },
  };
}

function createAttachedChip(ctx: LibraryContext, card: CardSummary, initial: AttachedModuleSummary, focusAfter: () => HTMLElement): Row<AttachedModuleSummary> {
  const moduleId = initial.id;
  const key = `detach:${card.character_id}:${moduleId}`;
  const label = el('span', 'lr-chip-label');
  const remove = iconButton('close', '', () => {
    ctx.log.info(`library: detach module=${moduleId} char=${card.character_id}`);
    ctx.actions.run({
      key, label: 'Removing module', focusAfter,
      message: requestId => ({ type: 'detach_module', characterId: card.character_id, moduleId, requestId }),
    });
  });
  const root = el('span', 'lr-chip', label, remove);
  root.dataset['value'] = moduleId;
  return {
    root,
    update(mod) {
      const shown = moduleName(mod) || mod.id;
      const reason = lockReason();
      const running = ctx.actions.isRunning(key);
      paintTranslated(label, mod.name || mod.id, mod.translatedName, text => translateModuleName(mod.id, text), text => { label.textContent = text; });
      label.title = mod.name || mod.id;
      root.classList.toggle('lr-chip-missing', ctx.state.modules?.every(other => other.id !== mod.id) ?? false);
      remove.disabled = reason !== null;
      remove.classList.toggle('lr-busy', running);
      remove.setAttribute('aria-busy', String(running));
      remove.setAttribute('aria-label', running ? 'Removing…' : `Detach "${shown}"`);
      remove.title = reason ?? `Detach "${shown}" from this character.`;
    },
    destroy() {},
  };
}
