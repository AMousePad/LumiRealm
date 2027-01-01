import type { GenerationContextShape } from '../adapters/spindle-extras.js';
import type { ActiveCard } from '../interpreter/dispatch.js';
import { userIdAls } from '../interpreter/runtime/als.js';
import type { CreateLumiInterceptorsDeps } from './deps.js';

type HostApi = import('lumiverse-spindle-types').SpindleAPI;
declare const spindle: Omit<HostApi, 'registerContextHandler'> & {
  registerContextHandler(handler: (context: unknown, signal?: AbortSignal) => Promise<unknown>, priority: number, options: { timeoutMs: number; required: boolean }): void;
};

export function registerContextHandler(deps: CreateLumiInterceptorsDeps): void {
  const { log, activeCardByChat } = deps;

  spindle.registerContextHandler(async (contextRaw, signal) => {
    const ctx = (contextRaw ?? {}) as GenerationContextShape;
    const chatId = typeof ctx.chatId === 'string' ? ctx.chatId : null;
    if (!chatId || ctx.dryRun !== false) return contextRaw;

    const userId = typeof ctx.userId === 'string' && ctx.userId.length > 0
      ? ctx.userId
      : null;
    if (!userId) return contextRaw;
    let active: ActiveCard | null | undefined = activeCardByChat.get(chatId);
    if (active && active.ownerUserId !== userId) {
      log.warn(`contextHandler: owner mismatch chat=${chatId} cached=${active.ownerUserId} ctx=${userId}, skipping`);
      return contextRaw;
    }
    if (!active) {
      active = await deps.ensureActiveCardForChat(chatId, null, userId);
      if (!active) return contextRaw;
    }
    const card: ActiveCard = active;

    return userIdAls.run(userId, async () => {
      let stopSending = false;
      // Request triggers run later against the fully assembled outbound array.
      if (ctx.generationType === 'normal') {
        const r = await deps.runBinding(card, chatId, 'input', userId, ctx.frontendSessionId, signal);
        stopSending = stopSending || r.stopSending;
      }
      const rStart = await deps.runBinding(card, chatId, 'start', userId, ctx.frontendSessionId, signal);
      stopSending = stopSending || rStart.stopSending;

      if (stopSending) {
        log.info(`contextHandler: stopSending chat=${chatId}, cancelling generation`);
        return { ...(contextRaw as Record<string, unknown>), cancelGeneration: true };
      }
      return contextRaw;
    });
  }, 100, { timeoutMs: 30_000, required: true });
  log.info('contextHandler: registered (input + start, pre-assembly, 30s budget)');
}
