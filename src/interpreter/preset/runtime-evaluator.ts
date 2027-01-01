import type { LorebookEntry, Message } from '../../core/cbs/index.js';
import { applyInjectMerge, readLoreDecorators } from '../../core/mappers/lorebook-decorators.js';
import { runPipeline, type RunPipelineInput } from '../evaluator/pipeline.js';
import type { VarReadRecorder } from '../evaluator/context.js';
import { keepMediaMacros } from '../evaluator/asset-macros.js';
import type { CardPromptFields } from '../../core/payload/types.js';
import { WHOLE_HISTORY, chatSlice, depthPart, roleParts, type PromptRole } from '../../core/preset/request-markers.js';
import {
  DEFAULT_COT_INSTRUCTION,
  parseRisuDefaultVariables,
  type LumirealmPresetMetadata,
  type OwnedPresetBlockMeta,
} from '../../core/preset/owned-metadata.js';
import { resolvePositionSlots } from '../../core/preset/position-slots.js';

export { resolvePositionSlots };

export interface ActivatedWorldInfoEntryView {
  readonly id?: string;
  readonly uid?: string;
  readonly world_book_id?: string;
  readonly book_source?: string | null;
  readonly slotName?: string;
  readonly sourceOrder?: number;
  readonly activationOrder?: number;
  readonly ownerData?: Readonly<Record<string, string>>;
  readonly comment?: string;
  readonly content: string;
  readonly position?: number;
  readonly depth?: number;
  readonly role?: string | null;
  readonly priority?: number;
  readonly order_value?: number;
  readonly outlet_name?: string | null;
  readonly constant?: boolean;
  readonly extensions?: Readonly<Record<string, unknown>>;
}

export interface PromptBlockSnapshotView {
  readonly id: string;
  readonly name?: string;
  readonly marker?: string | null;
  readonly role?: string;
  readonly position?: string;
  readonly depth?: number;
}

export interface ExtractedMessageFrame {
  readonly messages: readonly Message[];
  readonly greetingContent?: string;
  readonly greetingIndex?: number;
}

export function extractAuthorsNoteText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const content = (raw as { content?: unknown }).content;
    if (typeof content === 'string') return content;
  }
  return '';
}

export function resolveAuthorNoteMacro(note: string, preset?: LumirealmPresetMetadata | null): string {
  if (note) return note;
  // The authornote macro skips empty defaults, unlike getAuthorNoteDefaultText for a note block.
  let first: OwnedPresetBlockMeta | undefined;
  for (const item of Object.values(preset?.blockMeta ?? {})) {
    if (item.type === 'authornote' && item.defaultText && (!first || item.itemIndex < first.itemIndex)) first = item;
  }
  return first?.defaultText ?? '';
}

export function extractRisuMessageFrame(rawMessages: unknown): ExtractedMessageFrame {
  if (!Array.isArray(rawMessages)) return { messages: [] };
  const messages: Message[] = [];
  let greetingContent: string | undefined;
  let greetingIndex: number | undefined;

  for (const item of rawMessages) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (rec['hidden'] === true) continue;
    const content = typeof rec['content'] === 'string' ? rec['content'] : '';
    if (rec['is_greeting'] === true) {
      if (greetingContent === undefined) {
        greetingContent = content;
        if (typeof rec['greeting_index'] === 'number') {
          greetingIndex = rec['greeting_index'];
        }
      }
      continue;
    }
    const isUser = rec['is_user'] === true || rec['role'] === 'user';
    const role: Message['role'] = isUser
      ? 'user'
      : rec['role'] === 'system'
      ? 'system'
      : 'assistant';
    const createdAt = typeof rec['created_at'] === 'number' ? rec['created_at'] : 0;
    messages.push({ role, content, createdAt });
  }

  return {
    messages,
    ...(greetingContent !== undefined ? { greetingContent } : {}),
    ...(greetingIndex !== undefined ? { greetingIndex } : {}),
  };
}

function readPtSlotFromEntry(entry: ActivatedWorldInfoEntryView): { readonly name: string; readonly body: string } | null {
  const ext = entry.extensions;
  const content = typeof entry.content === 'string' ? entry.content : '';
  if (entry.slotName) return { name: entry.slotName, body: content };
  // Source rows already carry the interceptor's decision. Their body can begin with literal commands.
  if (entry.sourceOrder !== undefined) return null;
  const { position, remainingContent: body } = readLoreDecorators(content, ext?.['_risu_decorators']);
  const directPt = ext?.['_risu_position_pt'];
  if (typeof directPt === 'string' && directPt.length > 0) return { name: directPt, body };
  return position.startsWith('pt_') && position.length > 3 ? { name: position.slice(3), body } : null;
}

// loadLoreBookV3Prompt stably sorts by priority and then insertion order before reversing.
export function orderRisuLore<T extends ActivatedWorldInfoEntryView>(
  entries: readonly T[],
  phase: 'source' | 'activated' = 'activated',
): T[] {
  const books = new Map<string, number>();
  return entries.map((entry, fallbackIndex) => {
    const priority = entry.priority ?? entry.order_value ?? 0;
    const order = entry.order_value ?? priority;
    const index = entry.extensions?.['_risu_array_index'];
    // Risu appends chat lore and then modules. Array indices are local to a single book.
    const source = entry.extensions?.['_risu_module_id'] ? 2
      : entry.extensions?.['_risu_chat_local'] === true || entry.book_source === 'chat' ? 1 : 0;
    const bookId = entry.world_book_id ?? '';
    const book = books.get(bookId) ?? books.size;
    books.set(bookId, book);
    return { entry, order, priority, source, book, index: typeof index === 'number' ? index : fallbackIndex };
  }).sort((a, b) => {
    if (phase === 'source') return a.source - b.source || a.book - b.book || a.index - b.index;
    // A recursive hit can activate an earlier row on the next scan of the book.
    return b.order - a.order || b.priority - a.priority
      || (a.entry.activationOrder ?? Number.MAX_SAFE_INTEGER) - (b.entry.activationOrder ?? Number.MAX_SAFE_INTEGER)
      || a.source - b.source || b.book - a.book || a.index - b.index;
  })
    .map(row => row.entry);
}

export function mergeActivatedLore(
  entries: readonly ActivatedWorldInfoEntryView[],
): readonly ActivatedWorldInfoEntryView[] {
  if (!entries.some(e => e.ownerData?.injectLore !== undefined)) return entries;
  const ordered = orderRisuLore(entries);
  const targets = new Map<string, ActivatedWorldInfoEntryView>();
  const merged = new Map<ActivatedWorldInfoEntryView, string>();
  for (const entry of ordered) {
    if (entry.ownerData?.injectLore !== undefined) continue;
    // Risu numbers the concatenated books before activation, including rows absent from this snapshot.
    const index = entry.sourceOrder ?? entry.extensions?.['_risu_array_index'];
    if (!entry.comment && typeof index !== 'number') continue;
    const source = entry.comment || `lorebook ${index}`;
    if (!targets.has(source)) targets.set(source, entry);
  }
  for (const { ownerData, content } of ordered) {
    if (ownerData?.injectLore === undefined) continue;
    const { injectLore, operation, param } = ownerData;
    const target = targets.get(injectLore);
    if (!target) continue;
    if (operation !== 'append' && operation !== 'prepend' && operation !== 'replace') {
      throw new TypeError('Unknown inject_lore operation in activated World Info');
    }
    const current = merged.get(target) ?? target.content;
    merged.set(target, applyInjectMerge(current, content, operation, param ?? ''));
  }
  return entries.filter(e => e.ownerData?.injectLore === undefined).map(entry =>
    merged.has(entry) ? { ...entry, content: merged.get(entry)! } : entry);
}

export function extractPositionPtFromActivatedEntries(
  entries: readonly ActivatedWorldInfoEntryView[],
): Record<string, string> {
  const slots = new Map<ActivatedWorldInfoEntryView, { name: string; body: string }>();
  for (const entry of entries) {
    const slot = readPtSlotFromEntry(entry);
    if (slot) slots.set(entry, slot);
  }
  const buckets = new Map<string, string[]>();
  for (const entry of orderRisuLore([...slots.keys()]).reverse()) {
    const { name, body } = slots.get(entry)!;
    const parts = buckets.get(name) ?? [];
    parts.push(body);
    buckets.set(name, parts);
  }
  return Object.fromEntries([...buckets].map(([name, parts]) => [name, parts.join('\n')]));
}

// Risu sendChat uses string replacement, including JavaScript's dollar substitutions.
export function replaceSlotOnce(template: string, replacement: string): string {
  return template.replace('{{slot}}', replacement);
}

export function toRisuPromptBlockRole(role: string | undefined): 'system' | 'user' | 'bot' {
  if (role === 'user') return 'user';
  if (role === 'assistant' || role === 'bot' || role === 'char') return 'bot';
  return 'system';
}

export interface OwnedPresetBlockEvalInput {
  readonly card?: CardPromptFields & { readonly utilityBot?: boolean };
  readonly worldInfoContent?: string;
  readonly activatedEntries?: readonly ActivatedWorldInfoEntryView[];
  readonly frameVarSink?: RunPipelineInput['localVarSink'];
  readonly template: string;
  readonly promptBlock?: PromptBlockSnapshotView;
  readonly blockMeta?: OwnedPresetBlockMeta;
  readonly presetMeta?: LumirealmPresetMetadata | null;
  readonly chatId: string;
  readonly userId?: string;
  readonly characterId?: string;
  readonly userName: string;
  readonly charName: string;
  readonly personaText: string;
  readonly personaImage?: string;
  readonly authorsNote: string;
  readonly memoryContent?: string;
  readonly character: RunPipelineInput['character'];
  readonly chat: RunPipelineInput['chat'];
  readonly variables: RunPipelineInput['variables'];
  readonly scriptstateDefaults?: Readonly<Record<string, string>>;
  readonly system?: RunPipelineInput['system'];
  readonly screenWidth?: number;
  readonly screenHeight?: number;
  readonly legacyMediaFindings?: boolean;
  readonly lorebook?: readonly LorebookEntry[];
  readonly modulesByNamespace?: Readonly<Record<string, readonly string[]>>;
  readonly positionPt: Readonly<Record<string, string>>;
  readonly recorder?: VarReadRecorder;
}

function inferBlockType(
  blockMeta: OwnedPresetBlockMeta | undefined,
  promptBlock: PromptBlockSnapshotView | undefined,
): string {
  if (blockMeta?.type) return blockMeta.type;
  switch (promptBlock?.marker) {
    case 'char_description':
      return 'description';
    case 'persona_description':
      return 'persona';
    case 'jailbreak':
      return 'jailbreak';
    case 'world_info_before':
    case 'world_info_after':
      return 'lorebook';
    default:
      return 'plain';
  }
}

// A prompt that starts without a role tag is a system prompt.
function splitRolePrompt(text: string): string {
  const parts = (text.startsWith('@@') ? text : '@@system\n' + text).split(/@@@?(user|assistant|system)\n/);
  const out: { role: PromptRole; content: string }[] = [];
  for (let i = 1; i < parts.length; i += 2) out.push({ role: parts[i] as PromptRole, content: parts[i + 1]!.trim() });
  return out.length === 1 && out[0]!.role === 'system' ? out[0]!.content : out.length ? roleParts(out) : '';
}

const PREBUILT_ASSET_COMMAND = `
<Image Tag Instruction>Insert HTML image tags between paragraphs based on context.
Set src as keywords from the list below that matches current character, outfit, situation sentiment and etc.
print as many different images as possible. Use only available keywords.
if there are no matching keywords, try to put clostest matching image src.
try to put at least 1 image per output.
<keywords>{{join::{{chardisplayasset}}::,}}</keywords>
Example: <img src="{{ele::{{chardisplayasset}}::0}}">
<Image Tag Instruction>
`;

export function evaluateOwnedPresetBlock(input: OwnedPresetBlockEvalInput): string {
  const { template, promptBlock, blockMeta, presetMeta, positionPt } = input;
  const blockType = inferBlockType(blockMeta, promptBlock);
  const presetDefaults = parseRisuDefaultVariables(presetMeta?.defaultVariables);
  const promptSettings = presetMeta?.promptSettings;
  const jailbreakEnabled = promptSettings?.jailbreakToggle === true;
  const cotEnabled = promptSettings?.chainOfThought === true;

  const basePipeline: Omit<RunPipelineInput, 'template'> = {
    phase: input.frameVarSink ? 'commit' : 'display',
    ...(input.frameVarSink ? { runVar: true, localVarSink: input.frameVarSink } : {}),
    visualize: false,
    reparseMacroResults: false,
    suppressVarPersist: true,
    chatId: input.chatId,
    ...(input.userId !== undefined ? { userId: input.userId } : {}),
    ...(input.characterId !== undefined ? { characterId: input.characterId } : {}),
    userName: input.userName,
    charName: input.charName,
    ...(input.card?.nickname ? { nickname: input.card.nickname } : {}),
    ...(input.personaText ? { personaText: input.personaText } : {}),
    ...(input.personaImage ? { personaImage: input.personaImage } : {}),
    character: {
      ...input.character,
      prebuiltAssetCommand: input.card?.prebuiltAssetCommand === true,
      authorsNote: resolveAuthorNoteMacro(input.authorsNote || input.character.authorsNote || '', presetMeta),
    },
    chat: input.chat,
    variables: input.variables,
    ...(input.scriptstateDefaults && Object.keys(input.scriptstateDefaults).length > 0
      ? { scriptstateDefaults: input.scriptstateDefaults }
      : {}),
    ...(Object.keys(presetDefaults).length > 0 ? { presetDefaultVariables: presetDefaults } : {}),
    ...(input.system ? { system: input.system } : {}),
    ...(input.screenWidth !== undefined ? { screenWidth: input.screenWidth } : {}),
    ...(input.screenHeight !== undefined ? { screenHeight: input.screenHeight } : {}),
    ...(input.legacyMediaFindings !== undefined ? { legacyMediaFindings: input.legacyMediaFindings } : {}),
    ...(input.lorebook ? { lorebook: input.lorebook } : {}),
    ...(input.modulesByNamespace ? { modulesByNamespace: input.modulesByNamespace } : {}),
    currentMessageIndexOverride: -1,
    jailbreakToggle: jailbreakEnabled,
  };

  const pipelineOpts = { resolveLeaf: keepMediaMacros, ...(input.recorder ? { recorder: input.recorder } : {}) };

  const evalCbs = (
    text: string,
    opts?: { readonly withPos?: boolean; readonly blockRole?: 'system' | 'user' | 'bot' },
  ): string => {
    const prepared = opts?.withPos ? resolvePositionSlots(text, positionPt, 5) : text;
    return runPipeline(
      {
        ...basePipeline,
        ...(opts?.blockRole !== undefined ? { promptBlockRole: opts.blockRole } : {}),
        template: prepared,
      },
      pipelineOpts,
    );
  };

  // positionParser consumes the reversed active list after inject_lore has edited its targets.
  const location = blockType === 'plain' ? blockMeta?.type2 : blockType;
  const injections = location ? input.activatedEntries?.filter(e => e.ownerData?.injectAt === location) : undefined;
  const ordered = injections?.length ? orderRisuLore(injections).reverse() : [];
  const positionParser = (text: string): string => {
    for (const { ownerData, content } of ordered) {
      const operation = ownerData?.operation;
      if (operation !== 'append' && operation !== 'prepend' && operation !== 'replace') {
        throw new TypeError('Unknown inject_at operation in activated World Info');
      }
      text = applyInjectMerge(text, content, operation, ownerData?.param ?? '');
    }
    return resolvePositionSlots(text, positionPt, 5);
  };

  const legacy = presetMeta?.legacyPrompts !== undefined;
  // Risu gives a utility bot a fixed template without the prompts of the preset.
  const utility = input.card?.utilityBot === true && !promptSettings?.utilOverride;

  if (input.worldInfoContent !== undefined) {
    const body = evalCbs(input.worldInfoContent, { withPos: true });
    return blockType === 'description' && template && !utility
      ? replaceSlotOnce(evalCbs(positionParser(template)), body)
      : body;
  }

  if (utility && ['persona', 'authornote', 'memory', 'jailbreak', 'cot', 'chatML', 'plain'].includes(blockType)) return '';

  const globalNote = (note: string): string => {
    const override = input.character.postHistoryInstructions;
    const content = override ? positionParser(override).replaceAll('{{original}}', note) : note;
    return input.card?.prebuiltAssetCommand && !template.includes('{{//@customimageinstruction}}')
      ? content + PREBUILT_ASSET_COMMAND : content;
  };

  switch (blockType) {
    case 'description': {
      const rawDesc = input.character.description ?? '';
      const rawPersonality = input.character.personality ?? '';
      const rawScenario = input.character.scenario ?? '';
      const prefix = promptSettings?.promptPreprocess ? (promptSettings.descriptionPrefix ?? '') : '';
      let base = evalCbs(prefix + rawDesc);
      if (rawPersonality) {
        base += evalCbs('\n\nDescription of {{char}}: ' + rawPersonality);
      }
      if (rawScenario) {
        base += evalCbs('\n\nCircumstances and context of the dialogue: ' + rawScenario);
      }
      if (utility) return promptBlock?.role && promptBlock.role !== 'system' ? roleParts([{ role: 'system', content: base }]) : base;
      if (template) {
        return replaceSlotOnce(evalCbs(positionParser(template)), base);
      }
      return base;
    }

    case 'persona': {
      if (!input.personaText) return '';
      const parsedPersona = evalCbs(input.personaText);
      if (template) {
        return replaceSlotOnce(evalCbs(positionParser(template)), parsedPersona);
      }
      return parsedPersona;
    }

    case 'authornote': {
      const firstNote = Object.values(presetMeta?.blockMeta ?? {})
        .filter(meta => meta.type === 'authornote')
        .sort((a, b) => a.itemIndex - b.itemIndex)[0] ?? blockMeta;
      const rawNote = input.authorsNote || firstNote?.defaultText;
      if (!rawNote) return '';
      const parsedNote = evalCbs(rawNote);
      const slotValue = parsedNote || blockMeta?.defaultText || '';
      if (template) {
        return replaceSlotOnce(evalCbs(positionParser(template)), slotValue);
      }
      return parsedNote;
    }

    case 'memory': {
      const memoryText = input.memoryContent ?? '';
      if (!memoryText) return '';
      if (template) {
        return replaceSlotOnce(evalCbs(template, { withPos: false }), memoryText);
      }
      return memoryText;
    }

    case 'postEverything': {
      const parts: string[] = utility ? [evalCbs(globalNote(''))].filter(text => text.trim()) : [];
      if (blockMeta?.type2 !== 'separateInstruction') {
        if (cotEnabled && !promptSettings?.customChainOfThought) parts.push(DEFAULT_COT_INSTRUCTION);
        if (input.card?.viewInstruction) parts.push(input.card.viewInstruction);
      }
      if (template.trim().length > 0) {
        parts.push(evalCbs(template, { withPos: true }));
      }
      if (presetMeta?.postEndInnerFormat) {
        parts.push(presetMeta.postEndInnerFormat);
      }
      const depthPrompt = input.card?.depthPrompt;
      return parts.join('\n\n') + (utility ? WHOLE_HISTORY : '')
        + (depthPrompt ? depthPart(depthPrompt.depth, evalCbs(depthPrompt.prompt)) : '');
    }

    case 'defaultInstruction':
      return [cotEnabled ? evalCbs(template) : '', input.card?.viewInstruction ?? ''].filter(Boolean).join('\n\n');

    case 'chat':
      return blockMeta?.rangeIndex !== undefined && !utility ? chatSlice(blockMeta.rangeIndex) : '';

    case 'history':
    case 'chatML':
      return evalCbs(template);

    case 'jailbreak':
    case 'cot':
    case 'plain':
    default: {
      if (blockType === 'jailbreak' && !jailbreakEnabled) return '';
      if (blockType === 'cot' && !cotEnabled) return '';
      const type2 = blockMeta?.type2 ?? 'normal';
      if (legacy) {
        // Without a prompt template Risu skips lore slots and splits these three prompts by role.
        let content = template;
        if (type2 === 'main') {
          content = input.character.mainPrompt?.replaceAll('{{original}}', template) || template;
          if (promptSettings?.promptPreprocess && promptSettings.additionalPrompt) content += '\n' + promptSettings.additionalPrompt;
        } else if (type2 === 'globalNote') {
          content = input.character.postHistoryInstructions?.replaceAll('{{original}}', template) || template;
        }
        return splitRolePrompt(evalCbs(content));
      }
      const blockRole = promptBlock || blockType === 'jailbreak' || blockType === 'cot'
        ? toRisuPromptBlockRole(promptBlock?.role) : undefined;
      let content = positionParser(template);
      if (type2 === 'globalNote') content = globalNote(content);
      return evalCbs(content, { withPos: false, ...(blockRole !== undefined ? { blockRole } : {}) });
    }
  }
}
