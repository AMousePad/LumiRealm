import type { FrontendToBackend } from '../types/messages.js';
import type { HandlerCallCtx } from './types.js';

/** Runs the handler for one message. Every error it sends or throws names that message and goes to the tab that sent it. */
export async function runHandler(
  msg: Pick<FrontendToBackend, 'type'> & { readonly chatId?: unknown },
  base: HandlerCallCtx,
  run: (ctx: HandlerCallCtx) => Promise<void>,
): Promise<void> {
  const ctx: HandlerCallCtx = {
    ...base,
    send: (out, userId, frontendSessionId) => {
      if (out.type !== 'error') { base.send(out, userId, frontendSessionId); return; }
      base.send({ ...out, request: msg.type, ...(typeof msg.chatId === 'string' ? { chatId: msg.chatId } : {}) }, userId, base.frontendSessionId);
    },
  };
  try {
    await run(ctx);
  } catch (err) {
    const message = ctx.errMsg(err);
    ctx.log.error(`Frontend message handler error (type=${msg.type}): ${message}`);
    ctx.send({ type: 'error', message }, ctx.userId);
  }
}
