import type { SpindleComposerAPI } from 'lumiverse-spindle-types';

const BUSY_RETRY_MS = 250;
const BUSY_TIMEOUT_MS = 10_000;

export interface ReplyRequestTiming { readonly retryMs: number; readonly timeoutMs: number }

/** Sends with an empty composer, which the host treats as a request for a fresh reply, and keeps the user's draft. */
async function sendEmpty(composer: SpindleComposerAPI): Promise<void> {
  const draft = composer.getState().text;
  if (!draft) return composer.send();
  composer.setText('');
  try {
    // The host captures the text before send() returns its promise.
    const sent = composer.send();
    composer.setText(draft);
    await sent;
  } catch (error) {
    if (!composer.getState().text) composer.setText(draft);
    throw error;
  }
}

export async function requestReply(
  composer: SpindleComposerAPI,
  chatId: string,
  signal: AbortSignal,
  { retryMs, timeoutMs }: ReplyRequestTiming = { retryMs: BUSY_RETRY_MS, timeoutMs: BUSY_TIMEOUT_MS },
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (signal.aborted) return;
    const state = composer.getState();
    if (!state.mounted || state.chatId !== chatId) throw new Error('The card asked for another reply, but its chat is no longer open');
    try {
      return await sendEmpty(composer);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('COMPOSER_BUSY')) throw error;
      if (Date.now() >= deadline) throw new Error('The card asked for another reply, but the chat is still busy', { cause: error });
    }
    await new Promise(resolve => setTimeout(resolve, retryMs));
  }
}
