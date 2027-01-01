export type Stored = string | null | undefined;

export const CONFIRM_MS = 8000;

interface PendingWrite {
  base: Stored;
  values: string[];
  timer: ReturnType<typeof setTimeout> | undefined;
}

export interface EditsOptions {
  readonly read: (key: string) => Stored;
  readonly send: (key: string, value: string) => void;
  readonly onUnconfirmed: (key: string) => void;
  readonly keepsText: (key: string) => boolean;
  readonly yields?: (key: string, value: string) => boolean;
}

export class Edits {
  /** Moving a focused field fires blur, which must not count as leaving it. */
  paused = false;
  readonly #drafts = new Map<string, string>();
  readonly #pending = new Map<string, PendingWrite>();
  readonly #failed = new Map<string, string>();
  readonly #sent = new Map<string, string>();

  constructor(private readonly options: EditsOptions) {}

  saved(key: string): Stored {
    return this.#pending.get(key)?.values.at(-1) ?? this.options.read(key);
  }

  shown(key: string): string {
    return this.#drafts.get(key) ?? this.saved(key) ?? '';
  }

  hasDraft(key: string): boolean {
    return this.#drafts.has(key);
  }

  hasFailed(key: string): boolean {
    return this.#failed.has(key);
  }

  failedValue(key: string): string | undefined {
    return this.#failed.get(key);
  }

  failedKeys(): string[] {
    return [...this.#failed.keys()];
  }

  pendingKeys(): string[] {
    return [...this.#pending.keys()];
  }

  sentKeys(): string[] {
    return [...this.#sent.keys()];
  }

  setDraft(key: string, text: string): void {
    this.#drafts.set(key, text);
  }

  commit(key: string): void {
    const draft = this.#drafts.get(key);
    if (draft === undefined || this.paused) return;
    this.revert(key);
    if (draft !== (this.saved(key) ?? '')) this.write(key, draft);
  }

  revert(key: string): void {
    this.#drafts.delete(key);
    this.#failed.delete(key);
  }

  write(key: string, value: string): void {
    this.revert(key);
    const pending = this.#pending.get(key) ?? { base: this.options.read(key), values: [], timer: undefined };
    pending.values.push(value);
    this.#pending.delete(key);
    this.#pending.set(key, pending);
    this.#dispatch(key, pending, value);
  }

  /** The host drops messages while its socket is down, so an unanswered write may never have left. */
  resend(): void {
    for (const [key, pending] of this.#pending) {
      const value = pending.values.at(-1)!;
      pending.values = [value];
      this.#dispatch(key, pending, value);
    }
  }

  #dispatch(key: string, pending: PendingWrite, value: string): void {
    this.#sent.set(key, value);
    clearTimeout(pending.timer);
    pending.timer = setTimeout(() => {
      this.fail(key);
      this.options.onUnconfirmed(key);
    }, CONFIRM_MS);
    this.options.send(key, value);
  }

  #forgetPending(key: string): void {
    clearTimeout(this.#pending.get(key)?.timer);
    this.#pending.delete(key);
  }

  // A push can still carry the value from before a write, so it does not prove that the write failed.
  settle(): [key: string, value: string][] {
    for (const [key, pending] of this.#pending) {
      const stored = this.options.read(key);
      const at = typeof stored === 'string' ? pending.values.lastIndexOf(stored) : -1;
      if (at >= 0) pending.values.splice(0, at + 1);
      else if (stored !== pending.base || this.options.yields?.(key, pending.values.at(-1)!)) pending.values.length = 0;
      pending.base = stored;
      if (pending.values.length === 0) this.#forgetPending(key);
    }
    for (const [key, value] of this.#sent) if (this.options.read(key) === value) this.#sent.delete(key);
    const healed = [...this.#failed].filter(([key, value]) => this.options.read(key) === value);
    for (const [key, value] of healed) {
      this.#failed.delete(key);
      if (this.#drafts.get(key) === value) this.#drafts.delete(key);
    }
    return healed;
  }

  fail(key: string): void {
    const value = this.#pending.get(key)?.values.at(-1) ?? this.#failed.get(key) ?? this.#sent.get(key);
    this.#forgetPending(key);
    if (value === undefined) return;
    this.#failed.set(key, value);
    if (this.options.keepsText(key) && !this.#drafts.has(key)) this.#drafts.set(key, value);
  }

  clear(): void {
    for (const key of this.pendingKeys()) this.#forgetPending(key);
    this.#drafts.clear();
    this.#failed.clear();
    this.#sent.clear();
  }
}
