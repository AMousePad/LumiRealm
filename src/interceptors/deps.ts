import type { LlmMessage } from '../adapters/spindle-extras.js';
import type { ActiveCard } from '../interpreter/dispatch.js';
import type { StoredRisuCard } from '../core/payload/types.js';
import { userIdAls } from '../interpreter/runtime/als.js';
import type { FrontendLuaOperation } from '../frontend-lua/protocol.js';
import type { RisuCompatSettings } from '../state/settings/settings-store.js';
import type { RunnerDispatchResult } from './prompt-regex-runner-client.js';

export interface CreateLumiInterceptorsDeps {
  readonly executeFrontend: <T>(chatId: string, characterId: string, operation: FrontendLuaOperation, userId: string | undefined, sessionId: string | undefined, signal?: AbortSignal) => Promise<T>;
  readonly prepareTriggerContext: import('../state/chat/readonly-resolver.js').ReadonlyResolver['prepareTriggerContext'];
  readonly activeCardByChat: Map<string, ActiveCard>;
  readonly captureUserId: (userId: string | undefined, where: string) => void;
  readonly isPromptRegexAuthoritative: (chatId: string) => boolean;
  readonly dispatchPromptRegex: (
    prebuilt: import('./prompt-regex-apply.js').PrebuiltPipelineInput,
    scripts: readonly import('../core/regex/regex-core.js').RegexCoreScript[],
    messages: LlmMessage[],
    userId: string | undefined,
  ) => Promise<RunnerDispatchResult>;
  readonly ensureActiveCardForChat: (
    chatId: string,
    characterId: string | null,
    userId: string | undefined,
  ) => Promise<ActiveCard | null>;
  readonly getCachedSettingsSync: (userId: string | undefined) => RisuCompatSettings;
  readonly modulesByNamespaceFromCard: (
    card: StoredRisuCard,
  ) => Readonly<Record<string, readonly string[]>> | null;
  readonly resolveReadonly: (
    template: string,
    chatId: string,
    characterId: string,
    userId: string | undefined,
    opts?: { cbsContext?: boolean; rmVar?: boolean },
  ) => Promise<string>;
  readonly resolveReadonlyMany: (
    templates: readonly string[],
    chatId: string,
    characterId: string,
    userId: string | undefined,
    opts?: import('../state/chat/readonly-resolver.js').LoreResolutionOptions,
  ) => Promise<readonly string[]>;
  readonly runMessageVarPass: (chatId: string, characterId: string, userId: string) => Promise<void>;
  readonly runBinding: (
    active: ActiveCard,
    chatId: string,
    binding: 'input' | 'start',
    userId: string | undefined,
    frontendSessionId?: string,
    signal?: AbortSignal,
  ) => Promise<{ stopSending: boolean }>;
  readonly log: {
    readonly info: (m: string) => void;
    readonly warn: (m: string) => void;
    readonly error: (m: string) => void;
    readonly trace: (m: string) => void;
    readonly debug: (m: string) => void;
  };
  readonly errMsg: (e: unknown) => string;
}

export function withMaybeUser<T>(userId: string | undefined, fn: () => Promise<T>): Promise<T> {
  return userId !== undefined ? (userIdAls.run(userId, fn) as Promise<T>) : fn();
}
