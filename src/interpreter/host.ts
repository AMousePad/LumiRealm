import type { LoreBook } from '../core/schemas/lorebook.js';

export interface HostMessage {
  readonly id: string;
  readonly content: string;
  readonly luaData?: { readonly value?: unknown; readonly text?: string } | null | undefined;
  readonly role: 'user' | 'assistant' | 'system' | string;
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

export interface HostCorsResponse {
  readonly status?: number;
  readonly statusText?: string;
  readonly body?: string;
  readonly text?: () => Promise<string>;
}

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
    alert?: (msg: string, kind?: 'info' | 'error' | 'warning' | 'success') => Promise<void>;
    prompt?: (message: string, defaultValue?: string) => Promise<string | null>;
    confirm?: (message: string, defaultValue?: string) => Promise<boolean>;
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
      novelAiRequest?: Record<string, unknown>;
      includeDataUrl?: boolean;
    }): Promise<{ imageId?: string; imageUrl?: string; imageDataUrl?: string } | string>;
  };
  readonly images?: {
    uploadFromDataUrl(dataUrl: string, name?: string): Promise<string | { id: string }>;
    getUrl?(id: string): string;
  };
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
