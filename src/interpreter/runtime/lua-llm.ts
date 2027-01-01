import { makeSafeLogger } from '../../log/safe-log.js';
import { toStr } from '../../util/coerce.js';
import type { HostApi } from '../host.js';
import { AX_LLM_MODES, axLLMMode, parseLuaPromptArg } from './llm.js';
import type { ModelRouting } from './model-routing.js';

const _logLLMMain   = makeSafeLogger('runtime.LLMMain');
const _logAxLLMMain = makeSafeLogger('runtime.axLLMMain');

export interface LuaLlmDeps {
  readonly api: HostApi;
  readonly lowLevelAccess: boolean;
  readonly chatId: string | undefined;
  readonly routing: ModelRouting;
}

export function createLuaLlm({ api, lowLevelAccess, chatId, routing }: LuaLlmDeps): Record<string, unknown> {
  const {
    auxConnectionId, auxModelOverride, auxParamsWire, auxPrefillCompat,
    submodelConnectionId, submodelModelOverride, submodelParamsWire, submodelPrefillCompat,
    auxDebugCapture,
  } = routing;
  return {
    // Returns {success,result} JSON. Gated on lowLevelAccess.
    LLMMain: async (_id: unknown, promptStr: unknown, _useMulti: unknown, _optionsStr: unknown): Promise<string | undefined> => {
      if (!lowLevelAccess) {
        JSON.parse(promptStr as string);
        return undefined;
      }
      if (!api.llm?.generate) {
        return JSON.stringify({
          success: false,
          result: 'risu-compat: api.llm.generate not available on this host',
        });
      }
      const msgs = parseLuaPromptArg(promptStr);
      const tStart = Date.now();
      try {
        const r = await api.llm.generate({ messages: msgs, ...(auxPrefillCompat ? { prefillCompat: true } : {}) });
        const out = toStr(r && r.content);
        _logLLMMain.info(
          `msgs=${msgs.length} elapsed=${Date.now() - tStart}ms ` +
            `out_len=${out.length} chatId=${chatId ?? '<none>'}`,
        );
        return JSON.stringify({ success: true, result: out });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        _logLLMMain.warn(`failed elapsed=${Date.now() - tStart}ms: ${msg}`);
        return JSON.stringify({ success: false, result: 'Error: ' + msg });
      }
    },
    // Same shape as LLMMain. Every mode but submodel uses the aux connection, the only other model setting here.
    axLLMMain: async (_id: unknown, promptStr: unknown, _useMulti: unknown, optionsStr: unknown): Promise<string | undefined> => {
      if (!lowLevelAccess) {
        JSON.parse(promptStr as string);
        return undefined;
      }
      const mode = axLLMMode(optionsStr);
      if (!AX_LLM_MODES.has(mode)) {
        return JSON.stringify({ result: 'Error: Invalid axLLM mode: ' + String(mode), success: false });
      }
      const channel = mode === 'submodel' ? 'submodel' : 'aux';
      const route = mode === 'submodel'
        ? { connectionId: submodelConnectionId, model: submodelModelOverride, params: submodelParamsWire, prefill: submodelPrefillCompat }
        : { connectionId: auxConnectionId, model: auxModelOverride, params: auxParamsWire, prefill: auxPrefillCompat };
      if (!api.llm?.generate) {
        return JSON.stringify({
          success: false,
          result: 'risu-compat: api.llm.generate not available on this host',
        });
      }
      const msgs = parseLuaPromptArg(promptStr);
      const tStart = Date.now();
      const generateReq: {
        messages: { role: string; content: string }[];
        model?: string;
        connectionId?: string;
        parameters?: Record<string, number>;
        prefillCompat?: boolean;
      } = {
        messages: msgs,
        ...(route.connectionId ? { connectionId: route.connectionId } : {}),
        ...(route.model ? { model: route.model } : {}),
        ...(route.params ? { parameters: route.params } : {}),
        ...(route.prefill ? { prefillCompat: true } : {}),
      };
      if (auxDebugCapture) {
        try {
          auxDebugCapture({
            kind: 'request',
            channel,
            auxConnectionId: route.connectionId,
            auxModelOverride: route.model,
            elapsedMs: null,
            payload: generateReq,
          });
        } catch { /* never crash trigger work for diagnostic plumbing */ }
      }
      try {
        const r = await api.llm.generate(generateReq);
        const out = toStr(r && r.content);
        const elapsed = Date.now() - tStart;
        _logAxLLMMain.info(
          `msgs=${msgs.length} elapsed=${elapsed}ms ` +
            `out_len=${out.length} chatId=${chatId ?? '<none>'} ` +
            `mode=${mode} conn=${route.connectionId ?? '<default>'} model=${route.model ?? '<connection>'}`,
        );
        if (auxDebugCapture) {
          try {
            auxDebugCapture({
              kind: 'response',
              channel,
              auxConnectionId: route.connectionId,
              auxModelOverride: route.model,
              elapsedMs: elapsed,
              payload: { content: out },
            });
          } catch { /* */ }
        }
        return JSON.stringify({ success: true, result: out });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const elapsed = Date.now() - tStart;
        _logAxLLMMain.warn(`failed elapsed=${elapsed}ms: ${errMsg}`);
        if (auxDebugCapture) {
          try {
            auxDebugCapture({
              kind: 'error',
              channel,
              auxConnectionId: route.connectionId,
              auxModelOverride: route.model,
              elapsedMs: elapsed,
              payload: { message: errMsg },
            });
          } catch { /* */ }
        }
        return JSON.stringify({ success: false, result: 'Error: ' + errMsg });
      }
    },
    simpleLLM: async (_id: unknown, prompt: unknown): Promise<{ success: true; result: string } | undefined> => {
      if (!lowLevelAccess) return undefined;
      if (!api.llm?.generate) {
        throw new Error('risu-compat: lua.simpleLLM requires api.llm.generate');
      }
      const r = await api.llm.generate({ messages: [{ role: 'user', content: toStr(prompt) }], ...(auxPrefillCompat ? { prefillCompat: true } : {}) });
      return { success: true, result: toStr(r && r.content) };
    },
  };
}
