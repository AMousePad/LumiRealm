import type { NaiSettings } from '../../state/settings/settings-store.js';
import type { AuxDebugCaptureEvent, DispatchContext } from './dispatch-context.js';
import { samplersToWire } from './samplers-wire.js';
import type { TriggerRuntimeOpts } from './types.js';

export interface ModelRouting {
  /** Null means the user's default connection, here and below. */
  readonly auxConnectionId: string | null;
  readonly auxModelOverride: string | null;
  readonly auxParamsWire: Record<string, number> | null;
  readonly auxPrefillCompat: boolean;
  readonly submodelConnectionId: string | null;
  readonly submodelModelOverride: string | null;
  readonly submodelParamsWire: Record<string, number> | null;
  readonly submodelPrefillCompat: boolean;
  readonly imageConnectionId: string | null;
  readonly imageModelOverride: string | null;
  readonly naiSettings: NaiSettings | null;
  readonly auxDebugCapture: ((event: AuxDebugCaptureEvent) => void) | undefined;
}

// The submodel falls back to the aux settings when unset.
export function resolveModelRouting(opts: TriggerRuntimeOpts, context: DispatchContext): ModelRouting {
  const auxConnectionId = opts.auxConnectionId ?? context.auxConnectionId ?? null;
  const auxModelOverride = opts.auxModelOverride ?? context.auxModelOverride ?? null;
  const auxSamplers = opts.auxSamplers ?? context.auxSamplers ?? null;
  const auxPrefillCompat = Boolean(opts.auxPrefillCompat ?? context.auxPrefillCompat ?? false);
  return {
    auxConnectionId,
    auxModelOverride,
    auxParamsWire: samplersToWire(auxSamplers),
    auxPrefillCompat,
    submodelConnectionId: opts.submodelConnectionId ?? context.submodelConnectionId ?? auxConnectionId,
    submodelModelOverride: opts.submodelModelOverride ?? context.submodelModelOverride ?? auxModelOverride,
    submodelParamsWire: samplersToWire(opts.submodelSamplers ?? context.submodelSamplers ?? auxSamplers),
    submodelPrefillCompat: Boolean(opts.submodelPrefillCompat ?? context.submodelPrefillCompat ?? auxPrefillCompat),
    imageConnectionId: opts.imageConnectionId ?? context.imageConnectionId ?? null,
    imageModelOverride: opts.imageModelOverride ?? context.imageModelOverride ?? null,
    naiSettings: opts.naiSettings ?? context.naiSettings ?? null,
    auxDebugCapture: opts.auxDebugCapture ?? context.auxDebugCapture,
  };
}
