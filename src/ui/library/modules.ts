import type { ModuleSummary } from '../../types/messages.js';
import { renderDescription } from '../../realm/markdown.js';
import { currentTask, setButtonBusy } from '../busy.js';
import { createChipMultiSelect } from '../chip-multi-select.js';
import { badge, button, disclosure, el, emptyState, group, iconButton } from '../kit/elements.js';
import { icon } from '../kit/icons.js';
import { translateModuleDescription, translateModuleName } from '../translate-orchestrator.js';
import { lockReason } from './actions.js';
import type { LibraryContext, Section } from './context.js';
import { moduleItems, moduleName, paintTranslated } from './names.js';
import type { Row } from './rows.js';
import { createSearchList } from './search-list.js';

export function mountModules(ctx: LibraryContext, openImport: () => void): Section {
  const global = mountGlobalModules(ctx);
  const list = createSearchList<ModuleSummary>({
    placeholder: 'Search modules…',
    loadingLabel: 'Loading modules',
    searchFrom: 8,
    empty: emptyState('module', 'No modules yet', 'Import a .risum or .charx module, then attach it to a character.',
      button('Import a module', openImport, { icon: 'upload' })),
    key: mod => mod.id,
    terms: mod => [mod.name, mod.translatedName, mod.id, mod.filename],
    createRow: mod => createModuleRow(ctx, mod, () => refresh),
  });
  const refresh = iconButton('refresh', 'Re-fetch the module list.', () => {
    ctx.log.info('library: refresh modules');
    ctx.sendToBackend({ type: 'request_modules' });
  });
  return {
    root: el('div', 'lr-stack', global.root,
      el('div', 'lr-stack lr-stack-tight', el('div', 'lr-library-head', el('h3', '', 'Your modules'), refresh), list.root)),
    render() {
      global.render();
      list.render(ctx.state.modules);
    },
    destroy() {
      global.destroy();
      list.destroy();
    },
  };
}

function mountGlobalModules(ctx: LibraryContext): Section {
  const key = 'global';
  const picker = createChipMultiSelect({
    items: [],
    placeholder: 'Search global modules…',
    searchPlaceholder: 'Search modules…',
    emptySearchMessage: 'No matching modules',
    emptySelectionMessage: 'None',
    showBulkActions: false,
    onChange(moduleIds) {
      ctx.log.info(`library: set global modules count=${moduleIds.length}`);
      ctx.actions.run({
        key, label: 'Updating global modules', focusAfter: () => picker.root.querySelector<HTMLElement>('.lr-select'),
        message: requestId => ({ type: 'set_global_modules', moduleIds, requestId }),
      });
    },
  });
  const working = el('p', 'lr-muted lr-library-status');
  working.setAttribute('role', 'status');
  const root = group('Global modules', 'Applied to all LumiRealm characters.', picker.root, working);
  let itemsKey = '';
  let disabled = false;
  return {
    root,
    render() {
      const { modules, globalIds } = ctx.state;
      const reason = lockReason();
      const running = ctx.actions.isRunning(key);
      root.hidden = modules === null;
      // Each setter redraws the chips, which would drop focus and an open list.
      const items = moduleItems(modules ?? []);
      const nextKey = JSON.stringify(items);
      if (nextKey !== itemsKey) { itemsKey = nextKey; picker.setItems(items); }
      if (picker.getSelectedValues().join('\n') !== globalIds.join('\n')) picker.setSelectedValues(globalIds);
      if (disabled !== (reason !== null)) { disabled = reason !== null; picker.setDisabled(disabled); }
      if (reason) for (const control of picker.root.querySelectorAll('button')) control.title = reason;
      root.setAttribute('aria-busy', String(running));
      working.textContent = running ? 'Updating global modules…' : '';
    },
    destroy: picker.destroy,
  };
}

function counts(mod: ModuleSummary): string {
  const parts = ([[mod.lorebook_count, 'lore', 'lore'], [mod.regex_count, 'regex', 'regex'], [mod.trigger_count, 'trigger', 'triggers'], [mod.asset_count, 'asset', 'assets']] as const)
    .filter(([count]) => count > 0).map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  return parts.join(' · ') || '(empty)';
}

function createModuleRow(ctx: LibraryContext, initial: ModuleSummary, focusAfterDelete: () => HTMLElement): Row<ModuleSummary> {
  let mod = initial;
  let body: Row<ModuleSummary> | null = null;
  const name = el('strong');
  const meta = el('small', 'lr-muted');
  const attached = badge('', 'accent');
  const lowLevel = badge('Low-level access', 'warn',
    'This module asks for low-level access: its scripts may make extra AI calls that use your tokens.');
  const cjs = badge('CJS not run', 'neutral', 'This module includes a CommonJS script. LumiRealm does not run it, so some features may be missing.');
  const badges = el('span', 'lr-library-badges', attached, lowLevel, cjs);
  const row = disclosure([el('span', 'lr-avatar', icon('module')), el('span', 'lr-row-copy', name, meta, badges)]);
  row.root.dataset['moduleId'] = mod.id;

  // The toggle event comes a frame late, so a click fills the body before it shows.
  function fill(): void {
    if (body) return;
    body = createModuleBody(ctx, mod, focusAfterDelete);
    row.body.append(body.root);
    body.update(mod);
  }
  row.summary.addEventListener('click', fill);
  row.root.addEventListener('toggle', () => { if (row.root.open) fill(); });

  return {
    root: row.root,
    update(next) {
      mod = next;
      if (mod.name) paintTranslated(name, mod.name, mod.translatedName, text => translateModuleName(mod.id, text), text => { name.textContent = text; });
      else name.textContent = moduleName(mod) || '(unnamed)';
      name.title = `${mod.name}\nid: ${mod.id}\nfilename: ${mod.filename}`;
      meta.textContent = counts(mod);
      const users = [...ctx.state.attached.values()].filter(list => list.some(other => other.id === mod.id)).length;
      attached.textContent = `${users} attached`;
      attached.title = `Attached to ${users} ${users === 1 ? 'character' : 'characters'}.`;
      attached.hidden = users === 0;
      lowLevel.hidden = !mod.low_level_access;
      cjs.hidden = !mod.has_cjs;
      badges.hidden = attached.hidden && lowLevel.hidden && cjs.hidden;
      body?.update(mod);
    },
    destroy() { body?.destroy(); },
  };
}

function createModuleBody(ctx: LibraryContext, initial: ModuleSummary, focusAfterDelete: () => HTMLElement): Row<ModuleSummary> {
  let mod = initial;
  const key = `delete:${mod.id}`;
  const shownName = (): string => moduleName(mod) || '(unnamed)';
  const description = el('div', 'lr-library-description');
  let rendered: string | null = null;
  const file = el('p', 'lr-muted lr-library-file');

  const inspectButton = button('Inspect', () => ctx.onInspect({ kind: 'module', moduleId: mod.id }),
    { icon: 'inspect', small: true, title: 'Look at the lorebook, regex, triggers and assets of this module.' });
  const exportButton = button('Export', () => {
    if (currentTask()) return;
    ctx.log.info(`library: export module=${mod.id}`);
    ctx.sendToBackend({ type: 'export_module', moduleId: mod.id });
  }, { icon: 'download', small: true });
  const deleteButton = button('Delete', () => {
    if (currentTask() || !window.confirm(`Delete module "${shownName()}"?`)) return;
    ctx.log.info(`library: delete module=${mod.id}`);
    ctx.actions.run({
      key, label: 'Deleting module', focusAfter: focusAfterDelete,
      message: requestId => ({ type: 'delete_module', moduleId: mod.id, requestId }),
    });
  }, { icon: 'trash', small: true, variant: 'danger' });

  return {
    root: el('div', 'lr-stack', description, file, el('div', 'lr-actions', inspectButton, exportButton, deleteButton)),
    update(next) {
      mod = next;
      const reason = lockReason();
      const running = ctx.actions.isRunning(key);
      description.hidden = !mod.description;
      paintTranslated(description, mod.description, mod.translatedDescription, text => translateModuleDescription(mod.id, text), text => {
        if (rendered === text) return;
        rendered = text;
        description.replaceChildren(renderDescription(text));
      });
      file.textContent = `${mod.filename} · imported ${new Date(mod.uploaded_at).toLocaleDateString()}`;
      exportButton.disabled = reason !== null;
      exportButton.title = reason ?? `Download "${shownName()}" as a .lumirealm.module.charx archive.`;
      setButtonBusy(deleteButton, running ? 'Deleting…' : 'Delete', running, reason !== null);
      deleteButton.title = reason ?? `Remove "${shownName()}" and detach from all characters.`;
    },
    destroy() {},
  };
}
