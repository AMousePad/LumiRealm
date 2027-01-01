import type {
  SpindleDisplayResolver,
  SpindleDisplayBodyArgs,
  SpindleDisplayResolveResult,
  SpindleDisplayTemplatesArgs,
  SpindleDisplayTemplatesResult,
  SpindleDisplayScriptsArgs,
  SpindleDisplayContext,
} from 'lumiverse-spindle-types';
import { runPipeline, type RunPipelineInput } from '../interpreter/evaluator/pipeline.js';
import {
  MSG_DEP_KEY,
  buildEvaluatorContext,
  type VarReadRecorder,
} from '../interpreter/evaluator/context.js';
import {
  getRuntimeAtActionDependencies,
  isRowlessAtAction,
} from '../interpreter/at-actions-runtime.js';
import { makeSafeLogger } from '../util/safe-log.js';
import { fnv1a } from '../state/macro-interceptor-cache.js';
import {
  getDisplaySnapshot,
  isDisplayResolutionReady,
  waitForSnapshot,
  type DisplaySnapshot,
} from './snapshot.js';
import { isRisuRegexScript, type FeRegexScript, type FeRegexMatch } from './regex-apply.js';
import { ActivationPatternError, createActivationPatternCache, type ActivationPatternCache } from './activation-patterns.js';
import { preserveRisuForms } from './risu-form.js';
import { messageReloadDepKey } from './risu-button-click.js';
import { applyRegexScriptsCore, evaluateScriptText, formatRuleTimings, type RegexCoreScript } from './regex-core.js';
import { logStore } from '../log/store.js';
import { decorateNativeRegexActions } from './regex-actions.js';
import { createNativeVariableMacros, type NativePresetVariables } from './native-variable-macros.js';
import { runEditDisplayChain, runEditDisplayAtActions, waitForDisplayUpdates } from './lua-runner.js';
import { runDisplayTriggerChain } from './trigger-runner.js';
import {
  withCurrentDisplayMessage,
  resolveHostDisplayMessageIndex,
  resolveRisuDisplayMessageIndex,
} from './host-shim.js';
import { buildModuleDisplayPlan } from './module-action-plan.js';
import { deferDisplayAssets, displayAssetBaseline, finalizeDisplayAssets, parseDisplayCaller } from './caller-parser.js';
import { evaluate } from '../interpreter/evaluator/scanner.js';
import { stripDisplayStyleImports } from './style-imports.js';
const log = makeSafeLogger('display-resolver');

type PresetDisplayContext = SpindleDisplayContext & {
  presetContext?: { variables?: NativePresetVariables };
  presetRegexIds?: string[];
};

function nativeTemplateResolver(snap: DisplaySnapshot, context: PresetDisplayContext, recorder: VarReadRecorder, preset = false) {
  let variables: ReturnType<typeof createNativeVariableMacros> | undefined;
  return (text: string) => {
    variables ??= createNativeVariableMacros(snap.vars, recorder.touched, preset ? context.presetContext?.variables : undefined);
    return runPipeline({ ...buildInput(snap, text, context), reparseMacroResults: true }, { recorder, resolveLeaf: variables });
  };
}

const DBG_MARKS = ['🔄', '<CombatChoice', '<ActivityChoice', '<Panel>', '■■■', 'intro', '★■', '🦶'];
function dbgMarks(s: string): string {
  return DBG_MARKS.filter((m) => s.includes(m)).join(',');
}

export type DisplayWritebackSink = (chatId: string, vars: Record<string, string>) => void;

const SNAPSHOT_WAIT_MS = 4000;

async function getSnapshotOrWait(chatId: string): Promise<DisplaySnapshot | undefined> {
  // Select the script only after an edited card has finished loading.
  if (getDisplaySnapshot(chatId) || await waitForSnapshot(chatId, SNAPSHOT_WAIT_MS)) {
    try {
      await waitForDisplayUpdates(chatId);
      return getDisplaySnapshot(chatId);
    } catch {
      log.error('Display refresh failed while preparing to render');
      return undefined;
    }
  }
  log.error(
    `[FE-DISPLAY] snapshot did not arrive for owned chat=${chatId} within ${SNAPSHOT_WAIT_MS}ms — ` +
      `failing LOUD (raw content shown). The host must NOT fall back to backend resolution for an owned chat.`,
  );
  return undefined;
}

function buildInput(
  snap: DisplaySnapshot,
  content: string,
  context: SpindleDisplayContext,
): RunPipelineInput {
  const role = context.role ?? context.dynamicMacros?.role;
  return {
    template: content,
    phase: 'display',
    // Risu's initial display caller removes inactive variable writes.
    rmVar: true,
    chatId: snap.chatId,
    characterId: snap.characterId,
    userName: snap.userName,
    charName: snap.charName,
    personaText: snap.personaText,
    personaImage: snap.personaImage,
    character: snap.character,
    chat: snap.chat,
    variables: snap.vars,
    scriptstateDefaults: snap.scriptstateDefaults,
    screenWidth: snap.screenWidth,
    screenHeight: snap.screenHeight,
    legacyMediaFindings: snap.legacyMediaFindings,
    modulesByNamespace: snap.modulesByNamespace,
    lorebook: snap.lorebook,
    currentMessageIndexOverride: resolveRisuDisplayMessageIndex(snap, context),
    ...(role ? { currentMessageRoleOverride: role } : {}),
  };
}

function evalTemplate(
  snap: DisplaySnapshot,
  text: string,
  context: SpindleDisplayContext,
  recorder: VarReadRecorder,
): string {
  return runPipeline({
    ...buildInput(snap, text, context), visualize: false, rmVar: false, reparseMacroResults: false,
  }, { recorder, resolveLeaf: deferDisplayAssets });
}

// Risu's parseOnboardingHTML resolves assets before macros, and runs outside any message.
export function renderOnboardingTemplate(snap: DisplaySnapshot, template: string): string {
  const recorder: VarReadRecorder = { touched: new Set<string>(), volatile: false };
  const input = { ...buildInput(snap, template, {} as SpindleDisplayContext), rmVar: false, currentMessageIndexOverride: -1 };
  return evaluate(finalizeDisplayAssets(input, recorder), buildEvaluatorContext({
    ...input, recorder, commit: false, runVar: false, visualize: false, reparseMacroResults: false, resolveLeaf: deferDisplayAssets,
  }));
}

const warnedActionBindings = new Set<string>();

function warnActionBinding(scriptId: string, reason: string): void {
  const key = `${scriptId}\u0000${reason}`;
  if (warnedActionBindings.has(key)) return;
  if (warnedActionBindings.size >= 256) warnedActionBindings.clear();
  warnedActionBindings.add(key);
  log.warn(`applyScripts: skipped module row=${scriptId}: ${reason}`);
}

function scriptApplies(
  script: FeRegexScript,
  context: SpindleDisplayContext,
): boolean {
  if (script.disabled === true) return false;
  const placement = context.isUser ? 'user_input' : 'ai_output';
  if (!script.placement.includes(placement)) return false;
  if (script.min_depth !== null && context.depth < script.min_depth) return false;
  if (script.max_depth !== null && context.depth > script.max_depth) return false;
  return true;
}

function toCoreScript(script: FeRegexScript, nativeEval: (text: string) => string, prepared: ReadonlyMap<string, string | ActivationPatternError>): RegexCoreScript {
  const matchActions = readRegexMatchActions(script.metadata);
  const actions = script.actions;
  const isRisu = isRisuRegexScript(script);
  const risu = script.metadata?.['_risu'] as Record<string, unknown> | undefined;
  const unicodeFlags = risu?.['unicode_flags'];
  return {
    ...(script.name !== undefined ? { name: script.name } : {}),
    find_regex: script.find_regex,
    replace_string: script.replace_string,
    flags: isRisu && typeof unicodeFlags === 'string'
      && script.flags === (unicodeFlags.replace(/u/g, '') || 'u')
      ? unicodeFlags : script.flags,
    substitute_macros: script.substitute_macros,
    placement: script.placement,
    target: 'display',
    min_depth: script.min_depth,
    max_depth: script.max_depth,
    trim_strings: script.trim_strings,
    // Only Risu's processScriptFull adds a CBS pass after ordinary replacement.
    reResolveAfterRule: isRisu,
    ...(isRisu ? { risuActions: Array.isArray(risu?.['flag_actions'])
      ? risu['flag_actions'].filter((action): action is string => typeof action === 'string')
      : [] } : {}),
    ...(typeof prepared.get(script.id) === 'string' ? { preResolvedFind: prepared.get(script.id) as string } : {}),
    ...(!isRisu ? { evalTemplate: nativeEval } : {}),
    ...(actions && actions.length > 0 ? {
      decorateReplacement: (replacement: string, match: FeRegexMatch, input: string) =>
        decorateNativeRegexActions(replacement, script.id, actions, match, input),
    } : {}),
    ...(script.disabled !== undefined ? { disabled: script.disabled } : {}),
    ...(matchActions.length > 0 ? { matchActions } : {}),
    ...(typeof script.metadata?.['repeat_position'] === 'string'
      ? { repeatPosition: script.metadata['repeat_position'] }
      : {}),
    ...(script.metadata?.['repeat_raw_match'] === true
      ? { repeatRawMatch: true }
      : {}),
  };
}

function readRegexMatchActions(
  metadata: Readonly<Record<string, unknown>> | undefined,
): NonNullable<RegexCoreScript['matchActions']> {
  const raw = metadata?.['match_actions'];
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (action): action is 'move_top' | 'move_bottom' | 'repeat_back' =>
      action === 'move_top'
      || action === 'move_bottom'
      || action === 'repeat_back',
  );
}

function displayBehaviorContext(
  snap: DisplaySnapshot,
  context: SpindleDisplayContext,
): {
  readonly previousContent?: string;
} {
  const currentIndex = resolveHostDisplayMessageIndex(snap, context);
  if (
    typeof currentIndex !== 'number'
    || !Number.isInteger(currentIndex)
    || currentIndex <= 0
  ) return {};
  const role = context.role
    ?? snap.messagesHost[currentIndex]?.role
    ?? (context.isUser ? 'user' : 'assistant');
  for (let index = currentIndex - 1; index >= 1; index--) {
    const message = snap.messagesHost[index];
    if (message?.role === role) {
      return {
        previousContent: message.content,
      };
    }
  }
  const greeting = snap.messagesHost[0]?.content;
  return {
    ...(greeting !== undefined ? { previousContent: greeting } : {}),
  };
}

async function runApply(
  snap: DisplaySnapshot,
  args: SpindleDisplayScriptsArgs,
  recorder: VarReadRecorder,
  activationPatterns: ActivationPatternCache,
  cache: Map<string, SpindleDisplayResolveResult>,
): Promise<string> {
  const ctx = args.context as PresetDisplayContext;
  const placement = ctx.isUser ? 'user_input' : 'ai_output';
  // Match the host execution pipeline's scope order; UI list sort numbers
  // overlap between global presets and character rules.
  const scopeOrder = { global: 0, character: 1, chat: 2 };
  const scripts = [...args.scripts as readonly FeRegexScript[]].sort(
    (a, b) => scopeOrder[a.scope ?? 'global'] - scopeOrder[b.scope ?? 'global'],
  );
  const prepared = await activationPatterns.resolve(scripts.filter(script => scriptApplies(script, ctx)), ctx, recorder.touched);
  // Lumiverse's compiler rejects invalid activation inputs per rule, leaving other rules runnable.
  const plan = buildModuleDisplayPlan(scripts.filter(script => {
    const result = prepared.get(script.id);
    if (!(result instanceof ActivationPatternError)) return true;
    log.error(`applyScripts: activation input failed for rule=${script.id}: ${String(result)}`);
    return false;
  }), snap.atActions);
  const hasRepeatBack = plan.some(
    (step) =>
      step.kind === 'script'
      && readRegexMatchActions(step.script.metadata).includes('repeat_back'),
  );
  const behaviorContext = hasRepeatBack
    ? displayBehaviorContext(snap, ctx)
    : {};
  if (hasRepeatBack) recorder.touched.add(MSG_DEP_KEY);
  let content = args.content;
  const nativeEval = nativeTemplateResolver(snap, ctx, recorder);
  const presetIds = new Set(ctx.presetRegexIds);
  const presetEval = presetIds.size ? nativeTemplateResolver(snap, ctx, recorder, true) : nativeEval;
  const ruleMs = logStore.shouldEmit('debug') ? new Map<string, number>() : undefined;

  // Risu processScriptFull caches after Lua/CBS, including evaluated <cbs> inputs.
  // Native rows stay live and split cache batches without changing execution order.
  for (let start = 0; start < plan.length;) {
    const risu = isRisuRegexScript(plan[start]!.script);
    let end = start + 1;
    while (end < plan.length && isRisuRegexScript(plan[end]!.script) === risu) end++;
    const reads: VarReadRecorder = risu ? { touched: new Set<string>(), volatile: false } : recorder;
    const key = risu ? JSON.stringify([
      snap.chatId, snap.characterId, resolveRisuDisplayMessageIndex(snap, ctx), start, content,
      plan.slice(start, end).map(step => [step.script, scriptApplies(step.script, ctx),
        (step.script.metadata?.['_risu'] as { flag_actions?: string[] } | undefined)?.flag_actions?.includes('cbs')
          ? evalTemplate(snap, step.script.find_regex, ctx, reads) : step.script.find_regex,
        step.kind === 'action' ? step.action : step.kind === 'skip' ? step.reason : null]),
    ]) : undefined;
    const cached = key === undefined ? undefined : cache.get(key);
    if (cached?.content) {
      content = cached.content;
      for (const dependency of cached.touchedVars ?? []) reads.touched.add(dependency);
      if (cached.cacheable === false) reads.volatile = true;
    } else {
      for (let index = start; index < end; index++) {
        const step = plan[index]!;
        if (step.kind === 'skip') {
          warnActionBinding(step.script.id, step.reason);
          continue;
        }
        if (step.kind === 'action') {
          if (!scriptApplies(step.script, ctx)) continue;
          const dependencies = getRuntimeAtActionDependencies(step.action);
          if (dependencies.messages) reads.touched.add(MSG_DEP_KEY);
          if (dependencies.effects) reads.volatile = true;
          content = await runEditDisplayAtActions(snap, content, ctx, [step.action], {
            resolveTemplate: text => evalTemplate(snap, text, ctx, reads),
          });
          continue;
        }
        const coreScripts = [toCoreScript(step.script, presetIds.has(step.script.id) ? presetEval : nativeEval, prepared)];
        while (index + 1 < end && plan[index + 1]?.kind === 'script') {
          const next = plan[++index]!;
          if (next.kind === 'script') coreScripts.push(toCoreScript(next.script, presetIds.has(next.script.id) ? presetEval : nativeEval, prepared));
        }
        content = applyRegexScriptsCore(content, coreScripts, {
          placement,
          depth: ctx.depth,
          ...behaviorContext,
          ...(ruleMs ? { onRuleTiming: (script: RegexCoreScript, ms: number) => {
            const name = script.name ?? '?';
            ruleMs.set(name, (ruleMs.get(name) ?? 0) + ms);
          } } : {}),
          evalTemplate: text => {
            try { return evalTemplate(snap, text, ctx, reads); }
            catch (err) { reads.volatile = true; throw err; }
          },
          reResolveAfterRule: true,
        });
      }
      if (key !== undefined) {
        cache.set(key, { content, touchedVars: [...reads.touched], cacheable: !reads.volatile });
        if (cache.size > 1000) cache.delete(cache.keys().next().value!);
      }
    }
    if (reads !== recorder) {
      for (const dependency of reads.touched) recorder.touched.add(dependency);
      if (reads.volatile) recorder.volatile = true;
    }
    start = end;
  }
  if (ruleMs?.size) log.debug(`applyScripts.rules chat=${snap.chatId} msg=${args.context.messageId ?? '?'} top=[${formatRuleTimings(ruleMs, 5)}]`);
  return content;
}

export function createDisplayResolver(
  writeback?: DisplayWritebackSink,
  activationPatterns: ActivationPatternCache = createActivationPatternCache(),
  onOutputChanged?: (messageId: string) => void,
): SpindleDisplayResolver & { resetScriptCache(): void } {
  const scriptCache = new Map<string, SpindleDisplayResolveResult>();
  // Signatures, since a retained copy of every message's rendered HTML would outgrow the host's budgeted cache.
  const outputSignatures = new Map<string, string>();
  const noteOutput = (messageId: string | undefined, output: string): void => {
    if (!messageId) return;
    const signature = `${output.length}:${fnv1a(output)}`;
    const previous = outputSignatures.get(messageId);
    outputSignatures.set(messageId, signature);
    if (previous !== undefined && previous !== signature) onOutputChanged?.(messageId);
  };
  return {
    finalizeWithoutScripts: true,
    skipFormattingHealing: true,
    skipInlineCardWrapping: true,
    resetScriptCache() { scriptCache.clear(); },
    ready(chatId: string): boolean {
      return isDisplayResolutionReady(chatId);
    },
    async resolveBody(args: SpindleDisplayBodyArgs): Promise<SpindleDisplayResolveResult | null> {
      const chatId = args.context.chatId;
      if (!chatId) return null;
      const snap = await getSnapshotOrWait(chatId);
      if (!snap) return null;

      let feContent: string;
      let processingState: string | undefined;
      const recorder: VarReadRecorder = { touched: new Set<string>(), volatile: false };
      if (args.context.messageId) recorder.touched.add(messageReloadDepKey(args.context.messageId));
      try {
        const rowlessAtActions = snap.atActions.filter(isRowlessAtAction);
        let liveSnap = (snap.luaTriggers.length > 0 || rowlessAtActions.length > 0)
          ? withCurrentDisplayMessage(snap, args.context, args.content)
          : snap;
        let body = parseDisplayCaller(buildInput(liveSnap, args.content, args.context), recorder);
        processingState = displayAssetBaseline(body);
        if (liveSnap.luaTriggers.length > 0) {
          // Risu ChatBody reruns parsing on input changes and GUI reloads, not persistence echoes.
          // Keep the host's outer render cache; every actual resolution still executes Lua.
          body = await runEditDisplayChain(
            liveSnap,
            body,
            args.context,
            (t) => {
              const current = getDisplaySnapshot(chatId);
              const source = current?.characterId === liveSnap.characterId ? current : liveSnap;
              const { currentMessageRoleOverride: _messageRole, ...input } = buildInput(source, t, args.context);
              return evaluate(t, buildEvaluatorContext({
                ...input,
                recorder, commit: false, rmVar: false, runVar: false, cbsContext: true, visualize: false,
                reparseMacroResults: false, currentMessageIndexOverride: -1,
              }));
            },
            (vars) => writeback?.(chatId, vars),
            // Same key shape as the CBS recorder so snapshot-diff invalidation
            // matches entries whose var reads happened inside Lua.
            (name, scope) => {
              if (scope === 'global') recorder.touched.add(`global:${name}`);
              else {
                recorder.touched.add(`chat:${name}`);
                recorder.touched.add(`local:${name}`);
              }
            },
            () => recorder.touched.add(MSG_DEP_KEY),
          );
          const current = getDisplaySnapshot(chatId);
          if (current?.characterId === liveSnap.characterId) {
            liveSnap = withCurrentDisplayMessage(current, args.context, args.content);
          }
        }
        const displayTriggerResult = await runDisplayTriggerChain(liveSnap, body);
        body = displayTriggerResult.content;
        if (displayTriggerResult.ran) recorder.volatile = true;
        body = evaluateScriptText(body, (text) => evalTemplate(liveSnap, text, args.context, recorder));
        if (rowlessAtActions.length > 0) {
          for (const action of rowlessAtActions) {
            const dependencies = getRuntimeAtActionDependencies(action);
            if (dependencies.messages) recorder.touched.add(MSG_DEP_KEY);
            if (dependencies.effects) recorder.volatile = true;
          }
          body = await runEditDisplayAtActions(
            liveSnap,
            body,
            args.context,
            rowlessAtActions,
            {
              resolveTemplate: (text) =>
                evalTemplate(liveSnap, text, args.context, recorder),
            },
          );
        }
        feContent = body;
      } catch (err) {
        log.warn(`resolveBody: threw chat=${chatId}: ${String(err)}. Showing raw content.`);
        return null;
      }

      log.info(`resolveBody.dbg chat=${chatId} msg=${args.context.messageId ?? '?'} lua=${snap.luaTriggers.length} at=${snap.atActions.length} inMarks=[${dbgMarks(args.content)}] outMarks=[${dbgMarks(feContent)}] cacheable=${!recorder.volatile} touched=${recorder.touched.size}`);

      return {
        content: feContent,
        ...(processingState !== undefined ? { processingState } : {}),
        touchedVars: [...recorder.touched],
        cacheable: !recorder.volatile,
      };
    },
    async resolveTemplates(args: SpindleDisplayTemplatesArgs): Promise<SpindleDisplayTemplatesResult | null> {
      const chatId = args.context.chatId;
      if (!chatId) return null;
      const snap = await getSnapshotOrWait(chatId);
      if (!snap) return null;

      const resolved: Record<string, string> = {};
      const touchedVars: Record<string, string[]> = {};
      const cacheable: Record<string, boolean> = {};
      try {
        for (const [key, template] of Object.entries(args.templates)) {
          const recorder: VarReadRecorder = { touched: new Set<string>(), volatile: false };
          const context = args.context as PresetDisplayContext;
          const sourceRule = /^(?:find|replace):(.+)$/.exec(key)?.[1];
          resolved[key] = sourceRule && context.presetRegexIds?.includes(sourceRule)
            ? nativeTemplateResolver(snap, context, recorder, true)(template)
            : runPipeline(buildInput(snap, template, context), { recorder });
          touchedVars[key] = [...recorder.touched];
          cacheable[key] = !recorder.volatile;
        }
      } catch (err) {
        log.warn(`resolveTemplates: runPipeline threw chat=${chatId}: ${String(err)}. Showing raw content.`);
        return null;
      }

      return { resolved, touchedVars, cacheable };
    },
    async applyScripts(args: SpindleDisplayScriptsArgs): Promise<SpindleDisplayResolveResult | null> {
      const chatId = args.context.chatId;
      if (!chatId) return null;
      const snap = await getSnapshotOrWait(chatId);
      if (!snap) return null;

      let feContent: string;
      const recorder: VarReadRecorder = { touched: new Set<string>(), volatile: false };
      if (args.context.messageId) recorder.touched.add(messageReloadDepKey(args.context.messageId));
      try {
        feContent = args.scripts.length === 0 ? args.content
          : await runApply(snap, args, recorder, activationPatterns, scriptCache);
        if (args.processingState !== feContent) {
          feContent = finalizeDisplayAssets(buildInput(snap, feContent, args.context), recorder);
        }
      } catch (err) {
        log.warn(`applyScripts: threw chat=${chatId}: ${String(err)}. Showing raw content.`);
        return null;
      }

      log.info(`applyScripts.dbg chat=${chatId} msg=${args.context.messageId ?? '?'} placement=${args.context.isUser ? 'user' : 'ai'} rules=${args.scripts.length} inMarks=[${dbgMarks(args.content)}] outMarks=[${dbgMarks(feContent)}] cacheable=${!recorder.volatile}`);

      const content = preserveRisuForms(stripDisplayStyleImports(feContent), args.context.messageId);
      noteOutput(args.context.messageId, content);
      return {
        content,
        touchedVars: [...recorder.touched],
        cacheable: !recorder.volatile,
      };
    },
  };
}
