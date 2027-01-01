import type { ActiveCard } from '../interpreter/dispatch.js';
import type { Handler, HandlerCallCtx } from './types.js';

export interface VariablesHandlerDeps {
  readonly writeLocalVariable: (
    chatId: string,
    key: string,
    value: string | null,
    userId: string,
  ) => Promise<{ ok: boolean; reason?: string }>;
  readonly getChat: (chatId: string, userId: string) => Promise<unknown>;
  readonly ensureActiveCardForChat: (
    chatId: string,
    characterId: string | null,
    userId: string,
  ) => Promise<ActiveCard | null>;
  readonly refreshVariables: (
    active: ActiveCard,
    chatId: string,
    userId: string,
    opts?: { force?: boolean; required?: boolean },
  ) => Promise<void>;
}

export function createVariablesHandlers(deps: VariablesHandlerDeps): {
  readonly set_variable: Handler<'set_variable'>;
  readonly delete_variable: Handler<'delete_variable'>;
  readonly request_variables_snapshot: Handler<'request_variables_snapshot'>;
} {
  async function write(msg: { readonly chatId: string; readonly key: string }, value: string | null, verb: 'Set' | 'Delete', ctx: HandlerCallCtx): Promise<void> {
    const result = await deps.writeLocalVariable(msg.chatId, msg.key, value, ctx.userId)
      .catch((err: unknown) => ({ ok: false, reason: ctx.errMsg(err) }));
    if (!result.ok) ctx.send({ type: 'error', message: `${verb} ${msg.key}: ${result.reason ?? 'failed'}` }, ctx.userId);
  }

  return {
    set_variable: async (msg, ctx) => {
      if (msg.scope !== 'local') {
        ctx.send({ type: 'error', message: `Only local scope is editable from the Variables tab (got: ${msg.scope})` }, ctx.userId);
        return;
      }
      await write(msg, msg.value, 'Set', ctx);
    },
    delete_variable: async (msg, ctx) => {
      if (msg.scope !== 'local') {
        ctx.send({ type: 'error', message: `Only local scope is editable from the Variables tab (got: ${msg.scope})` }, ctx.userId);
        return;
      }
      await write(msg, null, 'Delete', ctx);
    },
    request_variables_snapshot: async (msg, ctx) => {
      const active = await deps.ensureActiveCardForChat(msg.chatId, null, ctx.userId);
      if (active) {
        await deps.refreshVariables(active, msg.chatId, ctx.userId, { force: true, required: true });
      } else {
        // The card loader reports a failed read as no card, which must not look like an empty chat.
        await deps.getChat(msg.chatId, ctx.userId);
        ctx.send({
          type: 'set_variables',
          chatId: msg.chatId,
          seq: 1,
          scopes: { local: {}, global: {}, chat: {} },
          defaults: {},
          ts: Date.now(),
        }, ctx.userId);
      }
    },
  };
}
