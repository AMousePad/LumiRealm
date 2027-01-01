import type { FrontendToBackend, BackendToFrontend } from '../types/messages.js';

export const REPAIR_IN_PROGRESS = 'A repair is in progress. Try again once it finishes.';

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

export interface HandlerCallCtx {
  readonly frontendSessionId?: string;
  readonly userId: string;
  readonly send: (msg: BackendToFrontend, userId: string, frontendSessionId?: string) => void;
  readonly log: {
    readonly info: (m: string) => void;
    readonly warn: (m: string) => void;
    readonly error: (m: string) => void;
  };
  readonly errMsg: (e: unknown) => string;
}
