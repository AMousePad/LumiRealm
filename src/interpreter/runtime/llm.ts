import { removeThoughts } from '../../core/preset/thoughts.js';
import { toStr } from '../../util/coerce.js';
import { makeSafeLogger } from '../../log/safe-log.js';
import type { HostApi } from '../host.js';
import type { AuxDebugCaptureEvent } from './dispatch-context.js';
import { normalizeRoleToLumi } from '../../util/role-coerce.js';

const _log = makeSafeLogger('runtime.runLLM');

export interface SubmodelRouting {
  readonly submodelConnectionId: string | null;
  readonly submodelModelOverride: string | null;
  readonly submodelParamsWire: Record<string, number> | null;
  readonly auxDebugCapture?: ((event: AuxDebugCaptureEvent) => void) | undefined;
  readonly submodelPrefillCompat?: boolean;
  readonly auxPrefillCompat?: boolean;
  readonly parseTemplate?: (text: string) => string;
}

function parseChatML(data: string): { role: string; content: string }[] | null {
  const text = data.trim();
  if (!text.startsWith('<|im_start|>')) return null;
  return text.split('<|im_start|>').filter(part => part !== '').map(part => {
    const header = part.match(/^(user|system|assistant)(?:<\|im_sep\|>|[ \n])/);
    const body = (header ? part.slice(header[0].length) : part).trim();
    return {
      role: header?.[1] ?? 'user',
      content: removeThoughts(body.endsWith('<|im_end|>') ? body.slice(0, -'<|im_end|>'.length) : body),
    };
  });
}

// model is a CHANNEL keyword ('model' | 'submodel'), not a model name.
export async function runLLM(
  api: HostApi,
  routing: SubmodelRouting,
  value: unknown,
  model: string,
  _streaming?: boolean,
  failureText?: string,
): Promise<string> {
  void _streaming;
  if (!api.llm) return 'Error: api.llm not available';
  const useSubmodel = model === 'submodel';
  const connId = useSubmodel ? routing.submodelConnectionId : null;
  const modelOverride = useSubmodel ? routing.submodelModelOverride : null;
  const paramsWire = useSubmodel ? routing.submodelParamsWire : null;
  const prefillCompat = useSubmodel ? routing.submodelPrefillCompat : routing.auxPrefillCompat;
  const req: {
    messages: readonly { role: string; content: string }[];
    connectionId?: string;
    model?: string;
    parameters?: Record<string, number>;
    prefillCompat?: boolean;
  } = {
    messages: parseChatML(toStr(value))?.map(message => ({ ...message, content: routing.parseTemplate?.(message.content) ?? message.content }))
      ?? [{ role: 'user', content: toStr(value) }],
    ...(connId ? { connectionId: connId } : {}),
    ...(modelOverride ? { model: modelOverride } : {}),
    ...(paramsWire ? { parameters: paramsWire } : {}),
    ...(prefillCompat ? { prefillCompat: true } : {}),
  };
  _log.info(
    `channel=${model} useSubmodel=${useSubmodel} ` +
      `submodelConn=${routing.submodelConnectionId ?? '<inherit-aux>'} ` +
      `submodelModel=${routing.submodelModelOverride ?? '<connection>'}`,
  );
  const captureChannel: 'submodel' | null = useSubmodel ? 'submodel' : null;
  const tStart = Date.now();
  if (captureChannel && routing.auxDebugCapture) {
    try {
      routing.auxDebugCapture({
        kind: 'request',
        channel: captureChannel,
        auxConnectionId: connId,
        auxModelOverride: modelOverride,
        elapsedMs: null,
        payload: req,
      });
    } catch { }
  }
  try {
    const result = await api.llm.generate(req);
    const content = toStr(result && result.content);
    if (captureChannel && routing.auxDebugCapture) {
      try {
        routing.auxDebugCapture({
          kind: 'response',
          channel: captureChannel,
          auxConnectionId: connId,
          auxModelOverride: modelOverride,
          elapsedMs: Date.now() - tStart,
          payload: { content },
        });
      } catch { }
    }
    return content;
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (captureChannel && routing.auxDebugCapture) {
      try {
        routing.auxDebugCapture({
          kind: 'error',
          channel: captureChannel,
          auxConnectionId: connId,
          auxModelOverride: modelOverride,
          elapsedMs: Date.now() - tStart,
          payload: { message },
        });
      } catch { }
    }
    _log.warn(`channel=${model} failed: ${message}`);
    return failureText ?? 'Error: ' + message;
  }
}

export const AX_LLM_MODES: ReadonlySet<unknown> = new Set(['emotion', 'memory', 'otherAx', 'submodel', 'translate']);

export function axLLMMode(optionsStr: unknown): unknown {
  let options: unknown;
  try { options = JSON.parse(toStr(optionsStr)); } catch { }
  return (options as { mode?: unknown } | null | undefined)?.mode ?? 'otherAx';
}

export function parseLuaPromptArg(promptStr: unknown): { role: string; content: string }[] {
  let parsed: unknown;
  try { parsed = JSON.parse(toStr(promptStr)); }
  catch { parsed = toStr(promptStr); }
  if (typeof parsed === 'string') {
    return [{ role: 'user', content: parsed }];
  }
  if (Array.isArray(parsed)) {
    return parsed.map((m) => {
      const o = m as { role?: unknown; content?: unknown };
      const role = typeof o.role === 'string' ? normalizeRoleToLumi(o.role) : null;
      return { role: role ?? 'assistant', content: toStr(o.content) };
    });
  }
  return [{ role: 'user', content: JSON.stringify(parsed) }];
}
