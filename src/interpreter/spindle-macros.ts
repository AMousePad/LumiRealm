declare const spindle: any;

import '../risu-compat/handlers/logic.js';
import { registry } from '../risu-compat/registry.js';
import { buildEvaluatorContext } from './evaluator/context.js';
import { getActiveScriptstateDefaults } from './defaults-cache.js';
import { calcString, parseArray } from '../risu-compat/risu-helpers.js';
import { collectLegacyGlobals, mergeEffectiveGlobals, readTogglePreferences } from '../state/variables/toggle-preferences.js';
import { baseToggleValues, toggleDefinitionDefaults } from '../state/variables/preset-toggle-values.js';
import { pinnedToggleValues } from '../state/variables/local-toggles.js';
import { readChatAuthorsNote } from '../state/chat/authors-note-cache.js';
import { makeSafeLogger } from '../log/safe-log.js';

const log = makeSafeLogger('spindle-macros');

function getArg(ctx: unknown, index: number): string {
  const args = (ctx as { args?: string[] })?.args;
  if (Array.isArray(args)) {
    return args[index] == null ? '' : String(args[index]);
  }
  return '';
}

function getArgs(ctx: unknown): string[] {
  const args = (ctx as { args?: string[] })?.args;
  if (Array.isArray(args)) {
    return args.map((a) => (a == null ? '' : String(a)));
  }
  return [];
}

function readChatVar(ctx: unknown, name: string): string {
  const variables = (ctx as { env?: { variables?: Record<string, unknown> } })?.env?.variables;
  const chat = varRecord(variables?.['chat']);
  const value = chat && Object.hasOwn(chat, name) ? chat[name] : undefined;
  if (value != null) return String(value);
  const characterDefaults = getActiveScriptstateDefaults(readChatId(ctx));
  const characterDefault = characterDefaults && Object.hasOwn(characterDefaults, name) ? characterDefaults[name] : undefined;
  if (characterDefault != null) return characterDefault;
  const defaults = (ctx as { env?: { extra?: { presetMetadata?: { lumirealm?: { defaultVariables?: unknown } } } } })
    ?.env?.extra?.presetMetadata?.lumirealm?.defaultVariables;
  if (typeof defaults === 'string') {
    for (const line of defaults.split('\n')) {
      const [key, value] = line.split('=');
      if (key && value && key === name) return value;
    }
  }
  return 'null';
}

async function evalRisuCalc(ctx: unknown): Promise<string> {
  const expr = getArg(ctx, 0);
  if (!expr) return '0';
  const globals = expr.includes('@') ? await effectiveGlobals(ctx, 'risuCalc') : {};
  try {
    const num = calcString(expr, (name) => readChatVar(ctx, name), (name) => globals[name] ?? 'null');
    return Number.isFinite(num) ? String(num) : '0';
  } catch {
    return '0';
  }
}

const PREFERENCE_CACHE_TTL_MS = 2000;
const preferenceCache = new Map<string, { at: number; value: Record<string, string> | null }>();

export function invalidateToggleMacroCache(userId?: string): void {
  if (userId === undefined) preferenceCache.clear();
  else preferenceCache.delete(userId);
}

async function readPreferencesCached(userId: string): Promise<Record<string, string> | null> {
  const now = Date.now();
  const hit = preferenceCache.get(userId);
  if (hit && now - hit.at < PREFERENCE_CACHE_TTL_MS) return hit.value;
  const value = await readTogglePreferences(userId);
  preferenceCache.set(userId, { at: now, value });
  return value;
}

function varRecord(raw: unknown): Record<string, unknown> | null {
  if (raw instanceof Map) return Object.fromEntries(raw as Map<string, unknown>);
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  return null;
}

// Preset blocks skip the macro interceptor that records the snapshot, so prefer the one the host resolved for
// this evaluation.
function presetToggleLayer(
  ctx: unknown,
  promptVariables: Record<string, unknown> | null,
  userId: string,
): Record<string, string> {
  const chatId = readChatId(ctx);
  if (promptVariables) return { ...toggleDefinitionDefaults(chatId, userId), ...collectLegacyGlobals({ promptVariables }) };
  return chatId ? baseToggleValues(chatId, userId) : {};
}

function readChatId(ctx: unknown): string {
  const c = ctx as { chatId?: unknown; env?: { chat?: { id?: unknown } } };
  for (const candidate of [c?.env?.chat?.id, c?.chatId]) {
    if (typeof candidate === 'string' && candidate) return candidate;
  }
  return '';
}

async function effectiveGlobals(ctx: unknown, caller: string): Promise<Record<string, string>> {
  const env = (ctx as { env?: { variables?: Record<string, unknown>; extra?: Record<string, unknown> } })?.env;
  const promptVariables = varRecord(env?.extra?.['promptVariables']);
  const legacy = collectLegacyGlobals({
    global: varRecord(env?.variables?.['global']),
    local: varRecord(env?.variables?.['local']),
    promptVariables,
  });
  const userId = typeof env?.extra?.['userId'] === 'string' ? (env.extra['userId'] as string) : '';
  if (!userId) return legacy;
  try {
    const presetToggles = presetToggleLayer(ctx, promptVariables, userId);
    return mergeEffectiveGlobals(legacy, await readPreferencesCached(userId), presetToggles, pinnedToggleValues(readChatId(ctx), userId));
  } catch (err) {
    log.warn(
      `${caller}: toggle preference read failed, using chat globals: ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    return legacy;
  }
}

async function resolveGlobalVarMacro(ctx: unknown): Promise<string> {
  const key = getArg(ctx, 0).trim();
  if (!key) return '';
  return (await effectiveGlobals(ctx, `risuGlobalVar(${key})`))[key] ?? 'null';
}

async function resolveAuthornoteMacro(ctx: unknown): Promise<string> {
  const chatId = readChatId(ctx);
  if (!chatId) return '';
  const env = (ctx as { env?: { extra?: Record<string, unknown> } })?.env;
  const userId = typeof env?.extra?.['userId'] === 'string' ? (env.extra['userId'] as string) : '';
  try {
    return await readChatAuthorsNote(chatId, userId);
  } catch (err) {
    // A failed metadata read must not break the host engine: an unresolved slot
    // is worse than a note-less prompt.
    log.warn(
      `authornote(${chatId}): chat metadata read failed: ` +
        `${err instanceof Error ? err.message : String(err)}`,
    );
    return '';
  }
}

function resolveChatLogMacro(ctx: unknown): string {
  const env = (ctx as { env?: { extra?: Record<string, unknown> } })?.env;
  const messages = env?.extra?.['messages'];
  if (!Array.isArray(messages) || messages.length === 0) {
    const userId = typeof env?.extra?.['userId'] === 'string' ? (env.extra['userId'] as string) : '';
    log.warn(
      `previous_chat_log(${readChatId(ctx) || 'no-chat'}/${userId || 'no-user'}): ` +
        'no chat history in this evaluation',
    );
    return '';
  }
  // A missing message yields "" and not Risu's "Out of range", which would end up in the prompt text.
  const args = (ctx as { args?: unknown[] })?.args;
  const index = Array.isArray(args) && args.length > 0 ? Number(args[0]) : Number.NaN;
  const content = (messages as ReadonlyArray<{ content?: unknown } | null>)[index]?.content;
  return typeof content === 'string' ? content : '';
}

export function registerSpindleMacros(): void {
  const MACRO_CATEGORY = 'extension:lumirealm';

  const macros = [
    {
      name: 'risuGlobalVar',
      aliases: ['lumirealmGlobalVar'],
      category: MACRO_CATEGORY,
      description: "Reads a Risu global variable, overlaying the user's persisted State → Toggles preferences on the chat globals.",
      returnType: 'string',
      handler: (ctx: unknown) => resolveGlobalVarMacro(ctx),
    },
    {
      name: 'risuChatVar',
      category: MACRO_CATEGORY,
      description: 'Reads a Risu chat variable like Risu getvar: the chat value, then the card default, else null.',
      returnType: 'string',
      handler: (ctx: unknown) => readChatVar(ctx, getArg(ctx, 0)),
    },
    {
      name: 'risuCalc',
      aliases: ['cbsCalc', 'littleDevilCalc'],
      category: MACRO_CATEGORY,
      description: 'Evaluates RisuAI math/boolean expressions (+, -, *, /, ^, %, <, >, <=, >=, =, !=, &, |, !).',
      returnType: 'number',
      handler: (ctx: unknown) => evalRisuCalc(ctx),
    },
    {
      name: 'risuList',
      category: MACRO_CATEGORY,
      description: 'Parses a Risu array (JSON, else § separated) into the § list a translated {{#each}} loops over.',
      returnType: 'string',
      handler: (ctx: unknown) => parseArray(getArgs(ctx).join('::'))
        .map((item) => (typeof item === 'string' ? item : JSON.stringify(item)))
        .join('§'),
    },
    {
      name: 'risuContains',
      aliases: ['littleDevilContains'],
      category: MACRO_CATEGORY,
      description: 'Case-sensitive substring matching (returns 1 or 0).',
      returnType: 'integer',
      handler: (ctx: unknown) => {
        const text = getArg(ctx, 0);
        const needle = getArg(ctx, 1);
        return text.includes(needle) ? '1' : '0';
      },
    },
    {
      name: 'risuLength',
      aliases: ['littleDevilLength'],
      category: MACRO_CATEGORY,
      description: 'Returns length of string.',
      returnType: 'integer',
      handler: (ctx: unknown) => {
        return String(getArg(ctx, 0).length);
      },
    },
    ...[
      ['risuEqual', 'equal'], ['risuNotEqual', 'notequal'],
      ['risuNot', 'not'], ['risuAnd', 'and'], ['risuOr', 'or'], ['risuAny', 'any'],
    ].map(([name, source]) => ({
      name: name!, category: MACRO_CATEGORY, returnType: 'integer',
      description: `Risu ${source} comparison returning 1 or 0.`,
      aliases: ['risuNot', 'risuAnd', 'risuOr'].includes(name!) ? [name!.replace('risu', 'littleDevil')] : [],
      handler: (ctx: unknown) => registry.get(source!)!.handler(
        buildEvaluatorContext({ chatId: '', userName: '', charName: '', character: {}, chat: {}, variables: {}, commit: false }),
        getArgs(ctx), '',
      ),
    })),
    {
      name: 'previous_chat_log',
      aliases: ['previouschatlog'],
      category: MACRO_CATEGORY,
      description: 'Reads one message of the chat history by index, like Risu chat.message[INDEX].',
      returnType: 'string',
      handler: (ctx: unknown) => resolveChatLogMacro(ctx),
    },
    {
      name: 'authornote',
      aliases: ['author_note'],
      category: MACRO_CATEGORY,
      description: "Reads the chat's author's note (chat metadata authors_note.content).",
      returnType: 'string',
      handler: (ctx: unknown) => resolveAuthornoteMacro(ctx),
    },
  ];

  for (const m of macros) {
    try {
      spindle.registerMacro({
        name: m.name,
        category: m.category,
        description: m.description,
        returnType: m.returnType,
        handler: m.handler,
      });
      if (m.aliases) {
        for (const alias of m.aliases) {
          spindle.registerMacro({
            name: alias,
            category: m.category,
            description: m.description,
            returnType: m.returnType,
            handler: m.handler,
          });
        }
      }
    } catch (err) {
      log.warn(`Failed to register macro ${m.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  log.info(`Registered ${macros.length} Spindle compatibility macros for Lumiverse prompt assembly`);
}
