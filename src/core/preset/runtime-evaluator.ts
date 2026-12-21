import type { LorebookEntry, Message } from '../cbs/index.js';
import { applyInjectMerge, readLoreDecorators } from '../mappers/lorebook-decorators.js';
import { runPipeline, type RunPipelineInput } from '../../interpreter/evaluator/pipeline.js';
import type { VarReadRecorder } from '../../interpreter/evaluator/context.js';
import {
  DEFAULT_COT_INSTRUCTION,
  parseRisuDefaultVariables,
  type LumirealmPresetMetadata,
  type OwnedPresetBlockMeta,
} from './owned-metadata.js';
import { parseChatML } from './chat-ml.js';
import { resolvePositionSlots } from './position-slots.js';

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

export function toOpenAiRole(role: string | undefined): 'system' | 'user' | 'assistant' {
  if (role === 'user') return 'user';
  if (role === 'assistant' || role === 'bot' || role === 'char') return 'assistant';
  return 'system';
}

export interface OwnedPresetBlockEvalInput {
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
    ...(input.personaText ? { personaText: input.personaText } : {}),
    ...(input.personaImage ? { personaImage: input.personaImage } : {}),
    character: {
      ...input.character,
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

  const pipelineOpts = input.recorder ? { recorder: input.recorder } : undefined;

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

  if (input.worldInfoContent !== undefined) {
    const body = evalCbs(input.worldInfoContent, { withPos: true });
    return blockType === 'description' && template
      ? replaceSlotOnce(evalCbs(positionParser(template)), body)
      : body;
  }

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
      const parts: string[] = [];
      if (blockMeta?.type2 !== 'separateInstruction' && cotEnabled && !promptSettings?.customChainOfThought) {
        parts.push(DEFAULT_COT_INSTRUCTION);
      }
      if (template.trim().length > 0) {
        parts.push(evalCbs(template, { withPos: true }));
      }
      if (presetMeta?.postEndInnerFormat) {
        parts.push(presetMeta.postEndInnerFormat);
      }
      return parts.join('\n\n');
    }

    case 'defaultInstruction':
      return cotEnabled ? evalCbs(template) : '';

    case 'history':
    case 'chatML':
      return evalCbs(template);

    case 'jailbreak':
    case 'cot':
    case 'plain':
    default: {
      if (blockType === 'jailbreak' && !jailbreakEnabled) return '';
      if (blockType === 'cot' && !cotEnabled) return '';
      const blockRole = promptBlock || blockType === 'jailbreak' || blockType === 'cot'
        ? toRisuPromptBlockRole(promptBlock?.role) : undefined;
      let content = positionParser(template);
      const type2 = blockMeta?.type2 ?? 'normal';
      if (type2 === 'globalNote' && input.character.postHistoryInstructions) {
        const override = positionParser(input.character.postHistoryInstructions);
        content = override.replaceAll('{{original}}', content);
      } else if (
        type2 === 'main' &&
        input.character.mainPrompt &&
        presetMeta?.legacyPrompts !== undefined
      ) {
        content = input.character.mainPrompt.replaceAll('{{original}}', content);
      }
      return evalCbs(content, { withPos: false, ...(blockRole !== undefined ? { blockRole } : {}) });
    }
  }
}

export interface RisuPromptTemplateItem {
  readonly type: string;
  readonly type2?: string;
  readonly role?: string;
  readonly role2?: string;
  readonly text?: string;
  readonly innerFormat?: string;
  readonly defaultText?: string;
  readonly rangeStart?: number;
  readonly rangeEnd?: number | 'end';
  readonly chatAsOriginalOnSystem?: boolean;
}

export interface RisuPromptLoreInput {
  readonly key: string;
  readonly secondkey?: string;
  readonly content: string;
  readonly comment?: string;
  readonly insertorder: number;
  readonly alwaysActive?: boolean;
  readonly selective?: boolean;
  readonly useRegex?: boolean;
}

export interface RisuPromptAssemblyInput {
  readonly chatId?: string;
  readonly characterId?: string;
  readonly character: {
    readonly name: string;
    readonly desc: string;
    readonly personality?: string;
    readonly scenario?: string;
    readonly firstMessage?: string;
    readonly replaceGlobalNote?: string;
    readonly defaultVariables?: string;
  };
  readonly userName?: string;
  readonly personaPrompt?: string;
  readonly chatNote?: string;
  readonly globalVars?: Readonly<Record<string, string>>;
  readonly scriptstate?: Readonly<Record<string, string>>;
  readonly templateDefaultVariables?: string;
  readonly postEndInnerFormat?: string;
  readonly lorebook?: readonly RisuPromptLoreInput[];
  readonly promptTemplate: readonly RisuPromptTemplateItem[];
  readonly messages?: readonly { readonly role: 'user' | 'assistant'; readonly content: string }[];
  readonly trimStartNewChat?: boolean;
  readonly promptSettings?: { readonly sendChatAsSystem?: boolean };
}

export interface RisuAssembledMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

interface InternalPromptMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  memo?: string;
  name?: string;
}

function normalizeScanText(text: string): string {
  return text
    .replace(/\{\{\/\/(.+?)\}\}/g, '')
    .replace(/\{\{comment:(.+?)\}\}/g, '')
    .toLowerCase()
    .replace(/\s+/g, '');
}

function matchesLoreKeys(
  haystack: string,
  keysRaw: string,
  useRegex: boolean,
): boolean {
  const keys = keysRaw.split(',').map((k) => k.trim()).filter((k) => k.length > 0);
  if (keys.length === 0) return false;
  if (useRegex) {
    const raw = keys[0]!;
    const match = /^\/([\s\S]*)\/([dgimsuvy]*)$/.exec(raw);
    if (!match) return false;
    return new RegExp(match[1]!, match[2]!).test(haystack);
  }
  const normalizedHaystack = normalizeScanText(haystack);
  return keys.some((k) => normalizedHaystack.includes(normalizeScanText(k)));
}

function activateTemplateLorebook(
  lorebook: readonly RisuPromptLoreInput[],
  messages: readonly { readonly role: 'user' | 'assistant'; readonly content: string }[],
): {
  readonly normal: readonly { readonly role: 'system' | 'user' | 'assistant'; readonly prompt: string }[];
  readonly beforeDesc: readonly { readonly role: 'system' | 'user' | 'assistant'; readonly prompt: string }[];
  readonly afterDesc: readonly { readonly role: 'system' | 'user' | 'assistant'; readonly prompt: string }[];
  readonly positionPt: Record<string, string>;
} {
  const scanText = messages.map((m) => m.content).join('\n');
  const active: Array<{
    readonly pos: string;
    readonly role: 'system' | 'user' | 'assistant';
    readonly prompt: string;
    readonly order: number;
  }> = [];

  for (const entry of lorebook) {
    if (!entry.alwaysActive && !entry.key) continue;
    let matched = entry.alwaysActive === true;
    if (!matched) {
      matched = matchesLoreKeys(scanText, entry.key, entry.useRegex === true);
      if (matched && entry.selective && entry.secondkey) {
        matched = matchesLoreKeys(scanText, entry.secondkey, entry.useRegex === true);
      }
    }
    if (!matched) continue;

    const parsed = readLoreDecorators(entry.content);
    const { position: pos, role } = parsed;
    active.push({ pos, role, prompt: parsed.remainingContent, order: entry.insertorder });
  }

  const ordered = [...active].sort((a, b) => b.order - a.order).reverse();
  const ptBuckets = new Map<string, string[]>();
  const normal: Array<{ role: 'system' | 'user' | 'assistant'; prompt: string }> = [];
  const beforeDesc: Array<{ role: 'system' | 'user' | 'assistant'; prompt: string }> = [];
  const afterDesc: Array<{ role: 'system' | 'user' | 'assistant'; prompt: string }> = [];

  for (const item of ordered) {
    if (item.pos.startsWith('pt_')) {
      const name = item.pos.slice(3);
      const list = ptBuckets.get(name) ?? [];
      list.push(item.prompt);
      ptBuckets.set(name, list);
    } else if (item.pos === '') {
      normal.push({ role: item.role, prompt: item.prompt });
    } else if (item.pos === 'before_desc') {
      beforeDesc.unshift({ role: item.role, prompt: item.prompt });
    } else if (item.pos === 'after_desc' || item.pos === 'personality' || item.pos === 'scenario') {
      afterDesc.push({ role: item.role, prompt: item.prompt });
    }
  }

  const positionPt: Record<string, string> = {};
  for (const [name, parts] of ptBuckets) {
    positionPt[name] = parts.join('\n');
  }
  return { normal, beforeDesc, afterDesc, positionPt };
}

// Multi-block assembly matching Risu's sendChat promptTemplate loop using evaluateOwnedPresetBlock.
export function assembleRisuPromptTemplate(input: RisuPromptAssemblyInput): RisuAssembledMessage[] {
  const rawMessages = input.messages ?? [];
  const risuMessages: Message[] = rawMessages.map((m) => ({
    role: m.role,
    content: m.content,
    createdAt: 0,
  }));
  const charDefaults = parseRisuDefaultVariables(input.character.defaultVariables);
  const presetMeta: LumirealmPresetMetadata = {
    schemaVersion: 1,
    prompt_owner: true,
    mode: 'owned-verbatim',
    ...(input.templateDefaultVariables !== undefined ? { defaultVariables: input.templateDefaultVariables } : {}),
    ...(input.postEndInnerFormat !== undefined ? { postEndInnerFormat: input.postEndInnerFormat } : {}),
  };

  const lore = activateTemplateLorebook(input.lorebook ?? [], rawMessages);
  const baseEvalInput = {
    chatId: input.chatId ?? 'preset-assembly',
    characterId: input.characterId ?? 'preset-char',
    userName: input.userName ?? 'User',
    charName: input.character.name,
    personaText: input.personaPrompt ?? '',
    authorsNote: input.chatNote ?? '',
    character: {
      description: input.character.desc,
      personality: input.character.personality ?? '',
      scenario: input.character.scenario ?? '',
      firstMessage: input.character.firstMessage ?? '',
      postHistoryInstructions: input.character.replaceGlobalNote ?? '',
    },
    chat: {
      messageCount: risuMessages.length + 1,
      messages: risuMessages,
    },
    variables: {
      ...(input.scriptstate ? { local: input.scriptstate } : {}),
      ...(input.globalVars ? { global: input.globalVars } : {}),
    },
    scriptstateDefaults: charDefaults,
    presetMeta,
    positionPt: lore.positionPt,
  };

  const evalPlainCbs = (text: string, withPos: boolean): string =>
    evaluateOwnedPresetBlock({
      ...baseEvalInput,
      template: withPos ? resolvePositionSlots(text, lore.positionPt, 5) : text,
      blockMeta: { itemIndex: -1, type: 'plain', type2: 'normal', baselineSha256: '' },
    });

  const normalLoreMessages: InternalPromptMessage[] = lore.normal.map((entry) => ({
    role: entry.role,
    content: evalPlainCbs(entry.prompt, true),
  }));
  const beforeDescMessages: InternalPromptMessage[] = lore.beforeDesc.map((entry) => ({
    role: entry.role,
    content: evalPlainCbs(entry.prompt, true),
  }));
  const afterDescMessages: InternalPromptMessage[] = lore.afterDesc.map((entry) => ({
    role: entry.role,
    content: evalPlainCbs(entry.prompt, true),
  }));

  const chatHistoryMessages: InternalPromptMessage[] = [];
  if (!input.trimStartNewChat) {
    chatHistoryMessages.push({ role: 'system', content: '[Start a new chat]', memo: 'NewChat' });
  }
  if (input.character.firstMessage) {
    const parsedGreeting = evalPlainCbs(input.character.firstMessage, false);
    if (parsedGreeting.trim().length > 0) {
      chatHistoryMessages.push({ role: 'assistant', content: parsedGreeting });
    }
  }
  for (const msg of rawMessages) {
    const parsed = evalPlainCbs(msg.content, false);
    if (parsed.trim().length > 0) {
      chatHistoryMessages.push({ role: msg.role, content: parsed });
    }
  }

  const template: RisuPromptTemplateItem[] = [...input.promptTemplate];
  if (!template.some((item) => item.type === 'postEverything')) {
    template.push({ type: 'postEverything' });
  }

  const formated: InternalPromptMessage[] = [];
  const pushPrompts = (items: readonly InternalPromptMessage[]): void => {
    for (const item of items) {
      if (!item.content.trim()) continue;
      if (item.role === 'system') {
        const last = formated.at(-1);
        if (last && last.role === 'system' && last.memo === item.memo && last.name === item.name) {
          last.content += '\n\n' + item.content;
        } else {
          formated.push({ ...item });
        }
      } else {
        formated.push({ ...item });
      }
    }
  };

  const authorNote = input.chatNote || template.find(card => card.type === 'authornote')?.defaultText;

  for (let i = 0; i < template.length; i++) {
    const card = template[i]!;
    switch (card.type) {
      case 'description': {
        const inner = card.innerFormat ?? '';
        const baseContent = evaluateOwnedPresetBlock({
          ...baseEvalInput,
          template: inner,
          blockMeta: { itemIndex: i, type: 'description', ...(card.role2 ? { role2: card.role2 } : {}), baselineSha256: '' },
        });
        const baseRole = card.role2 ? toOpenAiRole(card.role2) : 'system';
        const descMsgs: InternalPromptMessage[] = [];
        for (const loreMsg of beforeDescMessages) {
          const content = inner
            ? replaceSlotOnce(evalPlainCbs(inner, true), loreMsg.content)
            : loreMsg.content;
          descMsgs.push({ role: loreMsg.role, content });
        }
        descMsgs.push({ role: baseRole, content: baseContent });
        for (const loreMsg of afterDescMessages) {
          const content = inner
            ? replaceSlotOnce(evalPlainCbs(inner, true), loreMsg.content)
            : loreMsg.content;
          descMsgs.push({ role: loreMsg.role, content });
        }
        pushPrompts(descMsgs);
        break;
      }

      case 'persona': {
        const content = evaluateOwnedPresetBlock({
          ...baseEvalInput,
          template: card.innerFormat ?? '',
          blockMeta: { itemIndex: i, type: 'persona', ...(card.role2 ? { role2: card.role2 } : {}), baselineSha256: '' },
        });
        pushPrompts([{ role: card.role2 ? toOpenAiRole(card.role2) : 'system', content }]);
        break;
      }

      case 'authornote': {
        if (!authorNote) break;
        const content = evaluateOwnedPresetBlock({
          ...baseEvalInput,
          authorsNote: authorNote,
          template: card.innerFormat ?? '',
          blockMeta: {
            itemIndex: i,
            type: 'authornote',
            ...(card.role2 ? { role2: card.role2 } : {}),
            defaultText: card.defaultText ?? '',
            baselineSha256: '',
          },
        });
        pushPrompts([{ role: card.role2 ? toOpenAiRole(card.role2) : 'system', content }]);
        break;
      }

      case 'lorebook': {
        pushPrompts(normalLoreMessages);
        break;
      }

      case 'postEverything': {
        const content = evaluateOwnedPresetBlock({
          ...baseEvalInput,
          template: '',
          blockMeta: { itemIndex: i, type: 'postEverything', baselineSha256: '' },
        });
        pushPrompts([{ role: 'system', content }]);
        break;
      }

      case 'chatML': {
        pushPrompts(parseChatML(card.text ?? '').map(({ role, content }, partIndex) => ({
          role,
          content: evaluateOwnedPresetBlock({
            ...baseEvalInput, template: content,
            blockMeta: { itemIndex: i, partIndex, type: 'chatML', baselineSha256: '' },
          }),
        })));
        break;
      }

      case 'plain':
      case 'jailbreak':
      case 'cot': {
        const role = toOpenAiRole(card.role);
        const content = evaluateOwnedPresetBlock({
          ...baseEvalInput,
          template: card.text ?? '',
          promptBlock: { id: `t2-${i}`, role },
          blockMeta: {
            itemIndex: i,
            type: card.type,
            ...(card.type2 ? { type2: card.type2 } : {}),
            baselineSha256: '',
          },
        });
        pushPrompts([{ role, content }]);
        break;
      }

      case 'chat': {
        const len = chatHistoryMessages.length;
        let start = card.rangeStart ?? 0;
        let end = card.rangeEnd === 'end' || card.rangeEnd === undefined ? len : card.rangeEnd;
        if (start === -1000) {
          start = 0;
          end = len;
        }
        if (start < 0) start = Math.max(0, len + start);
        if (end < 0) end = Math.max(0, len + end);
        if (start < end) {
          const slice = chatHistoryMessages.slice(start, end);
          pushPrompts(input.promptSettings?.sendChatAsSystem && !card.chatAsOriginalOnSystem
            ? slice.map((message): InternalPromptMessage => message.role === 'system' ? message
              : { role: 'system', content: message.role + ': ' + message.content })
            : slice);
        }
        break;
      }

      case 'cache':
      default:
        break;
    }
  }

  return formated.map((m) => ({ role: m.role, content: m.content.trim() }));
}
