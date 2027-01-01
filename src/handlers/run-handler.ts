import type { FrontendToBackend } from '../types/messages.js';
import type { HandlerCallCtx } from './types.js';

/** Runs the handler for one message. Every error it sends or throws names that message, so the panel that sent it can show it. */
export async function runHandler(
  type: FrontendToBackend['type'],
  base: HandlerCallCtx,
  run: (ctx: HandlerCallCtx) => Promise<void>,
): Promise<void> {
  const ctx: HandlerCallCtx = {
    ...base,
    send: (out, userId, frontendSessionId) => base.send(out.type === 'error' ? { ...out, request: type } : out, userId, frontendSessionId),
  };
  try {
    await run(ctx);
  } catch (err) {
    const message = ctx.errMsg(err);
    ctx.log.error(`Frontend message handler error (type=${type}): ${message}`);
    ctx.send({ type: 'error', message }, ctx.userId);
  }
}
