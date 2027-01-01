import type {
  PromptBlockDTO,
  PromptVariableDefDTO,
  RegexScriptCreateDTO,
  UserPresetCreateDTO,
} from 'lumiverse-spindle-types';
import { parseChatML } from './chat-ml.js';
import type { RisuPresetRaw } from './risup-decoder.js';
import {
  DEFAULT_COT_INSTRUCTION,
  PROMPT_SWITCHES,
  PRESET_METADATA_SCHEMA_VERSION,
  hashBlockContent,
  hashRawPreset,
  type LumirealmPresetMetadata,
  type OwnedLegacyPromptsMeta,
  type OwnedPresetBlockMeta,
  type OwnedPresetSettingsMeta,
  type RisuChatRangeMeta,
} from './owned-metadata.js';
import { mapRegex, type AtAtAction } from '../mappers/regex.js';
import { newUuid } from '../mappers/util.js';
import { TranslationError } from '../errors.js';

export interface ParsedToggleGroup {
  readonly name: string;
  readonly variables: PromptVariableDefDTO[];
}

const GENERAL_TOGGLES = 'General Toggles';

export function parseRisuToggleSyntax(template: string | undefined): ParsedToggleGroup[] {
  if (!template || typeof template !== 'string') return [];
  const lines = template.split('\n');
  const groups: ParsedToggleGroup[] = [];
  let currentGroup: { name: string; variables: PromptVariableDefDTO[] } = {
    name: GENERAL_TOGGLES,
    variables: [],
  };
  groups.push(currentGroup);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('=');
    const key = parts[0]?.trim();
    const value = parts[1]?.trim();
    const type = parts[2]?.trim();
    const option = parts[3]?.trim();

    if (type === 'group' || (trimmed.startsWith('=') && trimmed.endsWith('=group'))) {
      const gName = trimmed.replace(/^=*/, '').replace(/=group$/, '').replace(/=*$/, '').trim();
      currentGroup = {
        name: gName || 'Toggle Group',
        variables: [],
      };
      groups.push(currentGroup);
      continue;
    }

    if (type === 'divider' || type === 'caption') {
      continue;
    }

    if (key && value !== undefined) {
      const varName = 'toggle_' + key;
      const label = value;
      if (type === 'select' && option) {
        const rawOptions = option.split(',');
        const options = rawOptions.map((opt, idx) => ({
          id: String(idx),
          label: opt.trim() || `Option ${idx}`,
          value: String(idx),
        }));
        currentGroup.variables.push({
          id: newUuid(),
          name: varName,
          label: label || varName,
          type: 'select',
          defaultValue: options[0]?.value ?? '0',
          options,
        });
      } else if (type === 'text') {
        currentGroup.variables.push({
          id: newUuid(),
          name: varName,
          label: label || varName,
          type: 'text',
          defaultValue: '',
        });
      } else if (type === 'textarea') {
        currentGroup.variables.push({
          id: newUuid(),
          name: varName,
          label: label || varName,
          type: 'textarea',
          defaultValue: '',
        });
      } else {
        currentGroup.variables.push({
          id: newUuid(),
          name: varName,
          label: label || varName,
          type: 'switch',
          defaultValue: 0,
        });
      }
    }
  }

  return groups.filter((g) => g.variables.length > 0);
}


// Risu's risuChatParser closes the innermost block regardless of the closing label.
// The host instead requires a closing macro whose name matches its opener.
function namePresetBlockClosers(template: string): string {
  const blocks: string[] = [];
  const openings: number[] = [];
  let result = '';
  let copied = 0;
  for (const token of template.matchAll(/\{\{|\}\}/g)) {
    const offset = token.index!;
    if (token[0] === '{{') {
      openings.push(offset);
      continue;
    }
    const start = openings.pop();
    if (start === undefined || openings.length > 0) continue;
    const inner = template.slice(start + 2, offset);
    const opener = /^#([a-zA-Z_]+)\b/.exec(inner);
    if (opener) {
      blocks.push(opener[1]!);
    } else if (inner.startsWith('/') && !inner.startsWith('//')) {
      const name = blocks.pop();
      if (name !== undefined) {
        result += template.slice(copied, start) + `{{/${name}}}`;
        copied = offset + 2;
      }
    }
  }
  return result + template.slice(copied);
}

function trimEachBodies(template: string): string {
  const openings: number[] = [];
  const blocks: { readonly inner: string; readonly bodyStart: number }[] = [];
  let result = '';
  let copied = 0;
  for (const token of template.matchAll(/\{\{|\}\}/g)) {
    const offset = token.index!;
    if (token[0] === '{{') {
      openings.push(offset);
      continue;
    }
    const start = openings.pop();
    if (start === undefined || openings.length > 0) continue;
    const inner = template.slice(start + 2, offset);
    if (inner.startsWith('#')) {
      blocks.push({ inner, bodyStart: offset + 2 });
    } else if (inner.startsWith('/') && !inner.startsWith('//')) {
      const block = blocks.pop();
      if (block === undefined || blocks.length > 0) continue;
      let body = trimEachBodies(template.slice(block.bodyStart, start));
      if (/^#each\b/.test(block.inner) && !block.inner.slice(5).trim().startsWith('::keep ')) {
        body = body.trim().split('\n').map((line) => line.trimStart()).join('\n').trim();
      }
      result += template.slice(copied, block.bodyStart) + body;
      copied = start;
    }
  }
  return result + template.slice(copied);
}

// A plain regex cannot do this: a macro can be another macro's argument, so it ends at the matching brace and
// not at the first `}}`.
function rewriteMacroBody(template: string, name: string, build: (body: string) => string, open = `{{${name}::`): string {
  let result = '';
  let i = 0;
  while (i < template.length) {
    const start = template.indexOf(open, i);
    if (start === -1) return result + template.slice(i);
    let depth = 0;
    let j = start;
    while (j < template.length) {
      if (template.slice(j, j + 2) === '{{') {
        depth++;
        j += 2;
      } else if (template.slice(j, j + 2) === '}}') {
        depth--;
        j += 2;
        if (depth === 0) break;
      } else {
        j++;
      }
    }
    if (depth !== 0) return result + template.slice(i);
    result += template.slice(i, start) + build(template.slice(start + open.length, j - 2));
    i = j;
  }
  return result;
}

function splitMacroArgs(body: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length - 1; i++) {
    const two = body.slice(i, i + 2);
    if (two === '{{') {
      depth++;
      i++;
    } else if (two === '}}') {
      depth--;
      i++;
    } else if (depth === 0 && two === '::') {
      args.push(body.slice(start, i));
      i++;
      start = i + 1;
    }
  }
  args.push(body.slice(start));
  return args;
}

function translateEachHeader(header: string): string {
  let t2 = header.trim();
  if (t2.startsWith('::keep ')) t2 = t2.substring(7).trim();
  if (t2.startsWith('as ')) t2 = t2.substring(3).trim();
  const asIndex = t2.lastIndexOf(' as ');
  const split = asIndex === -1 ? t2.lastIndexOf(' ') : asIndex;
  if (split === -1) return `{{#each${header}}}`;
  const name = t2.substring(split + (asIndex === -1 ? 1 : 4)).trim();
  return `{{#each::{{risuList::${t2.substring(0, split)}}}::${name}::§}}`;
}

function rewriteCalculations(template: string): string {
  let result = '';
  let i = 0;
  const n = template.length;
  while (i < n) {
    if (template.slice(i, i + 3) === '{{?') {
      let depth = 1;
      let j = i + 3;
      while (j < n && depth > 0) {
        if (template.slice(j, j + 2) === '{{') {
          depth++;
          j += 2;
        } else if (template.slice(j, j + 2) === '}}') {
          depth--;
          j += 2;
        } else {
          j++;
        }
      }
      if (depth !== 0) return result + template.slice(i);
      const expr = rewriteCalculations(template.slice(i + 3, j - 2).trim());
      result += `{{risuCalc::${expr}}}`;
      i = j;
    } else {
      result += template[i];
      i++;
    }
  }

  return result;
}

export function transformPresetTemplate(template: string): string {
  if (!template || typeof template !== 'string' || !template.includes('{{')) {
    return template;
  }

  let result = rewriteCalculations(template);

  // The host engine evaluates preset blocks without the macro interceptor, so this needs a registered host
  // macro. The host's own {{var::}} reads preset variables instead.
  result = rewriteMacroBody(result, 'getglobalvar', (body) => `{{risuGlobalVar::${body}}}`);
  result = rewriteMacroBody(result, 'getvar', (body) => `{{risuChatVar::${body}}}`);

  result = result.replace(/\{\{slot::([a-zA-Z0-9_]+)\}\}/g, '{{getvar::$1}}');
  result = result.replace(/\{\{(?:get)?tempvar::([a-zA-Z0-9_]+)\}\}/g, '{{getvar::$1}}');
  result = rewriteMacroBody(result, 'settempvar', (body) => {
    const args = splitMacroArgs(body);
    return `{{setvar::${args[0] ?? ''}::${args[1] ?? ''}}}`;
  });

  result = result.replace(/\{\{#if_pure\b/g, '{{#if');
  result = result.replace(/\{\{\/if_pure\}\}/g, '{{/if}}');

  result = namePresetBlockClosers(result);
  result = trimEachBodies(result);

  result = rewriteMacroBody(result, '#each', translateEachHeader, '{{#each');
  result = rewriteMacroBody(result, 'array', (body) => splitMacroArgs(body).join('§'));
  result = result.replace(/\{\{contains::/g, '{{risuContains::');
  result = result.replace(/\{\{length::/g, '{{risuLength::');
  result = result.replace(/\{\{and::/g, '{{risuAnd::');
  result = result.replace(/\{\{or::/g, '{{risuOr::');
  result = result.replace(/\{\{any::/g, '{{risuAny::');
  result = result.replace(/\{\{not::/g, '{{risuNot::');
  result = result.replace(/\{\{equal::/g, '{{risuEqual::');
  result = result.replace(/\{\{notequal::/g, '{{risuNotEqual::');
  result = result.replace(/\{\{not_equal::/g, '{{risuNotEqual::');

  return result;
}

/** Positive bounds count from the start, negatives from the end. Null starts and zero ends are open. */
export type RisuChatRange = RisuChatRangeMeta;

export const isFromEnd = (bound: unknown): bound is number => Number.isInteger(bound) && (bound as number) < 0;

// Never matches, because it starts past every history.
const EMPTY_RANGE = { start: Number.MAX_SAFE_INTEGER, end: 0 } as const;

// The host inserts blocks between two chat items at a fixed distance from the newest turn, so that only works for
// ranges that follow each other and end relative to the newest turn.
function isAnchored(ranges: readonly RisuChatRange[]): boolean {
  return ranges.every((range, i) => {
    if (range.end > 0) return ranges.length === 1;
    if (i === 0) return range.start === null || range.start >= 0 || range.start < (range.end || Infinity);
    const previous = ranges[i - 1]!;
    return range.start !== null && range.start < (range.end || Infinity) && range.start < 0
      && previous.end < 0 && range.start >= previous.end;
  });
}

function ownedChatRanges(items: readonly Record<string, unknown>[]): RisuChatRange[] {
  return items.map(({ rangeStart = 0, rangeEnd = 'end', chatAsOriginalOnSystem }) => {
    const keep = chatAsOriginalOnSystem === true ? { chatAsOriginalOnSystem: true } : {};
    if (rangeStart === -1000) return { start: null, end: 0, ...keep };
    if (!Number.isSafeInteger(rangeStart) || (rangeEnd !== 'end' && !Number.isSafeInteger(rangeEnd))) {
      throw new TranslationError('risup/unsupported_chat_range',
        `Risu chat item range [${JSON.stringify(rangeStart)}, ${JSON.stringify(rangeEnd)}] is not a pair of whole numbers`);
    }
    if (rangeEnd === 0) return { ...EMPTY_RANGE, ...keep };
    return { start: rangeStart === 0 ? null : rangeStart as number, end: rangeEnd === 'end' ? 0 : rangeEnd as number, ...keep };
  });
}

// A single host history cannot repeat, reorder or anchor intervening blocks at a dynamic depth.
function risuChatRanges(template: readonly Record<string, unknown>[]): RisuChatRange[] {
  const ranges: RisuChatRange[] = [];
  for (const item of template) {
    if (item['type'] !== 'chat') continue;
    const { rangeStart = 0, rangeEnd = 'end' } = item;
    const label = `Risu chat item range [${JSON.stringify(rangeStart)}, ${JSON.stringify(rangeEnd)}]`;
    let range: RisuChatRange = { start: null, end: 0 };
    if (rangeStart !== -1000) {
      if (!(rangeStart === 0 || isFromEnd(rangeStart)) || !(rangeEnd === 'end' || isFromEnd(rangeEnd))) {
        throw new TranslationError('risup/unsupported_chat_range', `${label} is not relative to the chat end`);
      }
      range = { start: rangeStart === 0 ? null : rangeStart, end: rangeEnd === 'end' ? 0 : rangeEnd };
    }
    const previous = ranges.at(-1);
    if ((range.start !== null && range.start >= range.end) || (previous && (range.start === null || range.start < previous.end))) {
      throw new TranslationError('risup/unsupported_chat_range', `${label} is empty or overlaps an earlier chat item`);
    }
    ranges.push(range);
  }
  return ranges;
}

export interface TranslatePromptBlocksOptions {
  readonly deferChatML?: boolean;
  readonly owned?: boolean;
  readonly legacyPrompts?: OwnedLegacyPromptsMeta;
}

export interface TranslatePromptBlocksResult {
  readonly blocks: PromptBlockDTO[];
  readonly defaultsByBlockId: Record<string, Record<string, unknown>>;
  readonly chatRanges: RisuChatRange[];
  /** False when later chat items are separate blocks that the request interceptor fills in. */
  readonly anchored: boolean;
  readonly blockMeta: Record<string, OwnedPresetBlockMeta>;
}

const DEFAULT_LEGACY_ORDER: readonly string[] = [
  'main',
  'description',
  'personaPrompt',
  'chats',
  'lastChat',
  'jailbreak',
  'lorebook',
  'globalNote',
  'authorNote',
];

const PREPROCESS_DEFAULTS = {
  descriptionPrefix: 'description of {{char}}: ',
  additionalPrompt: 'The assistant must act as {{char}}. user is {{user}}.',
} as const;

function extractPromptSettings(raw: RisuPresetRaw): {
  readonly postEndInnerFormat?: string;
  readonly promptSettings?: OwnedPresetSettingsMeta;
} {
  const ps = raw['promptSettings'] && typeof raw['promptSettings'] === 'object' && !Array.isArray(raw['promptSettings'])
    ? raw['promptSettings'] as Record<string, unknown>
    : null;
  const usesTemplate = Array.isArray(raw.promptTemplate);
  const postEndInnerFormat = usesTemplate && typeof ps?.['postEndInnerFormat'] === 'string' && ps['postEndInnerFormat'].length > 0
    ? ps['postEndInnerFormat']
    : undefined;
  const out: Record<string, unknown> = {};
  if (usesTemplate && typeof ps?.['sendChatAsSystem'] === 'boolean') out['sendChatAsSystem'] = ps['sendChatAsSystem'];
  if (usesTemplate && typeof ps?.['sendName'] === 'boolean') out['sendName'] = ps['sendName'];
  const groupRole = raw['groupOtherBotRole'] ?? (out['sendName'] ? 'user' : undefined);
  if (groupRole === 'user' || groupRole === 'assistant' || groupRole === 'system') out['groupOtherBotRole'] = groupRole;
  if (usesTemplate && typeof ps?.['utilOverride'] === 'boolean') out['utilOverride'] = ps['utilOverride'];
  if (usesTemplate && typeof ps?.['customChainOfThought'] === 'boolean') out['customChainOfThought'] = ps['customChainOfThought'];
  if (typeof ps?.['maxThoughtTagDepth'] === 'number' && Number.isFinite(ps['maxThoughtTagDepth'])) {
    out['maxThoughtTagDepth'] = ps['maxThoughtTagDepth'];
  }
  if (typeof ps?.['trimStartNewChat'] === 'boolean') out['trimStartNewChat'] = ps['trimStartNewChat'];
  if (typeof ps?.['assistantPrefill'] === 'string' && ps['assistantPrefill'].length > 0) {
    out['assistantPrefill'] = ps['assistantPrefill'];
  }
  if (typeof raw['groupTemplate'] === 'string' && raw['groupTemplate'].length > 0) {
    out['groupTemplate'] = raw['groupTemplate'];
  }
  if (typeof raw['promptPreprocess'] === 'boolean') out['promptPreprocess'] = raw['promptPreprocess'];
  // Presets carry only the switch. The texts are app settings, so Risu's defaults stand in when absent.
  if (raw['promptPreprocess'] === true) {
    for (const [key, fallback] of Object.entries(PREPROCESS_DEFAULTS)) {
      const text = raw[key];
      out[key] = typeof text === 'string' ? text : fallback;
    }
  }
  if (typeof raw['jailbreakToggle'] === 'boolean') out['jailbreakToggle'] = raw['jailbreakToggle'];
  if (typeof raw['chainOfThought'] === 'boolean') out['chainOfThought'] = raw['chainOfThought'];
  return {
    ...(postEndInnerFormat !== undefined ? { postEndInnerFormat } : {}),
    ...(Object.keys(out).length > 0 ? { promptSettings: out as OwnedPresetSettingsMeta } : {}),
  };
}

// Risu shows its jailbreak switch only to presets that react to it.
function addPromptSwitches(raw: RisuPresetRaw, groups: readonly ParsedToggleGroup[]): ParsedToggleGroup[] {
  const items = raw.promptTemplate ?? [];
  const reads = items.some(item => item['type'] === 'jailbreak'
    || ['text', 'innerFormat', 'defaultText'].some(key => typeof item[key] === 'string' && (item[key] as string).includes('{{jbtoggled}}')));
  const jailbreak = Array.isArray(raw.promptTemplate) ? reads : typeof raw['jailbreak'] === 'string' && raw['jailbreak'].trim() !== '';
  const names = [
    ...(jailbreak ? ['jailbreakToggle' as const] : []),
    ...(items.some(item => item['type'] === 'cot') ? ['chainOfThought' as const] : []),
  ];
  if (names.length === 0) return [...groups];
  const switches = names.map(name => ({
    id: newUuid(), name, label: PROMPT_SWITCHES[name], type: 'switch' as const, defaultValue: raw[name] === true ? 1 as const : 0 as const,
  }));
  const [first, ...rest] = groups;
  return first?.name === GENERAL_TOGGLES
    ? [{ ...first, variables: [...switches, ...first.variables] }, ...rest]
    : [{ name: GENERAL_TOGGLES, variables: switches }, ...groups];
}

function extractLegacyPrompts(raw: RisuPresetRaw): OwnedLegacyPromptsMeta {
  const out: Record<string, unknown> = {};
  if (typeof raw['mainPrompt'] === 'string' && raw['mainPrompt'].length > 0) out['mainPrompt'] = raw['mainPrompt'];
  if (typeof raw['jailbreak'] === 'string' && raw['jailbreak'].length > 0) out['jailbreak'] = raw['jailbreak'];
  if (typeof raw['globalNote'] === 'string' && raw['globalNote'].length > 0) out['globalNote'] = raw['globalNote'];
  if (Array.isArray(raw['formatingOrder'])) {
    const order = raw['formatingOrder'].filter((v): v is string => typeof v === 'string');
    if (order.length > 0) out['formatingOrder'] = order;
  }
  return out as OwnedLegacyPromptsMeta;
}

export function translateRisuPromptBlocks(
  template: readonly Record<string, unknown>[] | undefined,
  toggleGroups: readonly ParsedToggleGroup[],
  opts?: TranslatePromptBlocksOptions,
): TranslatePromptBlocksResult {
  const owned = opts?.owned === true;
  const blocks: PromptBlockDTO[] = [];
  const defaultsByBlockId: Record<string, Record<string, unknown>> = {};
  const blockMeta: Record<string, OwnedPresetBlockMeta> = {};

  const recordMeta = (
    block: PromptBlockDTO,
    meta: Omit<OwnedPresetBlockMeta, 'baselineSha256'>,
  ): void => {
    blockMeta[block.id] = {
      ...meta,
      baselineSha256: hashBlockContent(block.content),
    };
  };

  for (const group of toggleGroups) {
    const blockId = newUuid();
    const defaults: Record<string, unknown> = {};
    for (const v of group.variables) {
      defaults[v.name] = v.defaultValue;
    }
    defaultsByBlockId[blockId] = defaults;

    blocks.push({
      id: blockId,
      name: group.name,
      role: 'system',
      enabled: true,
      position: 'pre_history',
      depth: 0,
      marker: 'category',
      content: '',
      isLocked: false,
      color: null,
      injectionTrigger: [],
      group: null,
      variables: group.variables,
    } as PromptBlockDTO);
  }

  if (toggleGroups.length > 0) {
    blocks.push({
      id: newUuid(),
      name: '🧩 Prompt Assembly',
      role: 'system',
      enabled: true,
      position: 'pre_history',
      depth: 0,
      marker: 'category',
      content: '',
      isLocked: false,
      color: null,
      injectionTrigger: [],
      group: null,
    } as PromptBlockDTO);
  }

  let seenChat = false;
  let seenPersona = false;
  let seenDescription = false;
  let seenPostEverything = false;
  let chats = 0;
  let chatRanges: RisuChatRange[] = [{ start: null, end: 0 }];
  let anchored = true;
  const planChats = (items: readonly Record<string, unknown>[]): void => {
    chatRanges = owned ? ownedChatRanges(items.filter(item => item['type'] === 'chat')) : risuChatRanges(items);
    anchored = !owned || isAnchored(chatRanges);
  };
  const placement = (): Pick<PromptBlockDTO, 'position' | 'depth'> => {
    if (!seenChat) return { position: 'pre_history', depth: 0 };
    if (anchored && chats < chatRanges.length) return { position: 'in_history', depth: -chatRanges[chats - 1]!.end };
    return { position: 'post_history', depth: 0 };
  };
  const ownedBlock = (name: string, content: string, marker: PromptBlockDTO['marker'] = null): PromptBlockDTO => ({
    id: newUuid(), name, role: 'system', enabled: true, ...placement(), marker, content,
    isLocked: false, color: null, injectionTrigger: [], group: null,
  }) as PromptBlockDTO;
  if (Array.isArray(template)) {
    planChats(template);
    for (let itemIndex = 0; itemIndex < template.length; itemIndex++) {
      const item = template[itemIndex]!;
      const type = typeof item['type'] === 'string' ? item['type'] : 'plain';
      const roleField = ['persona', 'description', 'authornote', 'memory'].includes(type) ? 'role2' : 'role';
      const rawRole = typeof item[roleField] === 'string' ? item[roleField] : 'system';
      const role: 'system' | 'user' | 'assistant' =
        rawRole === 'bot' || rawRole === 'assistant' || rawRole === 'char'
          ? 'assistant'
          : rawRole === 'user'
          ? 'user'
          : 'system';
      const role2 = typeof item['role2'] === 'string' ? item['role2'] : undefined;
      const rawText = typeof item['text'] === 'string' ? item['text'] : '';
      const text = owned ? rawText : transformPresetTemplate(rawText);
      // Switching from plain text to a slot can leave stale text in the export.
      const innerFormat = typeof item['innerFormat'] === 'string' ? item['innerFormat'] : '';
      const rawInner = innerFormat.trim() ? innerFormat : null;
      const name = typeof item['name'] === 'string' && item['name'].trim() && item['name'] !== 'undefined'
        ? item['name'].trim()
        : null;
      const type2 = typeof item['type2'] === 'string' ? item['type2'] : 'normal';
      const enabled = type2 !== 'disabled' && item['enabled'] !== false;
      const { position, depth } = placement();

      if (type === 'plain') {
        const block = {
          id: newUuid(),
          name: name || (type2 === 'main' ? '# System Rule' : 'Prompt Block'),
          role,
          enabled,
          position,
          depth,
          marker: null,
          content: text,
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, { itemIndex, type: 'plain', type2 });
      } else if (type === 'chat') {
        chats++;
        if (!seenChat) {
          seenChat = true;
          const block = {
            id: newUuid(),
            name: name || 'Chat History',
            role: 'system',
            enabled: owned ? enabled : true,
            position: 'in_history',
            depth: 0,
            marker: 'chat_history',
            content: '',
            isLocked: false,
            color: null,
            injectionTrigger: [],
            group: null,
          } as PromptBlockDTO;
          blocks.push(block);
          recordMeta(block, { itemIndex, type: 'chat' });
        } else if (!anchored) {
          const block = { ...ownedBlock(name || 'Chat History', ''), enabled };
          blocks.push(block);
          recordMeta(block, { itemIndex, type: 'chat', rangeIndex: chats - 1 });
        }
      } else if (type === 'persona') {
        const personaContent = owned
          ? innerFormat
          : rawInner
          ? transformPresetTemplate(rawInner.includes('{{slot}}') ? rawInner.replace('{{slot}}', '{{persona}}') : rawInner)
          : (text || '{{persona}}');
        const personaMarker: PromptBlockDTO['marker'] = owned
          ? (!seenPersona ? 'persona_description' : null)
          : (!seenPersona && personaContent === '{{persona}}' ? 'persona_description' : null);
        seenPersona = true;
        const block = {
          id: newUuid(),
          name: name || 'User Persona',
          role,
          enabled,
          position,
          depth,
          marker: personaMarker,
          content: personaContent,
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, { itemIndex, type: 'persona', ...(role2 ? { role2 } : {}) });
      } else if (type === 'description') {
        const descContent = owned
          ? innerFormat
          : rawInner
          ? transformPresetTemplate(rawInner.includes('{{slot}}') ? rawInner.replace('{{slot}}', '{{description}}') : rawInner)
          : (text || '{{description}}');
        const descMarker: PromptBlockDTO['marker'] = owned
          ? (!seenDescription ? 'char_description' : null)
          : (descContent === '{{description}}' ? 'char_description' : null);
        seenDescription = true;
        const block = {
          id: newUuid(),
          name: name || 'Character Description',
          role,
          enabled,
          position,
          depth,
          marker: descMarker,
          content: descContent,
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, { itemIndex, type: 'description', ...(role2 ? { role2 } : {}) });
      } else if (type === 'lorebook') {
        const block = {
          id: newUuid(),
          name: name || 'World Info',
          role: 'system',
          enabled,
          position,
          depth,
          marker: 'world_info_before',
          content: owned ? '' : text,
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, { itemIndex, type: 'lorebook' });
      } else if (type === 'authornote') {
        const defaultText = typeof item['defaultText'] === 'string' ? item['defaultText'] : undefined;
        const anContent = owned
          ? innerFormat
          : rawInner
          ? transformPresetTemplate(rawInner.includes('{{slot}}') ? rawInner.replace('{{slot}}', '{{authornote}}') : rawInner)
          : (text || '{{authornote}}');
        const block = {
          id: newUuid(),
          name: name || "Author's Note",
          role,
          enabled,
          position,
          depth,
          marker: null,
          content: anContent,
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, {
          itemIndex,
          type: 'authornote',
          ...(role2 ? { role2 } : {}),
          ...(defaultText !== undefined ? { defaultText } : {}),
        });
      } else if (type === 'memory') {
        const block = {
          id: newUuid(),
          name: name || 'Long Term Memory',
          role: owned ? role : 'system',
          enabled,
          position,
          depth,
          marker: null,
          content: owned ? innerFormat : text,
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, { itemIndex, type: 'memory', ...(role2 ? { role2 } : {}) });
      } else if (type === 'cache') {
        if (owned) continue;
        const block = {
          id: newUuid(),
          name: name || 'Cache Point',
          role: 'system',
          enabled,
          position,
          depth,
          marker: null,
          content: text,
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, { itemIndex, type: 'cache' });
      } else if (type === 'jailbreak') {
        const block = {
          id: newUuid(),
          name: name || 'Jailbreak',
          role: role === 'assistant' ? 'assistant' : (role === 'user' ? 'user' : 'system'),
          enabled,
          position,
          depth,
          marker: 'jailbreak',
          content: owned ? rawText : (text || '{{jailbreak}}'),
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, { itemIndex, type: 'jailbreak', type2 });
      } else if (type === 'postEverything') {
        if (!owned) continue;
        seenPostEverything = true;
        const block = {
          id: newUuid(),
          name: name || 'Post Everything',
          role: 'system',
          enabled,
          position,
          depth,
          marker: null,
          content: '',
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, { itemIndex, type: 'postEverything' });
      } else {
        const block = {
          id: newUuid(),
          name: name || String(type),
          role,
          enabled,
          position,
          depth,
          marker: null,
          content: text,
          isLocked: false,
          color: null,
          injectionTrigger: [],
          group: null,
        } as PromptBlockDTO;
        blocks.push(block);
        recordMeta(block, { itemIndex, type, ...(type === 'cot' ? { type2 } : {}) });
      }
    }

    // Risu sendChat appends a postEverything item when a promptTemplate omits one.
    if (owned && !seenPostEverything) {
      const block = {
        id: newUuid(),
        name: 'Post Everything',
        role: 'system',
        enabled: true,
        position: 'post_history',
        depth: 0,
        marker: null,
        content: '',
        isLocked: false,
        color: null,
        injectionTrigger: [],
        group: null,
      } as PromptBlockDTO;
      blocks.push(block);
      recordMeta(block, { itemIndex: -1, type: 'postEverything' });
    }
  } else if (owned && opts?.legacyPrompts) {
    const { mainPrompt = '', jailbreak = '', globalNote = '', formatingOrder } = opts.legacyPrompts;
    const order = formatingOrder ?? DEFAULT_LEGACY_ORDER;
    const slots = order.filter((slot, i) => !(slot === 'lastChat' && order[i - 1] === 'chats'));
    const item = (slot: string): Record<string, unknown> => slot === 'lastChat'
      ? { type: 'chat', rangeStart: -1, rangeEnd: 'end' }
      : { type: 'chat', rangeStart: 0, rangeEnd: slots.length < order.length ? 'end' : -1 };
    planChats(slots.filter(slot => slot === 'chats' || slot === 'lastChat').map(item));
    const push = (itemIndex: number, block: PromptBlockDTO, meta: Omit<OwnedPresetBlockMeta, 'itemIndex' | 'baselineSha256'>): void => {
      blocks.push(block);
      recordMeta(block, { itemIndex, ...meta });
    };
    for (const [i, slot] of slots.entries()) {
      switch (slot) {
        // A card can replace the main prompt and the global note, so both exist even when the preset leaves them empty.
        case 'main': push(i, ownedBlock('# System Rule', mainPrompt), { type: 'plain', type2: 'main' }); break;
        case 'globalNote': push(i, ownedBlock('Global Note', globalNote), { type: 'plain', type2: 'globalNote' }); break;
        case 'jailbreak':
          if (jailbreak) push(i, ownedBlock('Jailbreak', jailbreak, 'jailbreak'), { type: 'jailbreak' });
          break;
        case 'description':
          push(i, ownedBlock('Character Description', '', seenDescription ? null : 'char_description'), { type: 'description' });
          seenDescription = true;
          break;
        case 'personaPrompt':
          push(i, ownedBlock('User Persona', '', seenPersona ? null : 'persona_description'), { type: 'persona' });
          seenPersona = true;
          break;
        case 'lorebook': push(i, ownedBlock('World Info', '', 'world_info_before'), { type: 'lorebook' }); break;
        case 'authorNote': push(i, ownedBlock("Author's Note", ''), { type: 'authornote' }); break;
        case 'chats':
        case 'lastChat': {
          const first = !seenChat;
          seenChat = true;
          chats++;
          if (first) push(i, { ...ownedBlock('Chat History', '', 'chat_history'), position: 'in_history', depth: 0 }, { type: 'chat' });
          else if (!anchored) push(i, ownedBlock('Chat History', ''), { type: 'chat', rangeIndex: chats - 1 });
        }
      }
    }
    seenChat = true;
    chats = chatRanges.length;
    push(-1, ownedBlock('Post Everything', ''), { type: 'postEverything' });
    seenChat = chatRanges.length > 0;
  }

  if (!seenChat) {
    const block = {
      id: newUuid(),
      name: 'Chat History',
      role: 'system',
      enabled: true,
      position: 'in_history',
      depth: 0,
      marker: 'chat_history',
      content: '',
      isLocked: false,
      color: null,
      injectionTrigger: [],
      group: null,
    } as PromptBlockDTO;
    blocks.push(block);
    recordMeta(block, { itemIndex: -1, type: 'chat' });
  }

  if (owned && !opts?.deferChatML) expandChatML(blocks, blockMeta);
  return { blocks, defaultsByBlockId, chatRanges, anchored, blockMeta };
}

// A legacy editor changed one source block. Split only after merging its edits and restoring order.
export function expandChatML(blocks: PromptBlockDTO[], meta: Record<string, OwnedPresetBlockMeta>): void {
  for (let index = blocks.length - 1; index >= 0; index--) {
    const original = blocks[index]!;
    const item = meta[original.id];
    if (item?.type !== 'chatML' || item.partIndex !== undefined) continue;
    const parts = parseChatML(original.content).map(({ role, content }, partIndex) => {
      const id = partIndex ? newUuid() : original.id;
      meta[id] = { ...item, partIndex, baselineSha256: hashBlockContent(content) };
      return { ...original, id, role, content };
    });
    blocks.splice(index, 1, ...parts);
  }
}

export interface TranslateRisuPresetOptions {
  readonly deferChatML?: boolean;
  readonly owned?: boolean;
  readonly sourceCaptured?: boolean;
}

export interface TranslatedRisuPreset {
  readonly preset: UserPresetCreateDTO;
  readonly regexScripts: RegexScriptCreateDTO[];
  readonly skippedRegex: readonly AtAtAction[];
  readonly blockMeta: Readonly<Record<string, OwnedPresetBlockMeta>>;
  readonly sourceSha256: string;
}

export function translateRisuPreset(
  raw: RisuPresetRaw,
  fallbackName = 'Imported Preset',
  opts?: TranslateRisuPresetOptions,
): TranslatedRisuPreset {
  const owned = opts?.owned === true;
  const sourceCaptured = opts?.sourceCaptured === true;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : fallbackName;

  const cleanSampler = (val: unknown): number | null => {
    if (typeof val !== 'number' || !Number.isFinite(val) || val <= -1000) return null;
    return val;
  };

  const percentageSampler = (val: unknown): number | null => {
    const value = cleanSampler(val);
    return value === null ? null : value / 100;
  };

  const samplerOverrides = {
    enabled: true,
    temperature: percentageSampler(raw.temperature),
    maxTokens: cleanSampler(raw.maxResponse),
    contextSize: cleanSampler(raw.maxContext),
    topP: cleanSampler(raw.top_p),
    topK: cleanSampler(raw.top_k),
    minP: cleanSampler(raw.min_p),
    frequencyPenalty: percentageSampler(raw.frequencyPenalty),
    presencePenalty: percentageSampler(raw.PresensePenalty),
    repetitionPenalty: cleanSampler(raw.repetition_penalty),
    streaming: true,
  };

  const parsedToggles = parseRisuToggleSyntax(raw.customPromptTemplateToggle);
  const toggleGroups = owned ? addPromptSwitches(raw, parsedToggles) : parsedToggles;
  const { postEndInnerFormat, promptSettings } = extractPromptSettings(raw);
  const legacyPrompts = Array.isArray(raw.promptTemplate) ? undefined : extractLegacyPrompts(raw);
  const { blocks, defaultsByBlockId, chatRanges, anchored, blockMeta } = translateRisuPromptBlocks(
    raw.promptTemplate,
    toggleGroups,
    { owned, deferChatML: opts?.deferChatML === true, ...(legacyPrompts ? { legacyPrompts } : {}) },
  );
  // Risu places depth-zero lore between the default instruction and the closing format.
  if (owned && promptSettings?.chainOfThought && !promptSettings.customChainOfThought) {
    for (let i = blocks.length - 1; i >= 0; i--) {
      const post = blocks[i]!;
      const meta = blockMeta[post.id];
      if (meta?.type !== 'postEverything') continue;
      const lead = { ...post, id: newUuid(), name: 'Default instruction', content: DEFAULT_COT_INSTRUCTION };
      blocks.splice(i, 0, lead);
      blockMeta[lead.id] = { itemIndex: meta.itemIndex, type: 'defaultInstruction', baselineSha256: hashBlockContent(lead.content) };
      blockMeta[post.id] = { ...meta, type2: 'separateInstruction' };
    }
  }
  const wholeHistory = anchored && chatRanges.at(-1)?.end === 0
    && chatRanges.every((range, i) => !(promptSettings?.sendChatAsSystem && range.chatAsOriginalOnSystem) && range.start === (chatRanges[i - 1]?.end ?? null));
  const sourceSha256 = hashRawPreset(raw);

  const regexScripts: RegexScriptCreateDTO[] = [];
  let skippedRegex: readonly AtAtAction[] = [];
  if (Array.isArray(raw.regex) && raw.regex.length > 0) {
    const mapRes = mapRegex(raw.regex as any, {
      characterId: 'global-preset',
      scope: 'global',
      scopeId: null,
      folder: name,
    });
    skippedRegex = mapRes.skipped;
    for (const r of mapRes.rows) {
      regexScripts.push({
        name: r.name,
        find_regex: r.find_regex,
        replace_string: r.replace_string,
        flags: r.flags,
        placement: [...r.placement],
        scope: r.scope,
        scope_id: r.scope_id,
        target: r.target,
        min_depth: r.min_depth,
        max_depth: r.max_depth,
        trim_strings: [...r.trim_strings],
        run_on_edit: r.run_on_edit,
        substitute_macros: r.substitute_macros,
        disabled: r.disabled,
        sort_order: r.sort_order,
        description: r.description,
        folder: r.folder,
        metadata: r.metadata,
      });
    }
  }

  const model = typeof raw.aiModel === 'string' ? raw.aiModel : '';
  const separator = model.startsWith('novelai') || promptSettings?.trimStartNewChat ? '' : '[Start a new chat]';
  const squash = !model || model.startsWith('gpt') || model.startsWith('claude') ||
    model === 'openrouter' || model === 'reverse_proxy';
  let lumirealmMeta: LumirealmPresetMetadata | undefined;
  if (owned) {
    lumirealmMeta = {
      schemaVersion: PRESET_METADATA_SCHEMA_VERSION,
      prompt_owner: true,
      mode: 'owned-verbatim',
      ...(sourceCaptured ? { sourceCaptured: true, sourceSha256 } : {}),
      blockMeta,
      ...(wholeHistory ? {} : { chatRanges }),
      ...(typeof raw.templateDefaultVariables === 'string' ? { defaultVariables: raw.templateDefaultVariables } : {}),
      ...(postEndInnerFormat !== undefined ? { postEndInnerFormat } : {}),
      ...(promptSettings || !squash ? {
        promptSettings: { ...promptSettings, ...(!squash ? { squashSystemMessages: false } : {}) },
      } : {}),
      ...(legacyPrompts !== undefined ? { legacyPrompts } : {}),
    };
  } else if (sourceCaptured || !wholeHistory || typeof raw.templateDefaultVariables === 'string') {
    lumirealmMeta = {
      ...(sourceCaptured ? {
        schemaVersion: PRESET_METADATA_SCHEMA_VERSION,
        mode: 'legacy-translated' as const,
        sourceCaptured: true as const,
        sourceSha256,
        blockMeta,
      } : {}),
      ...(wholeHistory ? {} : { chatRanges }),
      ...(typeof raw.templateDefaultVariables === 'string' ? { defaultVariables: raw.templateDefaultVariables } : {}),
    };
  }

  const preset: UserPresetCreateDTO = {
    name,
    provider: 'loom',
    engine: 'classic',
    parameters: {
      samplerOverrides,
      completionSettings: {
        useSystemPrompt: true,
        squashSystemMessages: owned && squash,
        enableFunctionCalling: true,
        namesBehavior: 0,
      },
    },
    ...(owned ? {
      prompts: {
        promptBehavior: {
          newChatPrompt: separator, newGroupChatPrompt: separator,
          ownerHistory: promptSettings?.sendName ? 'all' : 'macros',
          ownerMessageFrame: true,
          includeNewChatPromptInHistory: true, emptySendNudge: '',
        },
        completionSettings: { squashSystemMessages: squash },
      },
    } : {}),
    prompt_order: blocks,
    metadata: {
      source: 'risupreset',
      risuPresetName: raw.name ?? name,
      ...(raw.aiModel ? { risuAiModel: raw.aiModel } : {}),
      ...(raw.subModel ? { risuSubModel: raw.subModel } : {}),
      promptVariables: defaultsByBlockId,
      ...(lumirealmMeta !== undefined ? { lumirealm: lumirealmMeta } : {}),
    },
  };

  return { preset, regexScripts, skippedRegex, blockMeta, sourceSha256 };
}
