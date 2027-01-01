const STALE_MS = 10_000;

export interface PendingState<T extends object> {
  /** Backend state with the edits that are still on their way applied on top. */
  get(): T | null;
  isPending(key: keyof T): boolean;
  hasPending(): boolean;
  /** True while the last failed edit, or its part for `key`, has neither been retried nor turned up in a push. */
  isRejected(key?: keyof T): boolean;
  edit(patch: Partial<T>): void;
  receive(next: T): void;
  reject(): void;
  clearRejected(): void;
  /** Merges the unconfirmed edits into one fresh edit to send again, or null without any. */
  renew(): Partial<T> | null;
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return Object.entries(a).every(([key, value]) => (b as Record<string, unknown>)[key] === value);
}

function contains<T extends object>(state: T, patch: Partial<T>): boolean {
  return (Object.keys(patch) as (keyof T)[]).every(key => same(patch[key], state[key]));
}

interface Edit<T> { readonly patch: Partial<T>; readonly at: number }

const merge = <T extends object>(edits: readonly Edit<T>[]): Partial<T> => Object.assign({}, ...edits.map(edit => edit.patch)) as Partial<T>;

export function createPendingState<T extends object>(onChange: () => void): PendingState<T> {
  let stored: T | null = null;
  let edits: Edit<T>[] = [];
  let rejected: Partial<T> | null = null;

  return {
    get: () => stored && { ...stored, ...merge(edits) },
    isPending: key => edits.some(edit => key in edit.patch),
    hasPending: () => edits.length > 0,
    isRejected: key => rejected !== null && (key === undefined || key in rejected),
    edit(patch) {
      rejected = null;
      edits.push({ patch, at: Date.now() });
      onChange();
    },
    receive(next) {
      stored = next;
      // A push can predate an edit still in flight, so an edit only ends once its own values come back.
      let settled = -1;
      edits.forEach((edit, index) => { if (contains(next, edit.patch)) settled = index; });
      const open = edits.slice(settled + 1);
      const expired = merge(open.filter(edit => Date.now() - edit.at >= STALE_MS));
      edits = open.filter(edit => Date.now() - edit.at < STALE_MS);
      for (const key of Object.keys(merge(edits)) as (keyof T)[]) delete expired[key];
      if (Object.keys(expired).length > 0) rejected = expired;
      else if (rejected && contains(next, rejected)) rejected = null;
      onChange();
    },
    reject() {
      rejected = merge(edits);
      edits = [];
      onChange();
    },
    clearRejected() { rejected = null; },
    renew() {
      if (edits.length === 0) return null;
      const patch = merge(edits);
      edits = [{ patch, at: Date.now() }];
      return patch;
    },
  };
}
