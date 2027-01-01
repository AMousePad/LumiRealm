import { expect, test } from 'bun:test';
import type { SpindleComposerAPI } from 'lumiverse-spindle-types';
import { requestReply } from '../../src/frontend-lua/reply-request.js';

const fast = { retryMs: 1, timeoutMs: 40 };
function composer(draft = '', busyFor = 0, mounted: string | null = 'chat') {
  const sends: string[] = [];
  let text = draft;
  let attempts = 0;
  const api = {
    getState: () => ({ mounted: mounted !== null, chatId: mounted, text }),
    setText: (next: string) => { text = next; },
    send: async () => {
      if (attempts++ < busyFor) throw new Error('COMPOSER_BUSY: A message is already being sent or generated in this chat');
      sends.push(text);
    },
  } as unknown as SpindleComposerAPI;
  return { api, sends, text: () => text, attempts: () => attempts };
}

test('asks for a reply without sending or losing the draft', async () => {
  const host = composer('half a thought');
  await requestReply(host.api, 'chat', new AbortController().signal, fast);
  expect(host.sends).toEqual(['']);
  expect(host.text()).toBe('half a thought');
});

test('waits for the finished generation to be released', async () => {
  const host = composer('draft', 3);
  await requestReply(host.api, 'chat', new AbortController().signal, fast);
  expect(host.sends).toEqual(['']);
  expect(host.text()).toBe('draft');
});

test('reports a chat that stays busy', async () => {
  const host = composer('draft', Infinity);
  await expect(requestReply(host.api, 'chat', new AbortController().signal, fast)).rejects.toThrow('still busy');
  expect(host.sends).toEqual([]);
  expect(host.text()).toBe('draft');
});

test.each([null, 'another'])('never starts a reply in another view (%p)', async mounted => {
  const host = composer('draft', 0, mounted);
  await expect(requestReply(host.api, 'chat', new AbortController().signal, fast)).rejects.toThrow('no longer open');
  expect(host.attempts()).toBe(0);
});

test('passes other host errors on and keeps the draft', async () => {
  const host = composer('draft');
  host.api.send = () => { throw new Error('PERMISSION_DENIED: generation'); };
  await expect(requestReply(host.api, 'chat', new AbortController().signal, fast)).rejects.toThrow('PERMISSION_DENIED');
  expect(host.text()).toBe('draft');
});

test('stops waiting when the runtime closes', async () => {
  const host = composer('', Infinity);
  const controller = new AbortController();
  const pending = requestReply(host.api, 'chat', controller.signal, { retryMs: 1, timeoutMs: 5000 });
  controller.abort();
  await pending;
  expect(host.sends).toEqual([]);
});
