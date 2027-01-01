import { createAls } from './als-compat.js';

export interface DispatchContext {
  chatId?: string;
  rememberOurWrite?: (chatId: string, msgId: string, content: string) => void;
  binding?: string;
  stateChanged?: () => void;
  auxConnectionId?: string | null;
  auxModelOverride?: string | null;
  auxSamplers?: {
    temperature: number | null;
    maxTokens: number | null;
    contextSize: number | null;
    topP: number | null;
    minP: number | null;
    topK: number | null;
    frequencyPenalty: number | null;
    presencePenalty: number | null;
    repetitionPenalty: number | null;
  };
  submodelConnectionId?: string | null;
  submodelModelOverride?: string | null;
  submodelSamplers?: {
    temperature: number | null;
    maxTokens: number | null;
    contextSize: number | null;
    topP: number | null;
    minP: number | null;
    topK: number | null;
    frequencyPenalty: number | null;
    presencePenalty: number | null;
    repetitionPenalty: number | null;
  };
  auxPrefillCompat?: boolean;
  submodelPrefillCompat?: boolean;
  auxDebugCapture?: (event: AuxDebugCaptureEvent) => void;
  resolveTemplate?: (text: string) => Promise<string>;
  templateContext?: import('./template.js').TriggerTemplateContext;
  imageConnectionId?: string | null;
  imageModelOverride?: string | null;
  naiSettings?: import('../../state/settings/settings-store.js').NaiSettings;
  moduleLorebooks?: readonly unknown[];
}

export interface AuxDebugCaptureEvent {
  readonly kind: 'request' | 'response' | 'error';
  readonly channel: 'aux' | 'submodel';
  readonly auxConnectionId: string | null;
  readonly auxModelOverride: string | null;
  readonly elapsedMs: number | null;
  readonly payload: unknown;
}

const dispatchAls = createAls<DispatchContext>();

export function withDispatchContext<T>(
  ctx: DispatchContext,
  fn: () => Promise<T> | T,
): Promise<T> | T {
  return dispatchAls.run(ctx, fn) as Promise<T> | T;
}

export function getDispatchContext(): DispatchContext | null {
  return dispatchAls.getStore() ?? null;
}
