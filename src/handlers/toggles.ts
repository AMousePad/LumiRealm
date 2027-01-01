import type { ActiveCard } from '../interpreter/dispatch.js';
import type { Handler } from './types.js';

export interface TogglesHandlerDeps {
  readonly writeToggleValue: (
    chatId: string,
    key: string,
    value: string | null,
    userId: string,
  ) => Promise<{ ok: boolean; reason?: string }>;
  readonly setLocalTogglesEnabled: (chatId: string, enabled: boolean, userId: string) => Promise<{ ok: boolean; reason?: string }>;
  readonly removeLocalToggle: (chatId: string, key: string, userId: string) => Promise<{ ok: boolean; reason?: string }>;
  readonly getChat: (chatId: string, userId: string) => Promise<unknown>;
  readonly ensureActiveCardForChat: (
    chatId: string,
    characterId: string | null,
    userId: string,
  ) => Promise<ActiveCard | null>;
  readonly refreshToggleDefinitions: (
    active: ActiveCard,
    chatId: string,
    userId: string,
    opts?: { force?: boolean },
  ) => Promise<void>;
  readonly log: { readonly warn: (m: string) => void };
}

export function createTogglesHandlers(deps: TogglesHandlerDeps): {
  readonly request_toggle_definitions: Handler<'request_toggle_definitions'>;
  readonly set_toggle: Handler<'set_toggle'>;
  readonly set_local_toggles: Handler<'set_local_toggles'>;
  readonly remove_local_toggle: Handler<'remove_local_toggle'>;
} {
  const report = (result: { ok: boolean; reason?: string }, name: string, ctx: Parameters<Handler<'set_toggle'>>[1]): void => {
    if (result.ok) return;
    deps.log.warn(`${name} failed: ${result.reason ?? 'unknown'}`);
    ctx.send({ type: 'error', message: `${name}: ${result.reason ?? 'unknown'}` }, ctx.userId);
  };
  return {
    set_local_toggles: async (msg, ctx) => report(await deps.setLocalTogglesEnabled(msg.chatId, msg.enabled, ctx.userId), msg.type, ctx),
    remove_local_toggle: async (msg, ctx) => report(await deps.removeLocalToggle(msg.chatId, msg.key, ctx.userId), msg.type, ctx),
    request_toggle_definitions: async (msg, ctx) => {
      const active = await deps.ensureActiveCardForChat(msg.chatId, null, ctx.userId);
      if (active) {
        await deps.refreshToggleDefinitions(active, msg.chatId, ctx.userId, { force: true });
      } else {
        // The card loader reports a failed read as no card, which must not look like an empty chat.
        await deps.getChat(msg.chatId, ctx.userId);
        ctx.send({
          type: 'set_toggle_definitions',
          chatId: msg.chatId,
          seq: 1,
          toggles: [],
          attribution: {},
          ts: Date.now(),
        }, ctx.userId);
      }
    },
    set_toggle: async (msg, ctx) => report(await deps.writeToggleValue(msg.chatId, msg.key, msg.value, ctx.userId), msg.type, ctx),
  };
}
