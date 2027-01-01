import type { Tone } from '../kit/elements.js';
import { NO_REPLY } from './drafts.js';
import { sentence } from './source.js';

const REPLY_TIMEOUT_MS = 30_000;

export interface AssetStatus {
  readonly text: string;
  readonly tone: Tone;
  /** Shown when the push that ends the wait arrives. */
  readonly then?: AssetStatus | null;
}

export interface AssetStatusStore {
  get(key: string): AssetStatus | null;
  set(key: string, status: AssetStatus | null): void;
  /** Shows `status` until the next push for that source, and opens a failure message with `failed`. */
  wait(key: string, status: AssetStatus, failed: string): void;
  settle(key: string): void;
  /** True when a waiting status took the error. */
  fail(message: string): boolean;
  destroy(): void;
}

/** Asset operations outlive the source on screen, so their status is kept per source. */
export function createAssetStatusStore(onChange: () => void): AssetStatusStore {
  const statuses = new Map<string, AssetStatus>();
  const waiting = new Map<string, { failed: string; timer: ReturnType<typeof setTimeout> }>();
  let destroyed = false;

  function set(key: string, status: AssetStatus | null): void {
    clearTimeout(waiting.get(key)?.timer);
    waiting.delete(key);
    if (status) statuses.set(key, status);
    else statuses.delete(key);
    onChange();
  }
  return {
    get: key => statuses.get(key) ?? null,
    set,
    wait(key, status, failed) {
      // Uploads finish and report here even after the panel is gone.
      if (destroyed) return;
      set(key, status);
      waiting.set(key, {
        failed,
        timer: setTimeout(() => set(key, { text: `${NO_REPLY} Refresh to see whether the change was made.`, tone: 'bad' }), REPLY_TIMEOUT_MS),
      });
    },
    settle(key) { if (waiting.has(key)) set(key, statuses.get(key)?.then ?? null); },
    fail(message) {
      const hit = [...waiting];
      for (const [key, { failed }] of hit) set(key, { text: `${failed}: ${sentence(message)}`, tone: 'bad' });
      return hit.length > 0;
    },
    destroy() {
      destroyed = true;
      for (const { timer } of waiting.values()) clearTimeout(timer);
    },
  };
}
