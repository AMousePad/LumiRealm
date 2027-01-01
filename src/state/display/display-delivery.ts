import type { ActiveCard } from '../../interpreter/dispatch.js';
import type { DisplayUpdate, RuntimeConfig } from '../../frontend-lua/state-contract.js';
import type { BackendToFrontend } from '../../types/messages.js';
import { sameStateValue } from '../../frontend-lua/ordered-state.js';
import { assembleRuntimeConfig, displayInputs, type RuntimeConfigDeps } from './display-snapshot-assembly.js';
import { baseToggleValues } from '../variables/preset-toggle-values.js';
import { pinnedToggleValues } from '../variables/local-toggles.js';
import { readTogglePreferences } from '../variables/toggle-preferences.js';

type UpdateMessage = Extract<BackendToFrontend, { type: 'display_update' | 'display_snapshot_available' }>;

export function createDisplayDelivery(deps: RuntimeConfigDeps & {
  activeCards: ReadonlyMap<string, ActiveCard>;
  reactivate(chatId: string, userId: string): Promise<unknown>;
  send(message: UpdateMessage, userId: string): void;
  debugEnabled(): boolean;
  debug(message: string): void;
}) {
  // Edits and module invalidation replace the active card. Never retain its assets in a signature.
  const versions = new WeakMap<ActiveCard, number>();
  let nextCard = 0, sequence = 0;
  // User preferences cross chat boundaries, so a different chat breaks a run of identical broadcasts.
  const last = new Map<string, Omit<DisplayUpdate, 'configVersion'>>();

  function inputs(active: ActiveCard, togglePreferences: RuntimeConfig['togglePreferences']) {
    const { chatId, ownerUserId } = active;
    let cardVersion = versions.get(active);
    if (cardVersion === undefined) versions.set(active, cardVersion = ++nextCard);
    return { ...displayInputs(deps, active, chatId, ownerUserId), cardVersion, togglePreferences,
      presetToggles: baseToggleValues(chatId, ownerUserId), pinnedToggles: pinnedToggleValues(chatId, ownerUserId) };
  }

  function measure(kind: string, snapshot: DisplayUpdate | RuntimeConfig) {
    if (!deps.debugEnabled()) return;
    const bytes = new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
    deps.debug(`display ${kind} version=${snapshot.configVersion} configBytes=${bytes}`);
  }

  return {
    forget(userId: string) { last.delete(userId); },
    async full(chatId: string, characterId: string, userId: string): Promise<RuntimeConfig> {
      const preferences = await readTogglePreferences(userId);
      const active = deps.activeCards.get(chatId);
      if (!active || active.chatId !== chatId || active.ownerUserId !== userId || active.card.character_id !== characterId) {
        throw new Error('The active display card changed during initialization');
      }
      const current = inputs(active, preferences);
      // A targeted read cannot acknowledge delivery to the user's other tabs.
      if (!sameStateValue(last.get(userId), current)) last.delete(userId);
      const snapshot = { ...assembleRuntimeConfig(deps, active, chatId, userId), ...current, configVersion: ++sequence };
      measure('full', snapshot);
      return snapshot;
    },
    async push(active: ActiveCard, chatId: string, userId: string, opts?: { force?: boolean; guiReload?: boolean }) {
      if (active.chatId !== chatId || active.ownerUserId !== userId) return;
      let preferences = await readTogglePreferences(userId);
      if ((opts?.force || opts?.guiReload) && !deps.activeCards.has(chatId)) {
        await deps.reactivate(chatId, userId);
        preferences = await readTogglePreferences(userId);
      }
      // A concurrent cold load can replace the card without scheduling its own refresh.
      const mapped = deps.activeCards.get(chatId);
      if (!mapped || mapped.chatId !== chatId
        || mapped.ownerUserId !== userId || mapped.card.character_id !== active.card.character_id) return;
      const current = inputs(mapped, preferences);
      if (!opts?.force && !opts?.guiReload && sameStateValue(last.get(userId), current)) {
        // Another tab can miss the initial broadcast while connecting.
        deps.send({ type: 'display_snapshot_available', chatId, characterId: current.characterId }, userId);
        if (deps.debugEnabled()) deps.debug('display unchanged configBytes=0');
        return;
      }
      const snapshot = { ...current, configVersion: ++sequence };
      measure('update', snapshot);
      deps.send({ type: 'display_update', snapshot, ...(opts?.guiReload ? { reason: 'gui-reload' } : {}) }, userId);
      last.set(userId, current);
    },
  };
}
