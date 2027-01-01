import { expect, test } from 'bun:test';
import { createConsentHandlers } from '../../src/handlers/consent.js';

test('an answer that comes after the script stopped waiting is logged, not reported', async () => {
  const sent: unknown[] = [], warnings: string[] = [];
  const late = () => ({ ok: false, reason: 'unknown_request' });
  const handlers = createConsentHandlers({
    pendingConsents: new Map(), resolveAlertDismissal: late, resolvePickResolution: late, log: { info() {}, warn: text => { warnings.push(text); } },
  });
  const ctx = { userId: 'u', send: (msg: unknown) => { sent.push(msg); } } as never;
  await handlers.alert_dismissed({ type: 'alert_dismissed', requestId: 'a' }, ctx);
  await handlers.pick_resolved({ type: 'pick_resolved', requestId: 'p', value: '1' }, ctx);
  expect(sent).toEqual([]);
  expect(warnings).toHaveLength(2);
});
