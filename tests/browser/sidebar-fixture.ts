import { createSidebar, type SidebarHandle, type SidebarViewId } from '../../src/ui/sidebar.js';
import { setupTranslateToggle } from '../../src/ui/translate-toggle.js';
import { setupUuid } from '../../src/util/uuid.js';
import { STYLES } from '../../src/ui/styles.js';
import type { BackendToFrontend, FrontendToBackend, ModuleSummary, ViewerData, ViewerLorebookEntry, ViewerSourceRef } from '../../src/types/messages.js';

const svg = (hue: number): string => `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="260"><rect width="200" height="260" fill="hsl(${hue} 40% 42%)"/><circle cx="100" cy="100" r="46" fill="hsl(${hue} 50% 72%)"/><path d="M20 260c0-60 36-96 80-96s80 36 80 96Z" fill="hsl(${hue} 45% 62%)"/></svg>`)}`;

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 0, 15, 12);
const cards = [
  ['c1', 'Ember Academy', 0.1, true], ['c2', '달빛 도서관', 2, true], ['c3', 'Station Nine: A Very Long Simulation Title That Needs To Wrap Somewhere', 9, false],
  ['c4', 'Quiet Harbor', 30, false], ['c5', null, 60, false],
] as const;
const attached: Record<string, { id: string; name: string; translatedName?: string }[]> = {
  c1: [{ id: 'm1', name: '상태창 모듈', translatedName: 'Status Window Module' }, { id: 'm2', name: 'Weather Toolkit' }],
};
const modules: ModuleSummary[] = [
  { id: 'm1', name: '상태창 모듈', translatedName: 'Status Window Module', description: '# Status\n\nShows a **status window** under each reply.\n\n| Key | Meaning |\n| --- | --- |\n| hp | Health |', filename: 'status.risum', uploaded_at: NOW - DAY, lorebook_count: 4, regex_count: 12, trigger_count: 2, asset_count: 0, low_level_access: true, has_cjs: false },
  { id: 'm2', name: 'Weather Toolkit', description: 'Adds weather and seasons.', filename: 'weather.risum', uploaded_at: NOW - 5 * DAY, lorebook_count: 1, regex_count: 0, trigger_count: 1, asset_count: 36, low_level_access: false, has_cjs: true },
  { id: 'm3', name: 'Dice Roller', description: '', filename: 'dice.charx', uploaded_at: NOW - 40 * DAY, lorebook_count: 0, regex_count: 3, trigger_count: 0, asset_count: 0, low_level_access: false, has_cjs: false },
];
let globalIds: string[] = ['m3'];
let localToggles = { enabled: true, pinned: ['toggle_weather', 'toggle_mode', 'toggle_motto', 'toggle_rules'] };

function lore(id: string, comment: string, more: Partial<ViewerLorebookEntry> = {}): ViewerLorebookEntry {
  return { id, comment, key: ['academy', 'school'], content: `${comment} is described here.\n\nA second paragraph with {{user}} and details.`, arrayIndex: Number(id.replace(/\D/g, '')), priority: 100, position: 0, fromRisu: true, ...more };
}

function viewerData(source: ViewerSourceRef): ViewerData {
  const character = source.kind === 'character';
  const name = character ? cards.find(card => card[0] === source.characterId)?.[1] ?? 'Unknown' : modules.find(mod => mod.id === source.moduleId)?.name ?? 'Unknown';
  return {
    source: { ...source, name } as ViewerData['source'],
    lorebook: [{ groupName: 'Main Lore', groupId: 'wb1', entries: [
      lore('e0', 'World overview', { constant: true }), lore('e1', 'Places', { risuMode: 'folder', risuFolderKey: 'f1' }),
      lore('e2', 'Clock tower', { risuFolderRef: 'f1' }), lore('e3', 'Greenhouse', { risuFolderRef: 'f1', disabled: true }), lore('e4', '교장 선생님', { translatedComment: 'Headmaster' }),
      lore('e9', 'My own note', { fromRisu: false, arrayIndex: null }),
    ] }],
    regex: character ? [] : [
      { id: 'r0', name: 'Display rules', find: '', replace: '', placement: '', target: '', disabled: false, moduleId: 'm1', divider: true },
      { id: 'r1', name: 'Status block', find: '\\[status\\|(.*?)\\]', replace: '<div class="status">$1</div>', placement: 'ai_output', target: 'display', disabled: false, moduleId: 'm1' },
      { id: 'r2', name: 'Trim notes', find: '<note>[\\s\\S]*?</note>', replace: '', placement: 'ai_output', target: 'prompt', disabled: true, moduleId: 'm1' },
    ],
    triggers: [
      { id: 't0', name: 'On start', bindingType: 'start', lua: 'function onStart(id)\n  setChatVar(id, "mood", "calm")\nend', effectCount: 1, effects: [] },
      { id: 't1', name: 'Level up', bindingType: 'output', lua: null, effectCount: 3, effects: [{ type: 'v2If', indent: 0, summary: 'if xp >= 100' }, { type: 'v2SetVar', indent: 1, summary: 'set level += 1' }, { type: 'v2EndIndent', indent: 0, summary: 'end' }] },
    ],
    assets: Array.from({ length: 240 }, (_, i) => ({ name: `portrait_${i}_${['calm', 'angry', 'smiling brightly'][i % 3]}`, url: svg(i * 37 % 360), multi: i % 9 === 0, ext: i % 20 === 7 ? 'mp3' : 'png' })),
    cjs: character ? null : 'module.exports = {};',
    backgroundHtml: '<style>.hud { color: gold; }</style>\n<div class="hud">{{getvar::mood}}</div>',
    defaultVariablesText: character ? 'mood=calm\nlevel=1' : '',
    defaultVariablesUserEdited: character,
    ts: NOW, fetchWarnings: [],
    ...(character ? { creatorNotes: '# Ember Academy\n\nA school simulator. Pick a **house**, then start.\n\n- Works best with long context\n- Turn on the status module' } : {}),
  };
}

const samplers = { temperature: 0.8, maxTokens: null, contextSize: null, topP: null, minP: null, topK: null, frequencyPenalty: null, presencePenalty: null, repetitionPenalty: null };
let settings: Extract<BackendToFrontend, { type: 'settings_pushed' }>['settings'] = {
  schema_version: 1, auxConnectionId: 'k1', auxModelOverride: null, auxSamplers: samplers,
  submodelConnectionId: null, submodelModelOverride: null, submodelSamplers: { ...samplers, temperature: null },
  auxPrefillCompat: false, submodelPrefillCompat: false, auxDebugCaptureRequest: false, auxDebugCaptureResponse: false,
  legacyMediaFindings: false, translateEnabled: true, skipAssetThumbnails: true, imageConnectionId: null, imageModelOverride: null,
  naiSettings: { model: null, resolution: '832x1216', sampler: 'k_euler', steps: 28, guidance: 5, negativePrompt: null, smea: false, smeaDyn: false, seed: null, qualityToggle: true, ucPreset: 0 },
};
const connections = [
  { id: 'k1', name: 'Fast helper', provider: 'openrouter', model: 'small-fast', is_default: false },
  { id: 'k2', name: 'Main model', provider: 'anthropic', model: 'large', is_default: true },
];
const sent: FrontendToBackend[] = [];
let sidebar: SidebarHandle;
let paused = false;
const push = (msg: BackendToFrontend): void => { toggle.handleBackendMessage(msg); sidebar.handleBackendMessage(msg); };

function replies(msg: FrontendToBackend): BackendToFrontend[] {
  switch (msg.type) {
    case 'get_cards': return [cardsMessage()];
    case 'request_modules': return [modulesMessage()];
    case 'set_global_modules': globalIds = [...msg.moduleIds]; return [modulesMessage()];
    case 'attach_module': (attached[msg.characterId] ??= []).push({ id: msg.moduleId, name: modules.find(mod => mod.id === msg.moduleId)!.name }); return [{ type: 'attached_modules_pushed', characterId: msg.characterId, attached: [...attached[msg.characterId]!] }];
    case 'detach_module': attached[msg.characterId] = attached[msg.characterId]!.filter(mod => mod.id !== msg.moduleId); return [{ type: 'attached_modules_pushed', characterId: msg.characterId, attached: attached[msg.characterId]! }];
    case 'request_viewer_data': return [{ type: 'viewer_data_pushed', data: viewerData(msg.source) }];
    case 'request_settings': return [{ type: 'settings_pushed', settings }];
    case 'update_settings': settings = { ...settings, ...msg.patch } as typeof settings; return [{ type: 'settings_pushed', settings }];
    case 'request_connections_list': return [{ type: 'connections_list_pushed', connections }];
    case 'request_image_connections_list': return [{ type: 'image_connections_list_pushed', connections: [] }];
    case 'set_local_toggles': localToggles = { ...localToggles, enabled: msg.enabled }; return replies({ type: 'request_variables_snapshot', chatId: msg.chatId });
    case 'remove_local_toggle': localToggles = { ...localToggles, pinned: localToggles.pinned.filter(key => key !== `toggle_${msg.key}`) }; return replies({ type: 'request_variables_snapshot', chatId: msg.chatId });
    case 'request_variables_snapshot': return [{
      type: 'set_variables', localToggles, chatId: msg.chatId, seq: 1, ts: NOW, characterId: 'c1', defaults: { mood: 'calm', level: '1' },
      scopes: { local: { mood: 'hopeful', level: '4', __inventory: '{"lantern":1,"rope":2}', journal: 'A long journal entry. '.repeat(30) }, global: { toggle_weather: '1' }, chat: { scene: 'library' } },
    }];
    case 'request_toggle_definitions': return [{
      type: 'set_toggle_definitions', chatId: msg.chatId, seq: 1, ts: NOW,
      attribution: { weather: { name: 'Weather Toolkit', moduleId: 'm2' }, mode: { name: '상태창 모듈', translatedName: 'Status Window Module', moduleId: 'm1' }, motto: { name: '상태창 모듈', translatedName: 'Status Window Module', moduleId: 'm1' }, rules: { name: 'Weather Toolkit', moduleId: 'm2' } },
      toggles: [
        { type: 'checkbox', key: 'weather', value: 'Show weather', moduleId: 'm2' },
        { type: 'group', value: 'Status window', moduleId: 'm1' },
        { type: 'caption', value: 'Choose how the status window looks.', moduleId: 'm1' },
        { type: 'select', key: 'mode', value: '표시 방식', translatedValue: 'Display mode', options: ['Compact', 'Full', 'Hidden'], moduleId: 'm1' },
        { type: 'text', key: 'motto', value: 'Motto', moduleId: 'm1' },
        { type: 'groupEnd', moduleId: 'm1' },
        { type: 'divider', value: 'Advanced', moduleId: 'm2' },
        { type: 'textarea', key: 'rules', value: 'Extra rules', moduleId: 'm2' },
      ],
    }];
    case 'log_request_state': return [{ type: 'log_state_pushed', enabled: false, includeChatData: false, level: 'info', eventCount: 0, bufferBytes: 0 }];
    case 'log_set_state': return [{ type: 'log_state_pushed', enabled: msg.enabled, includeChatData: msg.includeChatData, level: msg.level ?? 'info', eventCount: 42, bufferBytes: 18_000 }];
    case 'request_orphan_scan': return [{ type: 'orphan_scan_started' }, {
      type: 'orphan_scan_result',
      orphans: Array.from({ length: 14 }, (_, i) => ({ id: `o${i}`, filename: `leftover_${i}.png`, mime: 'image/png', width: 512, height: 768, url: svg(i * 50), ownerCharacterId: null, createdAt: NOW - i * DAY })),
      summary: { scannedTotal: 300, liveCharacterRefs: 250, liveModuleRefs: 36, liveJournalRefs: 0, charactersScanned: 4, modulesScanned: 3, elapsedMs: 420, totalOrphans: 14, truncated: false },
    }];
    case 'request_repair_scan': return [{ type: 'repair_scan_result', summary: {
      staleModuleRegex: 3, staleCharRegex: 0, deadJournals: 1, charactersToRetranslate: 3, modulesToReattach: 2, danglingModuleRefs: 1, elapsedMs: 130,
      cardTargets: [{ characterId: 'c1', characterName: 'Ember Academy', canRetranslate: true, attachedModuleCount: 2 }, { characterId: 'c4', characterName: 'Quiet Harbor', canRetranslate: false, attachedModuleCount: 0 }],
      moduleTargets: [{ moduleId: 'm1', moduleName: '상태창 모듈', missing: false, attachmentCount: 1 }, { moduleId: 'mx', moduleName: null, missing: true, attachmentCount: 1 }],
    } }];
    default: return [];
  }
}
function cardsMessage(): BackendToFrontend {
  return { type: 'cards_updated', cards: cards.map(([character_id, character_name, age, uses_lua]) => ({
    character_id, character_name, uses_lua, translator_version: '1', stored_at: NOW - age * DAY, last_opened_at: NOW - age * DAY / 2,
    ...(character_id === 'c2' ? { translated_character_name: 'Moonlight Library' } : {}),
  })) };
}
function modulesMessage(): BackendToFrontend {
  return { type: 'modules_pushed', modules, attached_by_character: { ...attached }, global_module_ids: [...globalIds] };
}

setupUuid({ uuid: { v4: () => `id-${sent.length}-${performance.now()}` } } as never);
const style = document.createElement('style');
style.textContent = STYLES;
document.head.append(style);
const log = { info() {}, warn: console.warn, error: console.error, debug() {}, trace() {} };
const sendToBackend = (msg: FrontendToBackend): void => {
  sent.push(msg);
  if (!paused) setTimeout(() => replies(msg).forEach(push), 0);
};
const ctx = { events: { on: () => () => {} }, ui: { registerDrawerTab: () => ({ root: document.getElementById('drawer')!, activate() {}, destroy() {} }) }, host: { surfaces: { invoke() {} } } };
sidebar = createSidebar({ ctx: ctx as never, sendToBackend, log, onBrowseRealm: () => { sent.push({ type: 'browse' } as never); } });
const toggle = setupTranslateToggle({ mountTarget: sidebar.headerActions, sendToBackend, log });

Object.assign(window, { fixture: {
  sent, push, show: (id: SidebarViewId) => sidebar.show(id),
  pause: (value: boolean) => { paused = value; },
  openChat(chatId: string | null) { sidebar.setActiveChatId(chatId); push({ type: 'set_active_chat', chatId, characterId: chatId ? 'c1' : null }); },
} });
