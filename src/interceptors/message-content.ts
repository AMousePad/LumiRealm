import {
  runAtActionsForPhase,
  coerceAtActions,
  isRowlessAtAction,
} from '../interpreter/at-actions-runtime.js';
import { rememberOurWrite } from '../state/chat/recent-writes.js';
import { makeSpindleHost } from '../interpreter/spindle-host.js';
import { withMaybeUser, type CreateLumiInterceptorsDeps } from './deps.js';

declare const spindle: import('lumiverse-spindle-types').SpindleAPI;

export function registerMessageContentProcessor(deps: CreateLumiInterceptorsDeps): void {
  const { log, errMsg } = deps;
  let mcpInFlight = 0;
  let mcpEnterSeq = 0;

  spindle.registerMessageContentProcessor((ctx) => withMaybeUser(ctx.userId, async () => {
    // Gate only on "is this a Risu-imported chat?". Risu's semantic runs the pipeline always, with `resolved === ctx.content` as the short-circuit.
    const tStart = Date.now();
    const seq = ++mcpEnterSeq;
    const enteredAt = ++mcpInFlight;
    log.trace(
      `messageContentProcessor.enter #${seq} chat=${ctx.chatId} origin=${ctx.origin} msg=${ctx.messageId ?? '<new>'} raw_len=${ctx.content.length} inflight=${enteredAt}`,
    );
    try {
      deps.captureUserId(ctx.userId, 'messageContentProcessor');
      const tA = Date.now();
      const active = await deps.ensureActiveCardForChat(ctx.chatId, null, ctx.userId);
      const tB = Date.now();
      if (!active) {
        log.trace(
          `messageContentProcessor.exit #${seq} path=skip-not-lumirealm chat=${ctx.chatId} ensure=${tB - tA}ms total=${Date.now() - tStart}ms`,
        );
        return;
      }

      if (ctx.origin === 'render') return;

      // Write-time origins hold raw post-unbake (body macros resolve at the render origin), and we run editoutput @@-actions and the doc-boundary normalize so DOMPurify keeps leading style blocks.
      const isUserMessage = ctx.isUser;
      const isGreeting = ctx.extra?.['greeting'] === true;
      const atActions = coerceAtActions(
        active.card.risuPayload.at_actions,
      ).filter(isRowlessAtAction);
      let working = ctx.content;
      if (atActions.length > 0 && !isUserMessage) {
        try {
          const atApi = makeSpindleHost({
            chatId: ctx.chatId,
            characterId: active.card.character_id,
            userId: ctx.userId,
          });
          const messages = await atApi.chat.getMessages();
          const row = messages.findIndex((message) => message.id === ctx.messageId);
          working = await runAtActionsForPhase(atActions, 'editoutput', working, {
            api: atApi,
            // Actions read and write message chatIndex + 1, and a row being created lands after the last one.
            chatIndex: isGreeting ? -1 : (row < 0 ? messages.length : row) - 1,
            role: 'assistant',
          });
        } catch (err) {
          log.warn(
            `messageContentProcessor: at-actions editoutput threw: ${errMsg(err)}. ` +
              `Continuing with pre-action content.`,
          );
        }
      }

      // Persisted content is stored verbatim, Risu-parity. Doc-shape
      // normalization here destroyed card pseudo-markup like <title> for good.
      const finalContent = working;

      if (finalContent === ctx.content) {
        log.trace(
          `messageContentProcessor.exit #${seq} path=noop chat=${ctx.chatId} origin=${ctx.origin} msg=${ctx.messageId ?? '<new>'} ensure=${tB - tA}ms total=${Date.now() - tStart}ms`,
        );
        return;
      }
      if (ctx.messageId) rememberOurWrite(ctx.chatId, ctx.messageId, finalContent);
      log.trace(
        `messageContentProcessor.exit #${seq} path=transformed chat=${ctx.chatId} origin=${ctx.origin} msg=${ctx.messageId ?? '<new>'} raw_len=${ctx.content.length} final_len=${finalContent.length} ensure=${tB - tA}ms total=${Date.now() - tStart}ms`,
      );
      return { content: finalContent };
    } finally {
      mcpInFlight--;
    }
  }), 100);
  log.info('messageContentProcessor: registered');
}
