import type { VariableScopes } from "../../types/messages.js";

export interface VariableSnapshotEntry {
  readonly scopes: VariableScopes;
  readonly defaults: Readonly<Record<string, string>>;
  readonly seq: number;
  readonly ts: number;
}

export interface VariableApplyResult {
  readonly changed: boolean;
  readonly entry: VariableSnapshotEntry;
}

export class VariableStateStore {
  #byChat = new Map<string, VariableSnapshotEntry>();
  #signatureByChat = new Map<string, string>();

  applySnapshot(
    chatId: string,
    scopes: VariableScopes,
    defaults: Readonly<Record<string, string>>,
  ): VariableApplyResult {
    const sig = signature(scopes, defaults);
    const existing = this.#byChat.get(chatId);
    if (existing && this.#signatureByChat.get(chatId) === sig) {
      return { changed: false, entry: existing };
    }
    const seq = (existing?.seq ?? 0) + 1;
    const entry: VariableSnapshotEntry = {
      scopes: {
        local: { ...scopes.local },
        global: { ...scopes.global },
        chat: { ...scopes.chat },
      },
      defaults: { ...defaults },
      seq,
      ts: Date.now(),
    };
    this.#byChat.set(chatId, entry);
    this.#signatureByChat.set(chatId, sig);
    return { changed: true, entry };
  }

  clearChat(chatId: string): void {
    this.#byChat.delete(chatId);
    this.#signatureByChat.delete(chatId);
  }

  current(chatId: string): VariableSnapshotEntry | null {
    return this.#byChat.get(chatId) ?? null;
  }

  reset(): void {
    this.#byChat.clear();
    this.#signatureByChat.clear();
  }
}

function signature(
  scopes: VariableScopes,
  defaults: Readonly<Record<string, string>>,
): string {
  return JSON.stringify({
    l: sortedRecord(scopes.local),
    g: sortedRecord(scopes.global),
    c: sortedRecord(scopes.chat),
    d: sortedRecord(defaults),
  });
}

function sortedRecord(rec: Readonly<Record<string, string | null>>): Array<[string, string | null]> {
  const keys = Object.keys(rec).sort();
  return keys.map((k) => [k, rec[k]!]);
}
