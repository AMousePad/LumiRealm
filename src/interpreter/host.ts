// HostApi - surface the interpreter needs from its host.
// Tests inject MockHostApi; production uses spindle-host.ts.
// Throws RisuCompatUnsupportedError when a needed surface is absent.

import type { LoreBook } from '../core/schemas/lorebook.js';

export interface HostMessage {
  readonly id: string;
  readonly content: string;
  /** Native text stays a string; Lua can retain a different data type. */
  readonly luaData?: { readonly value?: unknown; readonly text?: string } | null | undefined;
  readonly role: 'user' | 'assistant' | 'system' | string;
  /** Milliseconds since the Unix epoch, matching Risu chat.message.time. */
  readonly createdAt?: number;
  readonly speaker?: string;
  readonly greetingIndex?: number;
}

export interface HostCharacter {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly firstMessage?: string;
  readonly alternateGreetings?: readonly string[];
  readonly worldBookIds?: readonly string[];
  // Lumi image_id column; null when no avatar uploaded.
  readonly imageId?: string | null;
  readonly [k: string]: unknown;
}

export interface HostPersona {
  readonly name?: string;
  readonly id: string;
  readonly description?: string;
  readonly imageId?: string | null;
  readonly [k: string]: unknown;
}

export interface HostWorldInfoEntry {
  readonly id: string;
  readonly worldBookId?: string;
  readonly key?: string | readonly string[];
  readonly content?: string;
  readonly comment?: string;
  readonly orderValue?: number;
  readonly disabled?: boolean;
  readonly constant?: boolean;
  readonly [k: string]: unknown;
}

export interface InjectOpts {
  readonly mode?: 'context' | 'intercept';
  readonly role?: 'system' | 'user' | 'assistant';
  readonly position?: 'start' | 'historyend' | 'promptend';
  readonly depth?: number;
}

export interface HostDomHandle {
  on(event: string, cb: (ev: { dataset?: Record<string, string | undefined> }) => void): () => void;
  remove(): void;
}

/** Raw result of the host's permission-gated CORS proxy (`spindle.cors`).
 *  The host returns the plain `{status, statusText, headers, body}` shape with
 *  the response text in `body` (text is the default `responseType`). */
export interface HostCorsResponse {
  readonly status?: number;
  readonly statusText?: string;
  /** Response body as text. */
  readonly body?: string;
  /** Present only if a host returns a Response-like object instead of the
   *  plain shape; `body` is preferred when both exist. */
  readonly text?: () => Promise<string>;
}

/** Permission-gated host CORS proxy (`spindle.cors`). Backs Lua `request`. */
export type HostCorsFetch = (
  url: string,
  init?: { readonly method?: string },
) => Promise<HostCorsResponse>;

export interface HostApi {
  readonly luaStateScope?: object;
  readonly userId?: string;
  readonly getGlobalVariables?: () => Promise<Record<string, string>>;
  readonly chat: {
    getChatId?: () => string | null;
    getMessages(): Promise<readonly HostMessage[]>;
    sendMessage(content: string, opts?: { role?: string; messageId?: string; beforeId?: string; createdAt?: number; luaData?: NonNullable<HostMessage['luaData']> | null }): Promise<{ id: string }>;
    editMessage(id: string, content: string | undefined, opts?: { role?: string; createdAt?: number; luaData?: NonNullable<HostMessage['luaData']> | null }): Promise<void>;
    deleteMessage(id: string): Promise<void>;
    getMetadata(key: string): Promise<unknown>;
    setMetadata(key: string, value: unknown): Promise<void>;
    upsertLocalLore?(entry: LoreBook): Promise<void>;
    replaceLocalLore?(entries: readonly LoreBook[]): Promise<void>;
    inject(id: string, content: string, opts?: InjectOpts): Promise<void>;
    setExpression?(name: string): Promise<void>;
  };
  readonly characters: {
    get(id: string): Promise<HostCharacter>;
    update(id: string, patch: Partial<HostCharacter>): Promise<void>;
    setExpression?(name: string): Promise<void>;
  };
  readonly worldInfo?: {
    resolveForChat?: (reserveTokens?: number) => Promise<readonly { content: string; role: 'system' | 'user' | 'assistant' }[]>;
    createCharacterEntry?: (entry: Partial<HostWorldInfoEntry>) => Promise<HostWorldInfoEntry>;
    entries: {
      list(bookId: string, opts?: { limit?: number }): Promise<{ data: readonly HostWorldInfoEntry[] }>;
      create(bookId: string, entry: Partial<HostWorldInfoEntry>): Promise<HostWorldInfoEntry>;
      update(id: string, patch: Partial<HostWorldInfoEntry>): Promise<HostWorldInfoEntry>;
      delete(id: string): Promise<void>;
    };
  };
  readonly personas?: {
    getActive(): Promise<HostPersona | null>;
    update(id: string, patch: Partial<HostPersona>): Promise<void>;
  };
  readonly ui?: {
    toast?: (msg: string, kind?: 'info' | 'error' | 'warning' | 'success') => void;
    // Risu scriptings.ts alertNormal/alertError; awaits acknowledgement.
    alert?: (msg: string, kind?: 'info' | 'error' | 'warning' | 'success') => Promise<void>;
    prompt?: (message: string, defaultValue?: string) => Promise<string | null>;
    confirm?: (message: string, defaultValue?: string) => Promise<boolean>;
    // Returns the zero-based index as a string, or null on dismissal.
    pick?: (title: string, options: readonly string[]) => Promise<string | null>;
    dom?: {
      inject: (selector: string, html: string, opts?: { id?: string }) => HostDomHandle;
    };
  };
  readonly broadcast?: {
    emit(topic: string, data: unknown): void;
    on(topic: string, cb: (data: unknown) => void): () => void;
  };
  readonly llm?: {
    generate(req: {
      messages: readonly { role: string; content: string }[];
      model?: string;
      provider?: string;
      connectionId?: string;
      parameters?: Record<string, number>;
      prefillCompat?: boolean;
    }): Promise<{ content: string }>;
    listConnections?(): Promise<readonly {
      readonly id: string;
      readonly name: string;
      readonly provider: string;
      readonly model: string;
      readonly is_default: boolean;
    }[]>;
  };
  readonly imageGen?: {
    generate(prompt: string, opts?: {
      negativePrompt?: string;
      connectionId?: string;
      model?: string;
      parameters?: Record<string, unknown>;
      /** Raw request fields that only a NovelAI connection understands. */
      novelAiRequest?: Record<string, unknown>;
      includeDataUrl?: boolean;
    }): Promise<{ imageId?: string; imageUrl?: string; imageDataUrl?: string } | string>;
  };
  readonly images?: {
    uploadFromDataUrl(dataUrl: string, name?: string): Promise<string | { id: string }>;
    getUrl?(id: string): string;
  };
  /** Host CORS proxy (`spindle.cors`). Absent on hosts without the API; Lua
   *  `request` then resolves its "internal error" payload instead of rejecting. */
  readonly corsFetch?: HostCorsFetch;
  readonly tokens?: {
    count(text: string): Promise<number>;
  };
  readonly utils?: {
    template?: {
      render(text: string, vars: Record<string, unknown>): Promise<string>;
    };
  };
  readonly variables?: {
    local?: {
      get<T>(key: string, def?: T): Promise<T>;
      set(key: string, value: unknown): Promise<void>;
      delete(key: string): Promise<boolean>;
      has(key: string): Promise<boolean>;
      clear(): Promise<void>;
    };
    global?: {
      get<T>(key: string, def?: T): Promise<T>;
      set(key: string, value: unknown): Promise<void>;
      delete(key: string): Promise<boolean>;
    };
  };
}
