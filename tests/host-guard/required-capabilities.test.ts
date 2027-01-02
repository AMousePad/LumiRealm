import { afterEach, expect, test } from 'bun:test';

const globals = globalThis as { spindle?: unknown };
const previous = globals.spindle;
afterEach(() => { globals.spindle = previous; });

let run = 0;
async function check(capabilities: Record<string, number> | undefined, branch: string | null) {
  const sent: unknown[] = [];
  const errors: string[] = [];
  let receive: (raw: unknown, userId: string, session?: string) => void = () => {};
  globals.spindle = {
    host: capabilities && { capabilities },
    version: { getBranch: async () => branch },
    log: { error: (message: string) => errors.push(message) },
    onFrontendMessage: (fn: typeof receive) => { receive = fn; },
    sendToFrontend: (message: unknown) => sent.push(message),
  };
  await import(`../../src/host-backend.ts?run=${++run}`);
  receive({ type: 'lv_host_check' }, 'user');
  return { sent, errors };
}

test('Lumiverse main gets the switch to staging, although it advertises the first level of preset support', async () => {
  const { sent, errors } = await check({ 'account-scoped-rpc-pool-v1': 1, 'owned-preset-evaluation-v1': 1 }, 'main');
  expect(sent).toEqual([{ type: 'lv_host_support', supported: false, branch: 'main' }]);
  expect(errors[0]).toContain('switch to the staging branch');
});

test('an old staging build and a host without capabilities are told to update', async () => {
  const old = await check({ 'account-scoped-rpc-pool-v1': 1 }, 'staging');
  expect(old.sent).toEqual([{ type: 'lv_host_support', supported: false, branch: 'staging' }]);
  expect(old.errors[0]).toContain('update your Lumiverse staging build');
  const none = await check(undefined, null);
  expect(none.sent).toEqual([{ type: 'lv_host_support', supported: false, branch: null }]);
});
