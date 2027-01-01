import type { FrontendToBackend, BackendToFrontend } from '../types/messages.js';

export const REPAIR_IN_PROGRESS = 'A repair is in progress. Try again once it finishes.';

/** Types handled by the realm-domain dispatcher BEFORE the registry runs.
 *  Excluded from HandlerRegistry to keep exhaustiveness scoped to FE-tab messages. */
type RealmHandledType = 'realm_search' | 'realm_info' | 'realm_download';
type RegistryFeType = Exclude<FrontendToBackend['type'], RealmHandledType>;

type FeMessage<T extends RegistryFeType> = Extract<FrontendToBackend, { type: T }>;

export type Handler<T extends RegistryFeType> = (
  msg: FeMessage<T>,
  ctx: HandlerCallCtx,
) => Promise<void>;

export type HandlerRegistry = {
  readonly [K in RegistryFeType]: Handler<K>;
};

/** Per-call context passed alongside the typed msg. Backend builds this once
 *  per onFrontendMessage tick from the userId + module-scope helpers. */
export interface HandlerCallCtx {
  readonly frontendSessionId?: string;
  readonly userId: string;
  /** With a session id only that tab receives the message. */
  readonly send: (msg: BackendToFrontend, userId: string, frontendSessionId?: string) => void;
  readonly log: {
    readonly info: (m: string) => void;
    readonly warn: (m: string) => void;
    readonly error: (m: string) => void;
  };
  readonly errMsg: (e: unknown) => string;
}
