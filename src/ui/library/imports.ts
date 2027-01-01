import type { BackendToFrontend } from '../../types/messages.js';
import type { ImportHooks } from '../panel.js';
import { el, switchField } from '../kit/elements.js';
import { createSearchableSelect } from '../searchable-select.js';
import type { LibraryContext, Section } from './context.js';
import { createImportBlock, type ImportBlock } from './import-block.js';
import { cardItem, cardName } from './names.js';
import { selectField } from './select-field.js';
import { createTextImport } from './text-import.js';
import { createUploadFlow, type UploadFlowKind } from './upload-flow.js';

type Connection = Extract<BackendToFrontend, { type: 'connections_list_pushed' }>['connections'][number];
type RegexResult = Extract<BackendToFrontend, { type: 'standalone_regex_install' }>;
type LorebookResult = Extract<BackendToFrontend, { type: 'lorebook_import_result' }>;

const NO_ANSWER = { ms: 60_000, message: 'The server has not answered. The import may still finish.' };

const CARD: UploadFlowKind = {
  name: 'card',
  accept: ['.charx', '.png', '.json', '.jpg', '.jpeg', '.risup', '.risupreset'],
  serverCancel: false,
  request: (uploadId, fileName) => ({ type: 'import_card_from_upload', uploadId, fileName }),
  silence: NO_ANSWER,
};

const MODULE: UploadFlowKind = {
  name: 'module',
  accept: ['.risum', '.charx'],
  serverCancel: true,
  // The backend reads large module files in pieces and needs to know before the upload starts.
  metadata: file => /\.risum$/i.test(file.name) ? { spindle_read_mode: 'chunked' } : {},
  request: (uploadId, fileName) => ({ type: 'process_module_from_upload', uploadId, fileName }),
  silence: { ms: 120_000, message: 'Server did not respond after upload. The module may still be processing.' },
};

export interface ImportsSection extends Section {
  opened(): void;
  onLockChange(): void;
  handleBackendMessage(msg: BackendToFrontend): void;
}

export function mountImports(ctx: LibraryContext, hooks: ImportHooks): ImportsSection {
  const abort = new AbortController();
  const deps = { log: ctx.log, signal: abort.signal, sendToBackend: ctx.sendToBackend };
  const flowDeps = (block: () => ImportBlock) => ({
    ...deps, hooks, onChange: render,
    setStatus: ((text, tone) => block().setStatus(text, tone)) as ImportBlock['setStatus'],
  });

  const cardFlow = createUploadFlow(CARD, { ...flowDeps(() => cardBlock), onImportStart: hooks.onImportStart });
  const cardBlock = createImportBlock({
    icon: 'person', title: 'Character card', hint: '.charx, .png, .json or .jpg',
    buttonLabel: 'Import card', busyLabel: 'Importing…',
    buttonTitle: 'Pick a character card (.charx, .png, .json, .jpg) or preset (.risup, .risupreset) file.',
    onPick: () => void cardFlow.pick(),
  });

  const moduleFlow = createUploadFlow(MODULE, { ...flowDeps(() => moduleBlock), onImportStart: hooks.onModuleImportStart });
  const moduleBlock = createImportBlock({
    icon: 'module', title: 'Module', hint: '.risum or .charx',
    buttonLabel: 'Import module', busyLabel: 'Importing module…',
    buttonTitle: 'Pick a legacy .risum or CharX module file.',
    onPick: () => void moduleFlow.pick(),
  });

  let connections: readonly Connection[] | null = null;
  let connectionsError: string | null = null;
  const connection = createSearchableSelect({
    items: [], placeholder: 'Select a connection', searchPlaceholder: 'Search connections…', emptyMessage: 'No matching connections',
    onChange: () => {},
  });
  const connectionField = selectField('Connection', null, connection);
  const connectionNote = el('p', 'lr-muted', 'Loading connections…');
  connectionNote.setAttribute('role', 'status');
  const translate = switchField('Translate toggle labels to English',
    'Variables, option values and prompts stay as they are.', false, renderTranslation);

  const presetFlow = createUploadFlow({
    name: 'preset',
    accept: ['.risup', '.risupreset', '.json'],
    serverCancel: false,
    silence: NO_ANSWER,
    request(uploadId, fileName) {
      const connectionId = translate.input.checked ? connection.getValue() : null;
      return { type: 'import_card_from_upload', uploadId, fileName, ...(connectionId ? { presetLabelTranslation: { connectionId } } : {}) };
    },
  }, { ...flowDeps(() => presetBlock), onImportStart: hooks.onModuleImportStart });
  const presetBlock = createImportBlock({
    icon: 'preset', title: 'Preset', hint: '.risup, .risupreset or .json. Becomes a Loom preset.',
    buttonLabel: 'Import preset', busyLabel: 'Importing preset…',
    buttonTitle: 'Pick a RisuAI preset. Its prompts, variables, samplers and regex rules are converted.',
    options: [translate.root, connectionField, connectionNote],
    onPick: () => void presetFlow.pick(),
  });

  let upgraded = false;
  let legacyPresets: readonly { readonly id: string; readonly name: string }[] = [];
  const legacyPreset = createSearchableSelect({
    items: [], placeholder: 'Select a preset', searchPlaceholder: 'Search presets…', emptyMessage: 'No matching presets', onChange: render,
  });
  const upgradeFlow = createUploadFlow({
    name: 'preset upgrade',
    accept: ['.risup', '.risupreset', '.json'],
    serverCancel: false,
    silence: NO_ANSWER,
    request(uploadId, fileName) {
      upgraded = true;
      return { type: 'upgrade_preset_from_upload', presetId: legacyPreset.getValue()!, uploadId, fileName };
    },
  }, { ...flowDeps(() => upgradeBlock), onImportStart: hooks.onModuleImportStart });
  const upgradeBlock = createImportBlock({
    icon: 'preset', title: 'Upgrade an older preset', hint: 'For presets imported before 1.0. Needs the original file. Your old version is kept as a copy.',
    buttonLabel: 'Pick original file', busyLabel: 'Upgrading…',
    buttonTitle: 'Pick the .risup file this preset was imported from.',
    options: [selectField('Preset', null, legacyPreset)],
    onPick: () => { if (legacyPreset.getValue() !== null) void upgradeFlow.pick(); },
  });

  const lorebook = createTextImport('lorebook', { ...deps, setStatus: (text, tone) => lorebookBlock.setStatus(text, tone), characterId: () => null });
  const lorebookBlock = createImportBlock({
    icon: 'book', title: 'Lorebook', hint: '.json or .lorebook. You attach the new world book in Lumiverse.',
    buttonLabel: 'Import lorebook', busyLabel: 'Importing lorebook…',
    buttonTitle: 'Pick a Risu native or CCSv3 lorebook JSON file.',
    onPick: () => void lorebook.pick(),
  });

  const target = createSearchableSelect({
    items: [], value: '', searchPlaceholder: 'Search characters…', emptyMessage: 'No characters', onChange: () => {},
  });
  let targetKey = '';
  const regex = createTextImport('regex', { ...deps, setStatus: (text, tone) => regexBlock.setStatus(text, tone), characterId: () => target.getValue() || null });
  const regexBlock = createImportBlock({
    icon: 'regex', title: 'Regex scripts', hint: '.json. The rules go into their own folder.',
    buttonLabel: 'Import regex', busyLabel: 'Importing regex…',
    buttonTitle: 'Pick a Risu regex export JSON file.',
    options: [selectField('Apply to', null, target)],
    onPick: () => void regex.pick(),
  });

  const root = el('div', 'lr-stack lr-columns', cardBlock.root, moduleBlock.root, presetBlock.root, upgradeBlock.root, lorebookBlock.root, regexBlock.root);

  function renderTranslation(): void {
    const usable = !!connections?.length;
    if (!usable) translate.input.checked = false;
    translate.input.disabled = !usable;
    connectionField.hidden = !translate.input.checked;
    connection.setDisabled(!translate.input.checked);
    connectionNote.hidden = usable;
    connectionNote.textContent = connectionsError ? `Connections could not be loaded: ${connectionsError}`
      : connections === null ? 'Loading connections…' : 'No connections. Set one up in Lumi to translate labels.';
  }

  function renderLegacyPresets(): void {
    const selected = legacyPreset.getValue();
    legacyPreset.setItems(legacyPresets.map(({ id, name }) => ({ value: id, label: name })));
    if (!legacyPresets.some(({ id }) => id === selected)) legacyPreset.setValue(legacyPresets[0]?.id ?? null);
    // The result of the last upgrade stays readable after the list becomes empty.
    upgradeBlock.root.hidden = legacyPresets.length === 0 && !upgraded;
  }

  function renderTargets(): void {
    const items = [{ value: '', label: 'Global (all chats)' }, ...(ctx.state.cards ?? []).map(cardItem)];
    const key = JSON.stringify(items);
    if (key === targetKey) return;
    targetKey = key;
    target.setItems(items);
    if (target.getValue() === null) target.setValue('');
  }

  function render(): void {
    cardBlock.render(cardFlow.isRunning());
    moduleBlock.render(moduleFlow.isRunning());
    presetBlock.render(presetFlow.isRunning());
    upgradeBlock.render(upgradeFlow.isRunning());
    legacyPreset.setDisabled(upgradeFlow.isRunning());
    lorebookBlock.render(lorebook.isRunning());
    regexBlock.render(regex.isRunning());
    renderTargets();
  }

  function regexResult(msg: RegexResult): string {
    if (!msg.ok || msg.scripts.length === 0) return msg.reason ?? 'Import failed.';
    const card = ctx.state.cards?.find(item => item.character_id === msg.characterId);
    const count = msg.scripts.length;
    const scope = msg.characterId === null ? 'for all chats' : `for "${card ? cardName(card) : msg.characterId}"`;
    return `Installed ${count} ${count === 1 ? 'rule' : 'rules'} ${scope} in folder "${msg.folder}".`
      + (msg.dropped > 0 ? ` ${msg.dropped} ${msg.dropped === 1 ? 'rule needs' : 'rules need'} Risu at runtime and ${msg.dropped === 1 ? 'was' : 'were'} left out.` : '');
  }

  function lorebookResult(msg: LorebookResult): string {
    if (!msg.ok) return msg.reason ?? 'Import failed.';
    return `Imported ${msg.written} ${msg.written === 1 ? 'entry' : 'entries'}${msg.worldBookName ? ` as "${msg.worldBookName}"` : ''}`
      + `${msg.dropped > 0 ? ` (${msg.dropped} dropped)` : ''}. Attach via Lumiverse to use.`;
  }

  renderTranslation();
  renderLegacyPresets();
  return {
    root,
    render,
    opened() {
      if (connections === null) ctx.sendToBackend({ type: 'request_connections_list' });
      ctx.sendToBackend({ type: 'request_risu_presets' });
    },
    onLockChange() {
      for (const flow of [cardFlow, moduleFlow, presetFlow, upgradeFlow]) flow.onLockChange();
    },
    handleBackendMessage(msg) {
      for (const flow of [cardFlow, moduleFlow, presetFlow, upgradeFlow]) flow.handleBackendMessage(msg);
      if (msg.type === 'connections_list_pushed') {
        connectionsError = msg.error ?? null;
        if (msg.error) { renderTranslation(); return; }
        connections = msg.connections;
        connection.setItems(connections.map(item => ({ value: item.id, label: item.name, ...(item.model ? { secondary: item.model } : {}) })));
        if (connection.getValue() === null) connection.setValue((connections.find(item => item.is_default) ?? connections[0])?.id ?? null);
        renderTranslation();
      } else if (msg.type === 'risu_presets_pushed') {
        legacyPresets = msg.legacy;
        renderLegacyPresets();
      } else if (msg.type === 'lorebook_import_result' && msg.characterId === null) {
        lorebook.finish(lorebookResult(msg), msg.ok);
      } else if (msg.type === 'standalone_regex_install') {
        regex.finish(regexResult(msg), msg.ok && msg.scripts.length > 0);
      }
    },
    destroy() {
      abort.abort();
      for (const part of [cardFlow, moduleFlow, presetFlow, upgradeFlow, lorebook, regex, connection, legacyPreset, target]) part.destroy();
    },
  };
}
