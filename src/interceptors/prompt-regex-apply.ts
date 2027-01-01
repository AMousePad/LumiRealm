declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

import { readEffectiveGlobals } from '../state/variables/toggle-preferences.js';
import { baseToggleValues } from '../state/variables/preset-toggle-values.js';
import { overridingToggleValues } from '../state/variables/local-toggles.js';
import { PRESET_REGEX_SUSPENDED_KEY, selectPresetScopedRegexRows } from '../state/regex/preset-regex-activation.js';
import type { ActiveCard } from '../interpreter/dispatch.js';
import type { StoredRisuCard } from '../core/payload/types.js';
import type { RunPipelineInput, PipelinePhase } from '../interpreter/evaluator/pipeline.js';
import { runPipeline } from '../interpreter/evaluator/pipeline.js';
import { applyRegexScriptsCore, type RegexCoreScript } from '../core/regex/regex-core.js';
import { risuRuleFields } from '../core/regex/regex-apply.js';
import { getActiveAssetIndexes } from '../interpreter/asset-cache.js';
import { getScreenDims } from '../interpreter/screen-dims-cache.js';
import { imageUrlFromId } from '../interpreter/image-cache.js';
import { getDecoratorBuffers as readDecoratorBuffers } from '../interpreter/decorator-buffers.js';
import { getActiveLorebook } from '../state/lorebook/lorebook-cache.js';
import { readLocalLore } from '../interpreter/runtime/local-lore.js';
import { lumiEntryToRisuLore } from '../state/lorebook/lorebook-fetch.js';
import { getCachedMessages } from '../interpreter/messages-cache.js';
import type { LlmMessage } from '../adapters/spindle-extras.js';
import type { RisuCompatSettings } from '../state/settings/settings-store.js';
import { toRisuFirstMessageIndex } from '../interpreter/greeting-index.js';

const PROMPT_REGEX_PHASE: PipelinePhase = 'commit';

export interface PromptRegexApplyDeps {
  readonly activeCardByChat: Map<string, ActiveCard>;
  readonly getCachedSettingsSync: (userId: string | undefined) => RisuCompatSettings;
  readonly modulesByNamespaceFromCard: (
    card: StoredRisuCard,
  ) => Readonly<Record<string, readonly string[]>> | null;
  readonly log: {
    readonly info: (m: string) => void;
    readonly warn: (m: string) => void;
    readonly error: (m: string) => void;
    readonly debug: (m: string) => void;
  };
  readonly errMsg: (e: unknown) => string;
}

export type PrebuiltPipelineInput = Omit<RunPipelineInput, 'template'>;

async function fetchMessages(
  chatId: string,
  log: PromptRegexApplyDeps['log'],
  errMsg: PromptRegexApplyDeps['errMsg'],
): Promise<readonly {
  id: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  greetingIndex?: number;
}[]> {
  try {
    const msgs = await spindle.chat.getMessages(chatId);
    return msgs.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      ...(typeof m.extra?.greeting_index === 'number'
        ? { greetingIndex: m.extra.greeting_index }
        : {}),
    }));
  } catch (err) {
    log.error(`prompt-regex fetchMessages chat=${chatId} failed: ${errMsg(err)}`);
    return [];
  }
}

export async function buildBackendPipelineInput(
  chatId: string,
  characterId: string,
  userId: string,
  deps: PromptRegexApplyDeps,
  personaId?: string,
): Promise<PrebuiltPipelineInput> {
  const { log, errMsg } = deps;
  const personaFetch =
    personaId !== undefined
      ? spindle.personas.get(personaId, userId).catch(() => null)
      : spindle.personas.getActive(userId).catch(() => null);
  const [chat, character, messages, persona] = await Promise.all([
    spindle.chats.get(chatId, userId),
    spindle.characters.get(characterId, userId),
    fetchMessages(chatId, log, errMsg),
    personaFetch,
  ]);

  const metadata = (chat?.metadata ?? {}) as {
    macro_variables?: {
      local?: Record<string, string>;
      global?: Record<string, string>;
    };
    chat_variables?: Record<string, string>;
    activeGreetingIndex?: number;
  };
  const mv = metadata.macro_variables ?? {};
  const chatVars = metadata.chat_variables;

  const lastMessageId = messages.length === 0 ? -1 : messages.length - 1;
  const assistantTail = [...messages].reverse().find((m) => m.role === 'assistant');
  const userTail = [...messages].reverse().find((m) => m.role === 'user');
  const assetIndexes = getActiveAssetIndexes(chatId);
  const activeCard = deps.activeCardByChat.get(chatId)?.card;
  const scriptstateDefaults = activeCard?.risuPayload.scriptstate_defaults;
  const screenDims = getScreenDims(userId);
  const cachedMessages = getCachedMessages(chatId);
  const activeLore = getActiveLorebook(chatId, readLocalLore(chat?.metadata ?? {}).map(lumiEntryToRisuLore));
  const selectedGreeting =
    messages.length > 0 && messages[0]!.role !== 'user'
      ? messages[0]!.content
      : undefined;

  const charImageUrl = imageUrlFromId(
    (character as { image_id?: unknown } | null | undefined)?.image_id as string | null | undefined,
  );
  const personaImageUrl = imageUrlFromId(
    (persona as { image_id?: unknown } | null | undefined)?.image_id as string | null | undefined,
  );

  return {
    phase: PROMPT_REGEX_PHASE,
    suppressVarPersist: true,
    chatId,
    userId,
    characterId,
    ...(scriptstateDefaults && Object.keys(scriptstateDefaults).length > 0
      ? { scriptstateDefaults }
      : {}),
    ...(screenDims ? { screenWidth: screenDims.width, screenHeight: screenDims.height } : {}),
    userName: persona?.name ?? '',
    charName: character?.name ?? '',
    ...(activeCard?.prompt_fields?.nickname ? { nickname: activeCard.prompt_fields.nickname } : {}),
    ...(persona?.description ? { personaText: persona.description } : {}),
    ...(personaImageUrl ? { personaImage: personaImageUrl } : {}),
    character: {
      description: character?.description ?? '',
      personality: character?.personality ?? '',
      scenario: character?.scenario ?? '',
      exampleDialogue: character?.mes_example ?? '',
      mainPrompt: character?.system_prompt ?? '',
      postHistoryInstructions: character?.post_history_instructions ?? '',
      creatorNotes: character?.creator_notes ?? '',
      firstMessage: character?.first_mes ?? '',
      alternateGreetings: character?.alternate_greetings ?? [],
      selectedAlternateGreetingIndex: toRisuFirstMessageIndex(
        metadata.activeGreetingIndex ?? messages[0]?.greetingIndex,
      ),
      ...(selectedGreeting !== undefined ? { selectedGreeting } : {}),
      ...(assetIndexes ? { additionalAssets: assetIndexes.assets } : {}),
      ...(assetIndexes ? { emotionImages: assetIndexes.emotions } : {}),
      ...(charImageUrl ? { image: charImageUrl } : {}),
    },
    chat: {
      messageCount: messages.length,
      lastMessageId,
      lastMessage: messages[messages.length - 1]?.content ?? '',
      lastCharMessage: assistantTail?.content ?? '',
      lastUserMessage: userTail?.content ?? '',
      ...(cachedMessages ? { messages: cachedMessages } : {}),
    },
    variables: {
      ...(mv.local ? { local: mv.local } : {}),
      global: await readEffectiveGlobals(userId, mv.global ?? {}, baseToggleValues(chatId, userId), overridingToggleValues(chatId, userId)),
      ...(chatVars ? { chat: chatVars } : {}),
    },
    legacyMediaFindings: deps.getCachedSettingsSync(userId).legacyMediaFindings,
    lorebook: activeLore,
    ...(activeCard && deps.modulesByNamespaceFromCard(activeCard)
      ? { modulesByNamespace: deps.modulesByNamespaceFromCard(activeCard)! }
      : {}),
    ...(readDecoratorBuffers(chatId)?.positionPt
      ? { positionPt: readDecoratorBuffers(chatId)!.positionPt }
      : {}),
  };
}

function placementForRole(role: 'system' | 'user' | 'assistant'): string {
  if (role === 'user') return 'user_input';
  if (role === 'assistant') return 'ai_output';
  return 'world_info';
}

export async function applyPromptRegexToArray(
  messages: LlmMessage[],
  prebuilt: PrebuiltPipelineInput,
  scripts: readonly RegexCoreScript[],
  onRuleTiming?: (script: RegexCoreScript, ms: number) => void,
): Promise<{ changed: boolean }> {
  if (scripts.length === 0) return { changed: false };
  // Risu runs its rules on chat messages and the greeting, never on prompt blocks or lore.
  const blockScripts = scripts.filter((script) => !script.historyOnly);
  const timing = onRuleTiming ? { onRuleTiming } : {};

  const hasHistoryFlag = messages.some(
    (m) => (m as { __isChatHistory?: boolean }).__isChatHistory === true,
  );
  const isHistory = (m: LlmMessage): boolean =>
    hasHistoryFlag
      ? (m as { __isChatHistory?: boolean }).__isChatHistory === true
      : m.role !== 'system';

  const historyIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i] && isHistory(messages[i]!)) historyIndices.push(i);
  }
  const depthByIndex = new Map<number, number>();
  const hasRepeatBack = scripts.some(
    (script) => script.matchActions?.includes('repeat_back') === true,
  );
  const originalContent = hasRepeatBack
    ? messages.map((message) =>
        typeof message.content === 'string' ? message.content : undefined,
      )
    : [];
  const historyPositionByIndex = hasRepeatBack
    ? new Map<number, number>()
    : null;
  // The host tags the greeting as chat history, but Risu counts from the first message after it. Blocks
  // outside the history get -1.
  const risuIndexByArrayIndex = new Map<number, number>();
  for (let pos = 0; pos < historyIndices.length; pos++) {
    depthByIndex.set(historyIndices[pos]!, historyIndices.length - 1 - pos);
    historyPositionByIndex?.set(historyIndices[pos]!, pos);
    risuIndexByArrayIndex.set(historyIndices[pos]!, pos - 1);
  }

  const evalTemplateFor =
    (msgIndex: number, role: 'user' | 'assistant' | undefined) =>
    (text: string): string =>
      runPipeline({
        ...prebuilt,
        currentMessageIndexOverride: msgIndex,
        ...(role !== undefined ? { currentMessageRoleOverride: role } : {}),
        template: text,
      });

  let changed = false;
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    const active = isHistory(msg) ? scripts : blockScripts;
    if (active.length === 0) continue;
    const placement = placementForRole(msg.role);
    const depth = depthByIndex.get(i);
    const risuIdx = risuIndexByArrayIndex.has(i) ? risuIndexByArrayIndex.get(i)! : -1;
    // Risu sets chatRole only for real history turns. The greeting and other blocks resolve {{role}} to
    // "null".
    const evalTemplate = evalTemplateFor(
      risuIdx,
      risuIdx >= 0 && msg.role !== 'system' ? msg.role : undefined,
    );
    const previousContent = (() => {
      if (!hasRepeatBack || risuIdx < 0) return undefined;
      for (
        let pos = (historyPositionByIndex!.get(i) ?? 0) - 1;
        pos >= 1;
        pos--
      ) {
        const previousIndex = historyIndices[pos]!;
        const previous = messages[previousIndex]!;
        if (previous.role === msg.role) {
          return originalContent[previousIndex];
        }
      }
      return originalContent[historyIndices[0]!];
    })();

    if (typeof msg.content === 'string') {
      const next = applyRegexScriptsCore(msg.content, active, {
        ...timing,
        placement,
        depth,
        evalTemplate,
        reResolveAfterRule: true,
        evaluateFirst: true,
        ...(previousContent !== undefined ? { previousContent } : {}),
      });
      if (next !== msg.content) {
        messages[i] = { ...msg, content: next };
        changed = true;
      }
    } else {
      let partsChanged = false;
      const nextParts = msg.content.map((part) => {
        if (part.type === 'text') {
          const next = applyRegexScriptsCore(part.text, active, {
            ...timing,
            placement,
            depth,
            evalTemplate,
            reResolveAfterRule: true,
            evaluateFirst: true,
            ...(previousContent !== undefined ? { previousContent } : {}),
          });
          if (next !== part.text) {
            partsChanged = true;
            return { ...part, text: next };
          }
        }
        return part;
      });
      if (partsChanged) {
        messages[i] = { ...msg, content: nextParts };
        changed = true;
      }
    }
  }

  return { changed };
}

interface RawRegexRow {
  name?: unknown;
  scope?: unknown;
  scope_id?: unknown;
  sort_order?: number;
  created_at?: number;
  disabled?: unknown;
  target?: unknown;
  find_regex?: unknown;
  replace_string?: unknown;
  flags?: unknown;
  substitute_macros?: unknown;
  placement?: unknown;
  min_depth?: unknown;
  max_depth?: unknown;
  trim_strings?: unknown;
  metadata?: unknown;
}

function rowToPromptScript(r: unknown): RegexCoreScript | null {
  const row = r as RawRegexRow;
  const target = row.target;
  const isPrompt = Array.isArray(target) ? target.includes('prompt') : target === 'prompt';
  if (!isPrompt) return null;
  if (typeof row.find_regex !== 'string') return null;
  const mode = row.substitute_macros;
  const metadata = row.metadata && typeof row.metadata === 'object'
    ? row.metadata as Readonly<Record<string, unknown>>
    : undefined;
  const rawMatchActions = metadata?.['match_actions'];
  const matchActions = Array.isArray(rawMatchActions)
    ? rawMatchActions.filter(
        (action): action is 'move_top' | 'move_bottom' | 'repeat_back' =>
          action === 'move_top'
          || action === 'move_bottom'
          || action === 'repeat_back',
      )
    : [];
  const flags = typeof row.flags === 'string' ? row.flags : 'g';
  return {
    ...(typeof row.name === 'string' ? { name: row.name } : {}),
    find_regex: row.find_regex,
    replace_string: typeof row.replace_string === 'string' ? row.replace_string : '',
    flags,
    ...risuRuleFields({ flags, ...(metadata ? { metadata } : {}) }),
    substitute_macros:
      mode === 'find' || mode === 'escaped' || mode === 'after' || mode === 'raw'
        ? mode
        : 'none',
    placement: Array.isArray(row.placement) ? (row.placement as string[]) : [],
    target: 'prompt',
    min_depth: typeof row.min_depth === 'number' ? row.min_depth : null,
    max_depth: typeof row.max_depth === 'number' ? row.max_depth : null,
    trim_strings: Array.isArray(row.trim_strings) ? (row.trim_strings as string[]) : [],
    disabled: false,
    ...(metadata?.['_risu'] ? { historyOnly: true } : {}),
    ...(matchActions.length > 0 ? { matchActions } : {}),
    ...(typeof metadata?.['repeat_position'] === 'string'
      ? { repeatPosition: metadata['repeat_position'] }
      : {}),
    ...(metadata?.['repeat_raw_match'] === true
      ? { repeatRawMatch: true }
      : {}),
  };
}

type PresetRegexRow = RawRegexRow & {
  readonly id: string;
  readonly preset_id?: string | null;
  readonly metadata?: Record<string, unknown>;
};

export async function listLivePromptRegexScripts(
  characterId: string,
  chatId: string,
  userId: string,
  activePresetId?: string | null,
): Promise<readonly RegexCoreScript[]> {
  const rows = await spindle.regex_scripts.getActive({
    target: 'prompt', characterId, chatId, userId,
  });
  let candidates = rows as unknown as readonly PresetRegexRow[];

  if (activePresetId !== undefined) {
    const combined = [...candidates];
    if (activePresetId !== null) {
      const seen = new Set(combined.map((row) => row.id));
      const limit = 200;
      for (let offset = 0; ; offset += limit) {
        const { data } = await spindle.regex_scripts.list({ scope: 'global', limit, offset, userId });
        combined.push(...(data as unknown as readonly PresetRegexRow[]).filter((row) =>
          row.preset_id === activePresetId && row.metadata?.[PRESET_REGEX_SUSPENDED_KEY] === true && !seen.has(row.id)));
        if (data.length < limit) break;
      }
    }
    // processScriptFull applies preset rules before card rules, so added rows need the host order again.
    if (combined.length > candidates.length) {
      const rank = (scope: unknown) => scope === 'global' ? 0 : scope === 'character' ? 1 : 2;
      combined.sort((a, b) => rank(a.scope) - rank(b.scope)
        || (a.sort_order ?? 0) - (b.sort_order ?? 0)
        || (a.created_at ?? 0) - (b.created_at ?? 0));
    }
    candidates = selectPresetScopedRegexRows(combined, activePresetId);
  }

  const out: RegexCoreScript[] = [];
  for (const row of candidates) {
    const mapped = rowToPromptScript(row);
    if (mapped) out.push(mapped);
  }
  return out;
}
