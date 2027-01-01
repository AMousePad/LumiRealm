import type { TriggerScript } from '../core/schemas/index.js';
import { prepareTriggerEntries } from '../core/mappers/triggers.js';
import type { RisuPayload } from '../core/payload/types.js';
import {
  makeRisuTriggerRuntime,
} from './runtime.js';
import type { ExecuteOpts } from './lua-engine.js';
import { FrontendLuaUnavailableError } from '../core/errors.js';
import type { HostApi } from './host.js';
import type { DispatchData, ScriptNS, TriggerRuntimeOpts } from './runtime/types.js';
import type { RisuBinding } from './runtime/types.js';
import { makeSafeLogger } from '../log/safe-log.js';
import { interpretTrigger, type InterpConsole } from './trigger-interpreter.js';
import { withTriggerDepth } from './runtime/als.js';
import { createTriggerLocalState, type TriggerLocalState } from './runtime/vars.js';
import { commitInvocation, type TriggerInvocationState } from './runtime/invocation.js';
import { setCurrentTriggerId } from './current-trigger-id.js';

type ManualRunner = (name: string, ctx: { api: HostApi; data: DispatchData; invocationState?: TriggerInvocationState }) => Promise<{ aborted?: boolean } | void>;

export interface DispatcherScriptNS extends ScriptNS {
  registerManual(runner: ManualRunner): void;
}

export type LuaExecutor = (code: string, globals: Record<string, unknown>, opts?: ExecuteOpts) => Promise<unknown>;

export function makeDispatcherScriptNS(execute: LuaExecutor = async () => { throw new FrontendLuaUnavailableError('Lua execution requires a frontend executor'); }): DispatcherScriptNS {
  const nlog = makeSafeLogger('scriptNS').info;
  let manual: ManualRunner | undefined;
  const risuCompatLua = { execute };
  return {
    async require(name: string): Promise<unknown> {
      if (name === 'risu-compat-lua') { nlog(`require('risu-compat-lua') → OK`); return risuCompatLua; }
      if (manual && name.startsWith('risu-manual-')) {
        const runner = manual;
        nlog(`require('${name}') → manual OK`);
        return { run: (ctx: Parameters<ManualRunner>[1]) => runner(name.slice('risu-manual-'.length), ctx) };
      }
      nlog(`require('${name}') → NULL (not found)`);
      return null;
    },
    registerManual(runner) { manual = runner; },
  };
}

interface TriggerRtOpts {
  readonly displayMode: boolean;
  readonly lowLevelAccess: boolean;
  readonly binding: RisuBinding;
  readonly characterId: string;
}

export interface CompiledTriggerEntry {
  readonly name: string;
  readonly type: 'trigger' | 'library';
  readonly triggers: readonly string[];
  readonly binding: RisuBinding;
  readonly source: TriggerScript;
  readonly rtOpts: TriggerRtOpts;
}

export function prepareTriggers(
  payload: RisuPayload,
  characterId: string,
): readonly CompiledTriggerEntry[] {
  const rawTriggers = payload.triggers as readonly TriggerScript[];
  return prepareTriggerSources(rawTriggers, characterId);
}

export function prepareTriggerSources(rawTriggers: readonly TriggerScript[], characterId: string): readonly CompiledTriggerEntry[] {
  return prepareTriggerEntries(rawTriggers).map(entry => ({
    ...entry,
    binding: entry.source.type,
    rtOpts: {
      displayMode: entry.source.type === 'display',
      lowLevelAccess: Boolean(entry.source.lowLevelAccess),
      binding: entry.source.type,
      characterId,
    },
  }));
}


export interface DispatchCtx {
  readonly compiledTriggers: readonly CompiledTriggerEntry[];
  readonly api: HostApi;
  readonly data: DispatchData;
  readonly scriptNS: DispatcherScriptNS;
  readonly opts: TriggerRuntimeOpts;
}

export function triggerMatchesBinding(
  t: CompiledTriggerEntry,
  binding: RisuBinding,
): boolean {
  const firstEffect = t.source?.effect?.[0];
  const isLuaOrCode = firstEffect?.type === 'triggerlua' || firstEffect?.type === 'triggercode';
  if (isLuaOrCode) return true;
  if (t.type !== 'trigger') return false;
  return t.binding === binding;
}

export interface DispatchBindingOutcome {
  /** True when any trigger requested stopSending (Risu stopChat / v1 stop effect). */
  readonly stopSending: boolean;
  /** True when any trigger asked for another reply. */
  readonly sendAIprompt: boolean;
}

export async function dispatchBinding(
  ctx: DispatchCtx,
  binding: RisuBinding,
  onError?: (err: unknown, triggerName: string) => void,
): Promise<DispatchBindingOutcome> {
  const dlog = makeSafeLogger('dispatcher').info;
  const matches = ctx.compiledTriggers.filter((t) => triggerMatchesBinding(t, binding));
  dlog(`dispatchBinding: binding=${binding} matches=${matches.length}/${ctx.compiledTriggers.length} data=${JSON.stringify(ctx.data).slice(0, 200)}`);
  let stopSending = false;
  let sendAIprompt = false;
  let varsFlushed = false;
  const localState = createTriggerLocalState();
  const invocationState = ctx.opts.invocationState ?? { stopSending: false };
  let aborted = false;
  for (const entry of matches) {
    const tStart = Date.now();
    dlog(`→ trigger START name=${entry.name} binding=${entry.binding} triggers=${JSON.stringify(entry.triggers)} effects=${entry.source?.effect?.length ?? 0}`);
    const flags = { stopSending: false, varsFlushed: false, sendAIprompt: false };
    try {
      const result = await runInterpretedTrigger(
        entry,
        ctx.api,
        ctx.data,
        ctx.scriptNS,
        { ...ctx.opts, binding, displayMode: binding === 'display', localState, invocationState },
        flags,
      );
      if (result === 'abort') { aborted = true; break; }
      dlog(`← trigger DONE name=${entry.name} elapsed=${Date.now() - tStart}ms stopSending=${flags.stopSending}`);
    } catch (err) {
      dlog(`× trigger ERROR name=${entry.name} elapsed=${Date.now() - tStart}ms msg=${(err as Error).message} stopSending=${flags.stopSending}`);
      aborted = true;
      if (onError) onError(err, entry.name);
      else throw err;
      break;
    } finally {
      if (flags.stopSending) stopSending = true;
      if (flags.sendAIprompt) sendAIprompt = true;
      if (flags.varsFlushed) varsFlushed = true;
    }
  }
  if (!aborted && !ctx.opts.invocationState) await commitInvocation(invocationState, ctx.opts.chatId, binding === 'start', binding !== 'input');
  if (!aborted && varsFlushed) ctx.opts.stateChanged?.('variables');
  return { stopSending: !aborted && stopSending, sendAIprompt: !aborted && sendAIprompt };
}

function makeMirroredConsole(name: string): InterpConsole {
  const L = makeSafeLogger(`trigger[${name}]`);
  const fmt = (a: unknown[]): string =>
    a
      .map((x) => {
        try { return typeof x === 'string' ? x : JSON.stringify(x); } catch { return String(x); }
      })
      .join(' ')
      .slice(0, 600);
  return {
    log: (...a: unknown[]) => L.info(`console.log: ${fmt(a)}`),
    warn: (...a: unknown[]) => L.info(`console.warn: ${fmt(a)}`),
    error: (...a: unknown[]) => L.error(`console.error: ${fmt(a)}`),
    info: (...a: unknown[]) => L.info(`console.info: ${fmt(a)}`),
  };
}

// Risu's `arg.displayMode`: set by a render pass only, never derived from the
// declared type. Deriving it would make variables ephemeral on manual clicks.
interface TriggerInvocation extends TriggerRuntimeOpts {
  readonly binding: RisuBinding;
  readonly displayMode: boolean;
  readonly localState: TriggerLocalState;
  readonly invocationState: TriggerInvocationState;
}

async function runInterpretedTrigger(
  entry: CompiledTriggerEntry,
  api: HostApi,
  data: DispatchData,
  scriptNS: DispatcherScriptNS,
  invocation: TriggerInvocation,
  outFlags?: { stopSending: boolean; varsFlushed?: boolean; sendAIprompt?: boolean },
): Promise<'abort' | void> {
  return await withTriggerDepth(async () => {
    const rLog = makeSafeLogger(`runTrigger[${entry.name}]`);
    const t0 = Date.now();
    const rt = await makeRisuTriggerRuntime(api, data, scriptNS, {
      ...invocation,
      displayMode: invocation.displayMode,
      copyCharacter: !invocation.displayMode,
      lowLevelAccess: entry.rtOpts.lowLevelAccess,
      binding: invocation.binding,
      characterId: entry.rtOpts.characterId,
      localState: invocation.localState,
      invocationState: invocation.invocationState,
      ...(invocation.moduleLorebooks ? { moduleLorebooks: invocation.moduleLorebooks } : {}),
    });
    try {
      const result = await interpretTrigger(entry.source, rt, makeMirroredConsole(entry.name), {
        displayMode: invocation.displayMode,
        lowLevelAccess: entry.rtOpts.lowLevelAccess,
      });
      rLog.info(`RETURN OK elapsed=${Date.now() - t0}ms`);
      return result;
    } catch (err) {
      rLog.error(`THREW elapsed=${Date.now() - t0}ms — ${(err as Error).message}\n${(err as Error).stack ?? ''}`);
      throw err;
    } finally {
      if (outFlags && rt.stopSending) outFlags.stopSending = true;
      if (outFlags && rt.sendAIprompt) outFlags.sendAIprompt = true;
      const flushedDirty = await rt.flush();
      if (outFlags && flushedDirty) outFlags.varsFlushed = true;
    }
  });
}

export async function dispatchByManualName(
  ctx: DispatchCtx,
  manualName: string,
  onError?: (err: unknown, triggerName: string) => void,
  outFlags?: { stopSending: boolean; varsFlushed?: boolean; aborted?: boolean },
): Promise<number> {
  const dlog = makeSafeLogger('dispatcher').info;
  const matches = ctx.compiledTriggers.filter((t) => {
    const firstEffect = t.source?.effect?.[0];
    const isLuaOrCode = firstEffect?.type === 'triggerlua' || firstEffect?.type === 'triggercode';
    if (isLuaOrCode) return true;
    return manualName ? t.source?.comment === manualName : t.binding === 'manual';
  });
  dlog(`dispatchByManualName: name="${manualName}" matches=${matches.length}/${ctx.compiledTriggers.length}`);
  let fired = 0;
  const flags = { stopSending: false, varsFlushed: false };
  const localState = createTriggerLocalState();
  const invocationState = ctx.opts.invocationState ?? { stopSending: false };
  let aborted = false;
  for (const entry of matches) {
    try {
      const result = await runInterpretedTrigger(
        entry,
        ctx.api,
        { ...ctx.data, manualName },
        ctx.scriptNS,
        { ...ctx.opts, binding: 'manual', displayMode: false, localState, invocationState },
        flags,
      );
      fired++;
      if (result === 'abort') { aborted = true; break; }
      dlog(`dispatchByManualName: fired entry name=${entry.name} type=${entry.type} binding=${entry.binding}`);
    } catch (err) {
      aborted = true;
      if (onError) onError(err, entry.name);
      else throw err;
      break;
    }
  }
  if (outFlags) {
    outFlags.aborted = aborted;
    outFlags.stopSending ||= flags.stopSending;
    if (flags.varsFlushed) outFlags.varsFlushed = true;
    if (aborted) outFlags.stopSending = false;
  }
  if (!aborted && !ctx.opts.invocationState) await commitInvocation(invocationState, ctx.opts.chatId);
  if (!aborted && flags.varsFlushed) ctx.opts.stateChanged?.('variables');
  if (outFlags && invocationState.live?.varsFlushed) outFlags.varsFlushed = true;
  return fired;
}

export function registerManualTriggers(
  scriptNS: DispatcherScriptNS,
  compiled: readonly CompiledTriggerEntry[],
  api: HostApi,
  opts: TriggerRuntimeOpts = {},
): void {
  // Risu also resolves Lua function names that are absent from trigger comments.
  scriptNS.registerManual(async (name, ctx) => {
    // Risu clears the id when any manual trigger starts and doesn't restore it for the caller.
    setCurrentTriggerId(null);
    const flags = { stopSending: false, aborted: false };
    await dispatchByManualName(
      { compiledTriggers: compiled, api: ctx.api ?? api, data: ctx.data, scriptNS, opts: { ...opts, binding: 'manual', ...(ctx.invocationState ? { invocationState: ctx.invocationState } : {}) } },
      name,
      (err) => { throw err; },
      flags,
    );
    return { aborted: flags.aborted };
  });
}
