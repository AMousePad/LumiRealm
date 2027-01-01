import { afterEach, expect, test } from 'bun:test';
import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import { luaMessageFields } from '../../src/interpreter/lua-message-data.js';
import { setupFrontendLua } from '../../src/frontend-lua/frontend.js';
import { snapshot, context } from '../helpers/display-lua-fixture.js';
import { createDisplayResolver } from '../../src/display/resolver.js';
import { mapRegex } from '../../src/core/mappers/regex.js';
import { DEFAULT_SETTINGS } from '../../src/state/settings/settings-store.js';
import { clearDisplaySnapshot, getDisplaySnapshot } from '../../src/display/snapshot.js';
import { messageReloadDepKey } from '../../src/display/risu-button-click.js';
import { getCurrentTriggerId } from '../../src/interpreter/current-trigger-id.js';
import type { RuntimeServiceCall } from '../../src/frontend-lua/services.js';
import type { RuntimeStateDto } from '../../src/frontend-lua/state-contract.js';
import type { StateRevision } from '../../src/frontend-lua/ordered-state.js';
import { runEditDisplayChain } from '../../src/display/lua-runner.js';
import { withCurrentDisplayMessage } from '../../src/display/host-shim.js';
import type { TriggerScript } from '../../src/core/schemas/triggerscript.js';
import type { FrontendLuaOperation, FrontendLuaReply } from '../../src/frontend-lua/protocol.js';

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

async function fixture(code: string, configure?: (state: RuntimeStateDto) => void,
  bootstrap?: { preferences: Record<string, string>; operation: FrontendLuaOperation }) {
  const config = { ...snapshot(code), ...(bootstrap ? { togglePreferences: bootstrap.preferences } : {}) };
  config.luaTriggers[0]!.source.effect[0] = { type: 'triggerlua', code };
  const state: RuntimeStateDto = {
    revision: { epoch: 'host', sequence: 1 }, chat: { id: config.chatId, metadata: { chat_variables: {} } },
    character: { id: config.characterId, name: config.charName, description: 'Description', first_mes: 'Greeting', world_book_ids: [] }, persona: null,
    messages: config.messagesHost.map((message, index) => ({ ...message, index_in_chat: index })), lore: [], globalVariables: {},
  };
  configure?.(state);
  const events = new Map<string, (value: unknown, metadata?: { stateRevision: StateRevision }) => void>();
  const calls: RuntimeServiceCall[] = [];
  const snapshotRequests: string[] = [];
  const failures: unknown[] = [];
  const entered = Promise.withResolvers<void>();
  const resolver = createDisplayResolver();
  const refreshes: boolean[] = [];
  const invalidations: string[][] = [];
  const reloads: { readonly messageId?: string }[] = [];
  const activeChat = { chatId: config.chatId, characterId: config.characterId };
  const bootstrapReply = Promise.withResolvers<void>();
  let runtime!: ReturnType<typeof setupFrontendLua>;
  const ctx = {
    frontendSessionId: '0123456789abcdef0123456789abcdef',
    getActiveChat: () => activeChat,
    events: { on(name: string, handler: (value: unknown, metadata?: { stateRevision: StateRevision }) => void) { events.set(name, handler); return () => events.delete(name); } },
    sendToBackend(raw: unknown) {
      const msg = raw as { type: string; chatId: string };
      if (msg.type === 'request_variables_snapshot') { snapshotRequests.push(msg.chatId); return; }
      const call = structuredClone(raw) as RuntimeServiceCall | FrontendLuaReply;
      if (call.type === 'lua_reply') {
        if (call.ok) bootstrapReply.resolve(); else bootstrapReply.reject(new Error(call.error));
        return;
      }
      if (call.type !== 'lua_service') throw new Error('Unexpected Lua execution IPC for a local button');
      calls.push(call);
      queueMicrotask(() => {
        let value: unknown;
        if (call.request.kind === 'bootstrap') value = { snapshot: config, state, settings: DEFAULT_SETTINGS, compiled: [] };
        else if (call.request.kind === 'state.write' && call.request.command.kind === 'chat.variables') {
          state.chat.metadata.chat_variables = { ...state.chat.metadata.chat_variables as object, ...call.request.command.values };
          state.revision = { epoch: 'host', sequence: state.revision.sequence + 1 };
          value = { revision: state.revision, value: undefined, patch: { chat: state.chat } };
        } else throw new Error(`Unexpected state read or service: ${call.request.kind}`);
        runtime.receive(structuredClone({ type: 'lua_service_reply', requestId: call.requestId, ok: true, value }));
      });
    },
    ui: {}, display: { setExpression() {} },
  } as unknown as SpindleFrontendContext;
  runtime = setupFrontendLua(ctx, (_chatId, _keys, resetScripts, reload) => {
    refreshes.push(!!resetScripts);
    invalidations.push(_keys);
    if (reload) reloads.push(reload);
    if (resetScripts) resolver.resetScriptCache();
    if (getDisplaySnapshot(config.chatId)?.vars.local.entered === '1') entered.resolve();
  }, error => failures.push(error));
  cleanups.push(() => { runtime.dispose(); clearDisplaySnapshot(config.chatId); });
  if (bootstrap) {
    runtime.receive({ type: 'lua_call', requestId: 'bootstrap-test', sessionId: ctx.frontendSessionId,
      chatId: config.chatId, characterId: config.characterId, operation: bootstrap.operation });
    await bootstrapReply.promise;
  } else await runtime.snapshot(config);
  return { runtime, config, state, calls, snapshotRequests, events, failures, resolver, refreshes, invalidations, reloads, activeChat, ctx, entered: entered.promise };
}

test('a chat switched just before disconnect requests its missing first snapshot after authentication', async () => {
  const { events, activeChat, snapshotRequests, runtime, config, resolver, state } = await fixture('');
  activeChat.chatId = 'next';
  events.get('__ws_close')!({});
  events.get('__ws_open')!({});
  events.get('CONNECTED')!({});
  expect(snapshotRequests).toEqual([]);
  events.get('CONNECTED')!({ userId: 'owner' });
  events.get('CONNECTED')!({ userId: 'owner' });
  expect(snapshotRequests).toEqual(['next']);
  state.chat.id = activeChat.chatId;
  config.chatId = activeChat.chatId;
  await runtime.snapshot({ ...config, chatId: 'next' });
  expect(resolver.ready('next')).toBe(true);
});

test('a queued manual trigger uses the card edited during its state read', async () => {
  const code = (v: string) => `function check(id) setChatVar(id, 'seen', '${v}') end`;
  const { ctx, runtime, config, events, state } = await fixture(code('old'));
  const send = ctx.sendToBackend;
  const held = Promise.withResolvers<RuntimeServiceCall>();
  ctx.sendToBackend = raw => {
    const call = raw as RuntimeServiceCall;
    if (call.request.kind === 'state.read') held.resolve(call);
    else send(raw);
  };
  events.get('SPINDLE_BATCH_CHANGED')!({}, { stateRevision: { epoch: 'host', sequence: 2 } });
  const { requestId } = await held.promise;
  const manual = runtime.manual(config.chatId, { kind: 'manual', name: 'check' });
  await Bun.sleep(0);
  const next = snapshot(code('new'));
  next.luaTriggers[0]!.source.effect[0] = { type: 'triggerlua', code: code('new') };
  const edit = runtime.snapshot({ ...next, configVersion: 2 });
  runtime.receive({ type: 'lua_service_reply', requestId, ok: true, value: state });
  await Promise.all([edit, manual]);
  expect(getDisplaySnapshot(config.chatId)?.vars.local.seen).toBe('new');
});

test('the first render during a card edit runs and persists only the replacement script', async () => {
  const code = (name: string) => `listenEdit('editDisplay', function(id, text)
    setChatVar(id, 'rendered', '${name}')
    return text .. '|${name}'
  end)`;
  const { ctx, runtime, config, resolver, calls } = await fixture(code('old'));
  const send = ctx.sendToBackend;
  const pending = Promise.withResolvers<RuntimeServiceCall>();
  ctx.sendToBackend = raw => {
    const call = raw as RuntimeServiceCall;
    if (call.request.kind === 'config.read') pending.resolve(call);
    else send(raw);
  };
  const update = { chatId: config.chatId, characterId: config.characterId, cardVersion: 2, configVersion: 2,
    screenWidth: 100, screenHeight: 200, legacyMediaFindings: false, togglePreferences: null, presetToggles: {} };
  const edit = runtime.snapshot(update);
  const { requestId } = await pending.promise;
  const rendering = resolver.resolveBody({ content: 'Hello', context });
  await Bun.sleep(0);
  const replacement = { ...snapshot(code('new')), ...update, configVersion: 3 };
  replacement.luaTriggers[0]!.source.effect[0] = { type: 'triggerlua', code: code('new') };
  runtime.receive({ type: 'lua_service_reply', requestId, ok: true, value: replacement });
  await edit;
  expect((await rendering)?.content.trim()).toBe('Hello|new');
  expect(calls.filter(c => c.request.kind === 'state.write').map(c => c.request)).toMatchObject([
    { command: { values: { rendered: 'new' } } },
  ]);
});

test.each(['resync', 'failure', 'timeout'])('pending edits release display reads on %s', async reason => {
  const { runtime, events, config, resolver, ctx, calls } = await fixture('');
  const send = ctx.sendToBackend;
  const pending = Promise.withResolvers<RuntimeServiceCall>();
  const attempts: string[] = [];
  ctx.sendToBackend = raw => {
    const call = raw as RuntimeServiceCall;
    if (call.request.kind !== 'config.read') return send(raw);
    attempts.push(call.requestId);
    pending.resolve(call);
    if (reason === 'failure') queueMicrotask(() => runtime.receive({
      type: 'lua_service_reply', requestId: call.requestId, ok: false, error: 'offline',
    }));
  };
  const update = { chatId: config.chatId, characterId: config.characterId, cardVersion: 2, configVersion: 2,
    screenWidth: 100, screenHeight: 200, legacyMediaFindings: false, togglePreferences: null, presetToggles: {} };
  const edit = runtime.snapshot(update).then(() => false, () => true);
  const { requestId } = await pending.promise;
  Object.assign(config, { ...update, cardVersion: 3, configVersion: 4, scriptstateDefaults: { v: 'current' } });
  if (reason === 'resync') events.get('MESSAGE_EDITED')!({ chatId: config.chatId });
  if (reason === 'failure') {
    const newer = runtime.snapshot({ ...update, cardVersion: 3, configVersion: 3 });
    await newer;
  }
  expect(await edit).toBe(reason !== 'resync');
  await Bun.sleep(5);
  runtime.receive({ type: 'lua_service_reply', requestId, ok: true, value: { ...config, scriptstateDefaults: { v: 'stale' } } });
  expect(attempts).toHaveLength(reason === 'failure' ? 2 : 1);
  expect(calls.filter(call => call.request.kind === 'bootstrap')).toHaveLength(2);
  expect((await resolver.resolveBody({ content: 'value={{getvar::v}}', context }))?.content).toContain('value=current');
}, 5500);

test('a reconnect render waits for the edit announced during bootstrap', async () => {
  const { runtime, events, config, resolver, ctx } = await fixture('');
  events.get('__ws_close')!({});
  events.get('__ws_open')!({});
  const pending = Promise.withResolvers<RuntimeServiceCall>();
  const send = ctx.sendToBackend;
  ctx.sendToBackend = raw => {
    const call = raw as RuntimeServiceCall;
    if (call.request.kind === 'config.read') pending.resolve(call);
    else send(raw);
  };
  events.get('CONNECTED')!({ userId: 'owner' });
  const update = { chatId: config.chatId, characterId: config.characterId, cardVersion: 2, configVersion: 2,
    screenWidth: 100, screenHeight: 200, legacyMediaFindings: false, togglePreferences: null, presetToggles: {} };
  const edit = runtime.snapshot(update);
  const shown = resolver.resolveBody({ content: 'value={{getvar::v}}', context });
  const { requestId } = await pending.promise;
  await Bun.sleep(5);
  runtime.receive({ type: 'lua_service_reply', requestId, ok: true,
    value: { ...config, ...update, configVersion: 3, scriptstateDefaults: { v: 'new' } } });
  await edit;
  expect((await shown)?.content).toContain('value=new');
});

test('a failed state read resynchronizes before another display operation', async () => {
  const { runtime, events, config, resolver, ctx, calls, failures } = await fixture('');
  const send = ctx.sendToBackend;
  ctx.sendToBackend = raw => {
    const call = raw as RuntimeServiceCall;
    if (call.request.kind === 'state.read') {
      queueMicrotask(() => runtime.receive({ type: 'lua_service_reply', requestId: call.requestId, ok: false, error: 'offline' }));
    } else send(raw);
  };
  events.get('SPINDLE_BATCH_CHANGED')!({}, { stateRevision: { epoch: 'host', sequence: 2 } });
  await expect(Promise.all([
    resolver.resolveBody({ content: 'before', context }),
    resolver.resolveTemplates({ templates: { name: '{{char}}' }, context }),
    resolver.applyScripts({ content: 'before', scripts: [], context }),
  ])).resolves.toEqual([null, null, null]);
  await Bun.sleep(5);
  expect((await resolver.resolveBody({ content: 'recovered', context }))?.content).toContain('recovered');
  expect(failures).toHaveLength(1);
  expect(calls.filter(call => call.request.kind === 'bootstrap')).toHaveLength(2);
  expect(resolver.ready(config.chatId)).toBe(true);
});

test('an epoch change queued during initialization retries the visible chat without another broadcast', async () => {
  const { events, calls, config, state, resolver, failures } = await fixture('');
  events.get('__ws_close')!({});
  events.get('__ws_open')!({});
  events.get('CONNECTED')!({ userId: 'owner' });
  events.get('MESSAGE_SENT')!({ chatId: config.chatId, message: state.messages[1] },
    { stateRevision: { epoch: 'changed', sequence: 1 } });
  await Bun.sleep(0);
  expect(failures).toHaveLength(1);
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'bootstrap', 'bootstrap']);
  expect(resolver.ready(config.chatId)).toBe(true);
});

test.each(['hydrating', 'retries exhausted'])('an unchanged snapshot restores a missing runtime after %s', async reason => {
  const { events, calls, config, activeChat, runtime, ctx, resolver } = await fixture('');
  const stale = () => events.get('MESSAGE_SENT')!({ chatId: config.chatId, message: { id: 'late' } },
    { stateRevision: { epoch: 'other', sequence: 1 } });
  const send = ctx.sendToBackend;
  if (reason === 'hydrating') Object.assign(activeChat, { characterId: null });
  else ctx.sendToBackend = raw => { send(raw); queueMicrotask(stale); };
  stale();
  await Bun.sleep(0);
  ctx.sendToBackend = send;
  activeChat.characterId = config.characterId;
  expect(resolver.ready(config.chatId)).toBe(false);
  const count = calls.length;
  const notice = { type: 'display_snapshot_available', chatId: config.chatId, characterId: config.characterId };
  runtime.receive({ ...notice, chatId: 'hidden' });
  runtime.receive(notice);
  runtime.receive(notice);
  await Bun.sleep(0);
  runtime.receive(notice);
  expect(resolver.ready(config.chatId)).toBe(true);
  expect(calls.slice(count).map(call => call.request.kind)).toEqual(['bootstrap']);
});

test.each(['update', 'notice', 'still stale'])('display delivery during the last bootstrap retry recovers once for %s', async mode => {
  const { runtime, ctx, config, state, events } = await fixture('');
  const pending: RuntimeServiceCall[] = [];
  ctx.sendToBackend = raw => { pending.push(raw as RuntimeServiceCall); };
  const { chatId, characterId } = config;
  const edit = () => events.get('MESSAGE_EDITED')!({ chatId });
  const reply = async (i: number) => {
    runtime.receive({ type: 'lua_service_reply', requestId: pending[i]!.requestId, ok: true,
      value: { snapshot: config, state, settings: DEFAULT_SETTINGS, compiled: [] } });
    await Bun.sleep(0);
  };
  edit();
  edit();
  await reply(0);
  edit();
  const note = { type: 'display_snapshot_available', chatId, characterId };
  const update = mode === 'update' ? runtime.snapshot({ chatId, characterId, cardVersion: 2, configVersion: 3,
    screenWidth: 123, screenHeight: 200, legacyMediaFindings: false, togglePreferences: null, presetToggles: {} })
    .then(() => true, () => false) : undefined;
  if (!update) { runtime.receive(note); runtime.receive(note); }
  await reply(1);
  expect(pending.map(call => call.request.kind)).toEqual(['bootstrap', 'bootstrap', 'bootstrap']);
  if (mode === 'still stale') edit();
  Object.assign(config, { cardVersion: 2, configVersion: 2 });
  await reply(2);
  expect(pending).toHaveLength(3);
  expect(runtime.owns(chatId)).toBe(mode !== 'still stale');
  expect(!!getDisplaySnapshot(chatId)).toBe(mode !== 'still stale');
  if (update) {
    expect(await update).toBe(true);
    expect(getDisplaySnapshot(chatId)?.configVersion).toBe(3);
  }
});

test('a revisionless edit during recovery invalidates the in-flight bootstrap', async () => {
  const { state, config, events, calls, runtime } = await fixture('');
  const edit = (text: string) => {
    state.messages[1]!.content = text;
    events.get('MESSAGE_EDITED')!({ chatId: config.chatId, message: state.messages[1] });
  };
  edit('First');
  queueMicrotask(() => edit('Second'));
  await Bun.sleep(0);
  runtime.receive({ type: 'display_snapshot_available', chatId: config.chatId, characterId: config.characterId });
  await Bun.sleep(0);
  expect(getDisplaySnapshot(config.chatId)?.chat.lastMessage).toBe('Second');
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'bootstrap', 'bootstrap']);
});

test.each(['missing', 'different epoch'])('a %s state revision restores the visible display from a fresh bootstrap', async failure => {
  const { config, calls, events, failures, resolver, state } = await fixture('');
  state.messages[1]!.content = 'Resynced';
  const metadata = failure === 'missing' ? undefined : { stateRevision: { epoch: 'changed', sequence: 1 } };
  events.get('MESSAGE_SENT')!({ chatId: config.chatId, message: state.messages[1] }, metadata);
  await Bun.sleep(0);
  expect(failures).toHaveLength(1);
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'bootstrap']);
  expect(resolver.ready(config.chatId)).toBe(true);
  expect(getDisplaySnapshot(config.chatId)?.chat.lastMessage).toBe('Resynced');
});

test.each([
  { edited: false, failedAttempts: 0 },
  { edited: true, failedAttempts: 0 },
  { edited: false, failedAttempts: 2 },
])('reconnect restores display regex with fresh state: %j', async ({ edited, failedAttempts }) => {
  const { config, state, calls, events, failures, resolver, invalidations } = await fixture('');
  const scripts = mapRegex([{ in: 'PANEL', out: '<section>{{lastmessage}}</section>', type: 'editdisplay', flag: 'g', ableFlag: true, comment: '' }], { characterId: config.characterId }).rows;
  const render = () => resolver.applyScripts({ content: 'PANEL', scripts: [...scripts], context });
  expect((await render())?.content.trim()).toBe('<section>Hello</section>');
  events.get('__ws_close')!({});
  expect(resolver.ready(config.chatId)).toBe(false);
  for (let attempt = 0; attempt < failedAttempts; attempt++) events.get('__ws_close')!({});
  state.messages[1]!.content = 'While offline';
  state.revision = { epoch: 'host', sequence: 2 };
  invalidations.length = 0;
  events.get('__ws_open')!({});
  events.get('CONNECTED')!({});
  await Bun.sleep(0);
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap']);
  expect(resolver.ready(config.chatId)).toBe(false);
  events.get('CONNECTED')!({ userId: 'test-user' });
  if (edited) events.get('MESSAGE_EDITED')!({ chatId: config.chatId, message: {
    id: 'user-message', role: 'user', content: 'After edit', index_in_chat: 1,
  } }, { stateRevision: { epoch: 'host', sequence: 3 } });
  await Bun.sleep(0);
  expect(resolver.ready(config.chatId)).toBe(true);
  expect((await render())?.content.trim()).toBe(`<section>${edited ? 'After edit' : 'While offline'}</section>`);
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'bootstrap']);
  expect(invalidations).toContainEqual(['*']);
  expect(failures).toEqual([]);
});

test.each(['chat', 'character'])('reconnect does not bootstrap a changed %s', async changed => {
  const { config, calls, events, failures, resolver, activeChat } = await fixture('');
  events.get('__ws_close')!({});
  if (changed === 'chat') activeChat.chatId = 'native-chat';
  activeChat.characterId = 'native-character';
  events.get('__ws_open')!({});
  events.get('CONNECTED')!({ userId: 'test-user' });
  await Bun.sleep(0);
  expect(resolver.ready(config.chatId)).toBe(false);
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap']);
  expect(failures).toEqual([]);
});

test('reconnect retries interrupted recovery and ignores the old connection reply', async () => {
  const { runtime, config, state, events, failures, resolver, ctx } = await fixture('');
  const pending: RuntimeServiceCall[] = [];
  ctx.sendToBackend = raw => { pending.push(raw as RuntimeServiceCall); };
  events.get('__ws_close')!({});
  events.get('__ws_open')!({});
  events.get('CONNECTED')!({ userId: 'test-user' });
  expect(pending).toHaveLength(1);
  events.get('__ws_close')!({});
  events.get('__ws_open')!({});
  events.get('CONNECTED')!({ userId: 'test-user' });
  expect(pending).toHaveLength(2);
  const reply = (call: RuntimeServiceCall, content: string) => {
    state.messages[1]!.content = content;
    runtime.receive(structuredClone({ type: 'lua_service_reply', requestId: call.requestId, ok: true,
      value: { snapshot: config, state, settings: DEFAULT_SETTINGS } }));
  };
  reply(pending[0]!, 'Stale');
  await Bun.sleep(0);
  expect(resolver.ready(config.chatId)).toBe(false);
  reply(pending[1]!, 'Fresh');
  await Bun.sleep(0);
  expect(resolver.ready(config.chatId)).toBe(true);
  expect(getDisplaySnapshot(config.chatId)?.chat.lastMessage).toBe('Fresh');
  expect(failures).toHaveLength(1);
  expect(String(failures[0])).toContain('connection closed');
});

test('named Lua settings refresh cached regex labels after changed variables, without an explicit reload', async () => {
  const { runtime, config, calls, resolver, refreshes } = await fixture(`
    function selectMode(id)
      setState(id, 'mode', 0)
      setChatVar(id, 'label', 'Prompt')
    end
  `);
  const scripts = mapRegex([{ in: 'LABEL', out: '{{getvar::label}}', type: 'editdisplay', flag: 'g', ableFlag: true, comment: '' }], { characterId: config.characterId }).rows;
  const render = () => resolver.applyScripts({ content: 'LABEL', scripts: [...scripts], context });
  expect((await render())?.content).toBe('null');
  refreshes.length = 0;
  await runtime.manual(config.chatId, { kind: 'manual', name: 'selectMode' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.label).toBe('Prompt');
  expect((await render())?.content).toBe('Prompt');
  expect(refreshes.filter(Boolean)).toHaveLength(1);
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'state.write']);

  refreshes.length = 0;
  await runtime.manual(config.chatId, { kind: 'manual', name: 'selectMode' });
  expect(refreshes.filter(Boolean)).toEqual([]);
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'state.write']);
});

test('Risu form submission passes the key and JSON metadata to Lua and refreshes the row', async () => {
  const { runtime, config, resolver } = await fixture(`
    onFormSubmit = async(function(id, key, meta)
      local fields = json.decode(meta).data
      setChatVar(id, 'selection', key .. ':' .. fields.intent .. ':' .. fields.choice[2])
    end)
    function onButtonClick(id) error('unexpected button callback') end
  `);
  const content = '<form class="panel" risu-form="setup"><button name="intent" value="apply">Go</button></form>';
  const rendered = await resolver.applyScripts({ content, scripts: [], context });
  expect(rendered?.content).toContain('<div data-lr-form');
  expect(rendered?.content).toContain('risu-form="setup"');
  expect(rendered?.content).not.toContain('</form>');
  const meta = JSON.stringify({ data: { intent: 'apply', choice: ['first', 'second'] } });
  expect(await runtime.manual(config.chatId, { kind: 'form', value: 'setup', meta })).toBe(true);
  expect(getDisplaySnapshot(config.chatId)?.vars.local.selection).toBe('setup:apply:second');
});

test('button Lua keeps the live-variable cache behavior of runLuaButtonTrigger', async () => {
  const { runtime, config, refreshes } = await fixture(`function onButtonClick(id) setChatVar(id,'label','changed') end`);
  refreshes.length = 0;
  await runtime.manual(config.chatId, { kind: 'button', value: 'select' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.label).toBe('changed');
  expect(refreshes.filter(Boolean)).toEqual([]);
});

test('risu-id reaches trigger_id for a manual trigger and clears afterwards', async () => {
  const { runtime, config } = await fixture(`function readId(id) setChatVar(id,'seen',cbs('{{trigger_id}}')) end`);
  const seen = () => getDisplaySnapshot(config.chatId)?.vars.local.seen;
  await runtime.manual(config.chatId, { kind: 'manual', name: 'readId', triggerId: '7' });
  expect(seen()).toBe('7');
  await Bun.sleep(150);
  expect(getCurrentTriggerId()).toBeNull();
  await runtime.manual(config.chatId, { kind: 'manual', name: 'readId' });
  expect(seen()).toBe('null');
});

test('a button reports whether a trigger ran, the condition for the Risu message reload', async () => {
  const withLua = await fixture(`function onButtonClick(id) end`);
  expect(await withLua.runtime.manual(withLua.config.chatId, { kind: 'button', value: 'select' })).toBe(true);
  expect(await withLua.runtime.manual(withLua.config.chatId, { kind: 'manual', name: 'select' })).toBe(true);
});

test.each([
  ['button', { kind: 'button', value: 'select' }],
  ['manual trigger', { kind: 'manual', name: 'boom' }],
] as const)('a Lua error in a %s still reports a run, so the message reloads like Risu', async (_label, operation) => {
  const { runtime, config } = await fixture(`function onButtonClick(id) error('boom') end function boom(id) error('boom') end`);
  expect(await runtime.manual(config.chatId, operation)).toBe(true);
});

test.each([
  ['reloadDisplay(id)', { }, ['*']],
  ['reloadChat(id, 0)', { messageId: 'user-message' }, [messageReloadDepKey('user-message')]],
  ['reloadChat(id, -1)', { messageId: 'greeting' }, [messageReloadDepKey('greeting')]],
] as const)('%s requests a Risu rebuild of the rows it names', async (call, reload, keys) => {
  const { runtime, config, reloads, invalidations } = await fixture(`function onButtonClick(id) ${call} end`);
  invalidations.length = 0;
  await runtime.manual(config.chatId, { kind: 'button', value: 'select' });
  expect(reloads).toEqual([reload]);
  expect(invalidations).toContainEqual([...keys]);
});

test.each(['5', '-2', '0.5'])('reloadChat with no row at index %s reloads nothing', async index => {
  const { runtime, config, reloads, invalidations } = await fixture(`function onButtonClick(id) reloadChat(id, ${index}) end`);
  invalidations.length = 0;
  await runtime.manual(config.chatId, { kind: 'button', value: 'select' });
  expect(reloads).toEqual([]);
  expect(invalidations).toEqual([]);
});

test('a manual trigger reloads every row when it changes a variable, not when the value is unchanged', async () => {
  const { runtime, config, reloads } = await fixture(`function selectMode(id) setChatVar(id, 'label', 'Prompt') end`);
  await runtime.manual(config.chatId, { kind: 'manual', name: 'selectMode' });
  expect(reloads).toEqual([{}]);
  reloads.length = 0;
  await runtime.manual(config.chatId, { kind: 'manual', name: 'selectMode' });
  expect(reloads).toEqual([]);
});

test('a button changing a variable does not reload other rows, like runLuaButtonTrigger', async () => {
  const { runtime, config, reloads } = await fixture(`function onButtonClick(id) setChatVar(id, 'label', 'Prompt') end`);
  await runtime.manual(config.chatId, { kind: 'button', value: 'select' });
  expect(reloads).toEqual([]);
});

test('display Lua never requests a native reset, since it runs on every render', async () => {
  const { config, reloads } = await fixture(`listenEdit('editDisplay', function(id, data) reloadDisplay(id); reloadChat(id, 0); return data end)`);
  const context = { chatId: config.chatId, messageId: 'user-message', role: 'user', isUser: true, depth: 0 };
  const current = withCurrentDisplayMessage(getDisplaySnapshot(config.chatId)!, context, 'text');
  await runEditDisplayChain(current, 'rendered', context, text => text, () => {});
  expect(reloads).toEqual([]);
});

test('resolved messages depend on their own reload key so a click re-renders only that message', async () => {
  const { resolver } = await fixture('');
  const body = await resolver.resolveBody({ content: 'text', context: { ...context, messageId: 'clicked' } });
  expect(body?.touchedVars).toContain(messageReloadDepKey('clicked'));
  expect(body?.touchedVars).not.toContain(messageReloadDepKey('other'));
  const scripts = await resolver.applyScripts({ content: 'text', scripts: [], context: { ...context, messageId: 'clicked' } });
  expect(scripts?.touchedVars).toContain(messageReloadDepKey('clicked'));
});

test.each(['wi_state', 'input_draft', 'extension_data'])('host %s metadata retains rendered regex results across generation and deletion', async key => {
  const { config, calls, events, resolver, refreshes, failures } = await fixture('');
  const scripts = mapRegex([{ in: 'LABEL', out: '{{lastmessage}}', type: 'editdisplay', flag: 'g', ableFlag: true, comment: '' }], { characterId: config.characterId }).rows;
  const render = () => resolver.applyScripts({ content: 'LABEL', scripts: [...scripts], context });
  const send = (event: string, payload: unknown, sequence: number) => events.get(event)!(payload, { stateRevision: { epoch: 'host', sequence } });
  expect((await render())?.content).toBe('Hello');
  send('MESSAGE_SENT', { chatId: config.chatId, message: { id: 'answer', role: 'assistant', content: 'Response', index_in_chat: 2 } }, 2);
  expect((await render())?.content).toBe('Hello');
  refreshes.length = 0;
  send('CHAT_CHANGED', { chat: { id: config.chatId, metadata: { chat_variables: { changed: 'yes' }, [key]: { active: ['entry'] } } } }, 3);
  expect((await render())?.content).toBe('Hello');
  expect(getDisplaySnapshot(config.chatId)?.vars.local.changed).toBe('yes');
  expect(refreshes).toEqual([false]);
  send('MESSAGE_DELETED', { chatId: config.chatId, messageId: 'answer' }, 4);
  expect((await render())?.content).toBe('Hello');
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap']);
  expect(failures).toEqual([]);
});

test.each([
  { activeGreetingIndex: 1 },
  { authors_note: { content: 'New note', depth: 2, role: 'system' } },
])('display metadata still refreshes cached regex results: %j', async metadata => {
  const { config, events, resolver, refreshes } = await fixture('');
  const scripts = mapRegex([{ in: 'LABEL', out: '{{lastmessage}}', type: 'editdisplay', flag: 'g', ableFlag: true, comment: '' }], { characterId: config.characterId }).rows;
  const render = () => resolver.applyScripts({ content: 'LABEL', scripts: [...scripts], context });
  expect((await render())?.content).toBe('Hello');
  events.get('MESSAGE_SENT')!({ chatId: config.chatId, message: { id: 'answer', role: 'assistant', content: 'Response', index_in_chat: 2 } }, { stateRevision: { epoch: 'host', sequence: 2 } });
  refreshes.length = 0;
  events.get('CHAT_CHANGED')!({ chat: { id: config.chatId, metadata: { chat_variables: {}, ...metadata } } }, { stateRevision: { epoch: 'host', sequence: 3 } });
  expect((await render())?.content).toBe('Response');
  expect(refreshes).toEqual([true]);
});

test.each(['folder', 'updated_at', 'tags'])('character %s bookkeeping preserves cached output while synchronizing state', async field => {
  const { config, state, calls, events, resolver, refreshes } = await fixture('');
  const scripts = mapRegex([{ in: 'LABEL', out: '{{lastmessage}}', type: 'editdisplay', flag: 'g', ableFlag: true, comment: '' }], { characterId: config.characterId }).rows;
  const render = () => resolver.applyScripts({ content: 'LABEL', scripts: [...scripts], context });
  expect((await render())?.content).toBe('Hello');
  events.get('MESSAGE_SENT')!({ chatId: config.chatId, message: { id: 'answer', role: 'assistant', content: 'Response', index_in_chat: 2 } }, { stateRevision: { epoch: 'host', sequence: 2 } });
  const before = getDisplaySnapshot(config.chatId);
  refreshes.length = 0;
  events.get('CHARACTER_EDITED')!({ id: config.characterId, character: { ...state.character, [field]: field === 'tags' ? ['tag'] : 'changed' } }, { stateRevision: { epoch: 'host', sequence: 3 } });
  expect(getDisplaySnapshot(config.chatId)).toEqual(before);
  expect((await render())?.content).toBe('Hello');
  expect(refreshes).toEqual([]);
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap']);
});

test('persona bookkeeping does not refresh output but relevant character and persona edits do', async () => {
  const { config, state, events, refreshes } = await fixture('', state => { state.persona = { id: 'persona', name: 'User' }; });
  refreshes.length = 0;
  events.get('PERSONA_CHANGED')!({ id: 'persona', persona: { ...state.persona, updated_at: 2 } }, { stateRevision: { epoch: 'host', sequence: 2 } });
  expect(refreshes).toEqual([]);
  events.get('CHARACTER_EDITED')!({ id: config.characterId, character: { ...state.character, personality: 'Changed', image_id: 'image' } }, { stateRevision: { epoch: 'host', sequence: 3 } });
  expect(getDisplaySnapshot(config.chatId)?.character).toMatchObject({ personality: 'Changed', imageId: 'image' });
  expect(refreshes).toEqual([true]);
  events.get('PERSONA_CHANGED')!({ id: 'persona', persona: { ...state.persona, description: 'Changed' } }, { stateRevision: { epoch: 'host', sequence: 4 } });
  expect(refreshes).toEqual([true, true]);
});

test('display configuration arrival refreshes changed Lua and its removal, but not equal or stale snapshots', async () => {
  const { runtime, config, resolver, refreshes, calls } = await fixture('');
  const render = () => resolver.resolveBody({ content: 'TEXT', context });
  expect((await render())?.content).toBe('TEXT');
  refreshes.length = 0;
  const code = `listenEdit('editDisplay', function(id,text) return text..' CHANGED' end)`;
  const changed = { ...config, configVersion: 3, luaTriggers: [{ source: luaSource(code), luaCode: code }] };
  await runtime.snapshot(changed);
  expect(refreshes).toEqual([true]);
  expect((await render())?.content).toBe('TEXT CHANGED');
  refreshes.length = 0;
  await runtime.snapshot(structuredClone({ ...changed, configVersion: 4 }));
  await runtime.snapshot({ ...config, configVersion: 2 });
  expect(refreshes).toEqual([]);
  expect((await render())?.content).toBe('TEXT CHANGED');
  await runtime.snapshot({ ...config, configVersion: 5, luaTriggers: [] });
  expect(refreshes).toEqual([true]);
  expect((await render())?.content).toBe('TEXT');
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap']);
});

test('display defaults and module configuration refresh cached replacements without resetting native state', async () => {
  const { runtime, config, events, resolver, refreshes } = await fixture('');
  const scripts = mapRegex([{ in: 'LABEL', out: '{{getvar::default_label}}', type: 'editdisplay', flag: 'g', ableFlag: true, comment: '' }], { characterId: config.characterId }).rows;
  const render = () => resolver.applyScripts({ content: 'LABEL', scripts: [...scripts], context });
  expect((await render())?.content).toBe('null');
  events.get('CHAT_CHANGED')!({ chat: { id: config.chatId, metadata: { chat_variables: { native: 'current' } } } }, { stateRevision: { epoch: 'host', sequence: 2 } });
  refreshes.length = 0;
  const changed = { ...config, configVersion: 2, scriptstateDefaults: { default_label: 'Default' }, modulesByNamespace: { module: ['id'] } };
  await runtime.snapshot(changed);
  expect(refreshes).toEqual([true]);
  expect((await render())?.content).toBe('Default');
  expect(getDisplaySnapshot(config.chatId)?.vars.local.native).toBe('current');
  refreshes.length = 0;
  await runtime.snapshot(structuredClone({ ...changed, configVersion: 3 }));
  expect(refreshes).toEqual([]);
});

test('saved drawer globals reach CBS and Lua on open, change and deletion without state reads', async () => {
  const { runtime, config, state, events, resolver, refreshes, invalidations, calls } = await fixture(`
    function readToggle(id) setChatVar(id,'seen',getGlobalVar(id,'toggle_mode')) end
  `, state => {
    state.chat.metadata.macro_variables = { global: { toggle_mode: '0' } };
    state.globalVariables = { toggle_mode: 'unrelated account value' };
  });
  const read = () => resolver.resolveBody({ content: '{{getglobalvar::toggle_mode}}', context });
  expect((await read())?.content).toBe('0');
  for (const [sequence, global, expected] of [[2, { toggle_mode: '1' }, '1'], [4, {}, 'null']] as const) {
    refreshes.length = 0; invalidations.length = 0;
    state.chat.metadata.macro_variables = { global };
    state.revision = { epoch: 'host', sequence };
    events.get('CHAT_CHANGED')!({ chat: structuredClone(state.chat) }, { stateRevision: state.revision });
    expect((await read())?.content).toBe(expected);
    expect(refreshes).toEqual([false]);
    expect(invalidations).toEqual([['global:toggle_mode']]);
    const staleConfig = { ...config, configVersion: sequence, vars: { ...config.vars, global: { toggle_mode: 'stale' } } };
    await runtime.snapshot(staleConfig);
    expect((await read())?.content).toBe(expected);
    await runtime.manual(config.chatId, { kind: 'manual', name: 'readToggle' });
    expect(getDisplaySnapshot(config.chatId)?.vars.local.seen).toBe(expected);
  }
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'state.write', 'state.write']);
});

test('saved toggle preferences override chat toggles for CBS and Lua', async () => {
  const { runtime, config, resolver } = await fixture(`
    function readToggle(id) setChatVar(id,'seen',getGlobalVar(id,'toggle_mode')) end
  `, state => { state.chat.metadata.macro_variables = { global: { toggle_mode: '0', other: 'kept' } }; });
  const read = async (name: string) => (await resolver.resolveBody({ content: `{{getglobalvar::${name}}}`, context }))?.content;
  expect(await read('toggle_mode')).toBe('0');
  for (const [configVersion, togglePreferences, expected] of [[2, { toggle_mode: '1' }, '1'], [3, {}, 'null']] as const) {
    await runtime.snapshot({ ...config, configVersion, togglePreferences, presetToggles: { toggle_preset: 'preset' } });
    expect(await read('toggle_mode')).toBe(expected);
    await runtime.manual(config.chatId, { kind: 'manual', name: 'readToggle' });
    expect(getDisplaySnapshot(config.chatId)?.vars.local.seen).toBe(expected);
  }
  expect(await read('toggle_preset')).toBe('preset');
  expect(await read('other')).toBe('kept');
});

test('cold Lua bootstrap reads saved toggles before any configuration push', async () => {
  const { config, resolver, failures, calls } = await fixture(`
    function readToggle(id) setChatVar(id,'seen',getGlobalVar(id,'toggle_mode')) end
  `, state => { state.chat.metadata.macro_variables = { global: { toggle_mode: '0' } }; }, {
    preferences: { toggle_mode: '1' }, operation: { kind: 'manual', name: 'readToggle' },
  });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.seen).toBe('1');
  expect((await resolver.resolveBody({ content: '{{getglobalvar::toggle_mode}}', context }))?.content).toBe('1');
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'state.write']);
  expect(failures).toEqual([]);
});

async function triggerFixture(sources: TriggerScript[]) {
  const f = await fixture('');
  await f.runtime.snapshot({ ...f.config, luaTriggers: sources.map(source => ({ source,
    luaCode: source.effect[0]?.type === 'triggerlua' ? String(source.effect[0].code) : '',
  })) });
  f.refreshes.length = 0;
  return f;
}

const luaSource = (code: string, comment = 'script'): TriggerScript => ({ type: 'start', comment, conditions: [], effect: [{ type: 'triggerlua', code }] });
const namedSource = (comment: string, effect: TriggerScript['effect']): TriggerScript => ({ type: 'display', comment, conditions: [], effect });

test('named dispatch preserves interleaved Lua and matching comment order across scripts', async () => {
  const { runtime, config, refreshes } = await triggerFixture([
    namedSource('select', [{ type: 'setvar', var: 'order', value: '1', operator: '=' }]),
    luaSource(`function select(id) if getChatVar(id,'order') ~= '1' then error('wrong order') end setChatVar(id,'order','2') end`, 'first script'),
    namedSource('select', [{ type: 'setvar', var: 'order', value: '3', operator: '=' }]),
    luaSource(`function select(id) if getChatVar(id,'order') ~= '3' then error('wrong order') end setChatVar(id,'order','4') end`, 'second script'),
  ]);
  await runtime.manual(config.chatId, { kind: 'manual', name: 'select' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.order).toBe('4');
  expect(refreshes.filter(Boolean)).toHaveLength(1);
});

test.each(['runtrigger', 'v2RunTrigger'])('%s resolves Lua functions absent from trigger comments', async type => {
  const { runtime, config, refreshes } = await triggerFixture([
    namedSource('outer', [type === 'runtrigger' ? { type, value: 'callback' } : { type, target: 'callback', indent: 0 }]),
    luaSource(`function callback(id) setChatVar(id,'nested','called') end`, 'unrelated comment'),
  ]);
  await runtime.manual(config.chatId, { kind: 'manual', name: 'outer' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.nested).toBe('called');
  expect(refreshes.filter(Boolean)).toHaveLength(1);
});

test.each(['start', 'input', 'output'] as const)('manual-declared Lua still receives the %s binding', async binding => {
  const entry = { start: 'onStart', input: 'onInput', output: 'onOutput' }[binding];
  const { runtime, config, refreshes } = await triggerFixture([
    { ...luaSource(`function ${entry}(id) setChatVar(id,'binding','${binding}') end`), type: 'manual' },
    namedSource('unrelated', [{ type: 'setvar', var: 'wrong', value: 'called', operator: '=' }]),
  ]);
  await runtime.manual(config.chatId, { kind: 'binding', binding });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.binding).toBe(binding);
  expect(getDisplaySnapshot(config.chatId)?.vars.local.wrong).toBeUndefined();
  expect(refreshes.filter(Boolean)).toHaveLength(1);
});

test('a later Lua effect uses the invoked name and shares the declarative frame', async () => {
  const { runtime, config } = await triggerFixture([
    namedSource('select', [{ type: 'setvar', var: 'value', value: 'before', operator: '=' },
      { type: 'triggerlua', code: `function select(id) setChatVar(id,'value',getChatVar(id,'value')..':after') end` }]),
  ]);
  await runtime.manual(config.chatId, { kind: 'manual', name: 'select' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.value).toBe('before:after');
});

test('missing named functions do not call the generic button handler or refresh', async () => {
  const { runtime, config, refreshes } = await triggerFixture([
    luaSource(`function onButtonClick(id) setChatVar(id,'wrong','called') end`),
  ]);
  await runtime.manual(config.chatId, { kind: 'manual', name: 'absent' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.wrong).toBeUndefined();
  expect(refreshes.filter(Boolean)).toEqual([]);
});

test.each(['input', 'output', 'start'])('named dispatch preserves the reserved %s Lua mode', async mode => {
  const entry = { input: 'onInput', output: 'onOutput', start: 'onStart' }[mode];
  const { runtime, config } = await triggerFixture([luaSource(`
    function ${entry}(id) setChatVar(id,'reserved','called') end
    function ${mode}(id) setChatVar(id,'wrong','called') end
  `)]);
  await runtime.manual(config.chatId, { kind: 'manual', name: mode });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.reserved).toBe('called');
  expect(getDisplaySnapshot(config.chatId)?.vars.local.wrong).toBeUndefined();
});

test.each(['editInput', 'editOutput', 'editDisplay', 'editRequest'])('named dispatch preserves the reserved %s edit arguments', async mode => {
  const { runtime, config } = await triggerFixture([luaSource(`listenEdit('${mode}',function(id,value,meta)
    setChatVar(id,'reserved',type(value)..'|'..value..'|'..type(meta)); return value
  end)`)]);
  await runtime.manual(config.chatId, { kind: 'manual', name: mode });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.reserved).toBe('string||table');
});

test('named onButtonClick receives the default string argument', async () => {
  const { runtime, config } = await triggerFixture([luaSource(`function onButtonClick(id,value)
    setChatVar(id,'data',type(value)..'|'..tostring(value)) end`)]);
  await runtime.manual(config.chatId, { kind: 'manual', name: 'onButtonClick' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.data).toBe('string|');
});

test('reading structured Lua data leaves the display cache valid', async () => {
  const { runtime, config, invalidations } = await fixture('function check(id) getChat(id, 0) end', state => {
    const { content, luaData } = luaMessageFields({ items: ['first'] });
    Object.assign(state.messages[1]!, { content, ownMetadata: { luaData } });
  });
  invalidations.length = 0;
  await runtime.manual(config.chatId, { kind: 'manual', name: 'check' });
  expect(invalidations).toEqual([]);
});

test('uncopyable Lua values leave the previous message available to the next call', async () => {
  const { runtime, config } = await fixture(`
    function broken(id) setChat(id, 0, function() return 1 end) end
    function check(id) setChatVar(id, 'readback', getChat(id, 0).data) end
  `);
  await expect(runtime.manual(config.chatId, { kind: 'manual', name: 'broken' })).rejects.toThrow();
  await runtime.manual(config.chatId, { kind: 'manual', name: 'check' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.readback).toBe('Hello');
});

test('an empty manual name selects declarative manual triggers', async () => {
  const { runtime, config } = await triggerFixture([
    { ...namedSource('named', [{ type: 'setvar', var: 'empty', value: 'called', operator: '=' }]), type: 'manual' },
  ]);
  await runtime.manual(config.chatId, { kind: 'manual', name: '' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.empty).toBe('called');
});

test('named Lua dispatch respects conditions and aborts the chain on a chunk error', async () => {
  const { runtime, config, refreshes } = await triggerFixture([
    { ...luaSource(`error('must not run')`), conditions: [{ type: 'var', var: 'enabled', operator: '=', value: 'yes' }] },
    luaSource(`function select(id) setChatVar(id,'before','saved') end`),
    luaSource(`error('chunk failed')`),
    luaSource(`function select(id) setChatVar(id,'after','wrong') end`),
  ]);
  await expect(runtime.manual(config.chatId, { kind: 'manual', name: 'select' })).rejects.toThrow('chunk failed');
  expect(getDisplaySnapshot(config.chatId)?.vars.local.before).toBe('saved');
  expect(getDisplaySnapshot(config.chatId)?.vars.local.after).toBeUndefined();
  expect(refreshes.filter(Boolean)).toEqual([]);
});

test('the production button adapter hashes and reads state without backend reads, then persists one variable batch', async () => {
  const { runtime, config, calls, failures } = await fixture(`
    onButtonClick = async(function(id, button)
      for i=1,64 do
        local digest = hash(id, 'value'):await()
        if #digest ~= 64 then error('invalid hash') end
        if getName(id) ~= 'Character' then error('wrong identity') end
        if getChat(id, 0).data ~= 'Hello' then error('wrong chat') end
        setChatVar(id, 'count', tostring(i))
      end
    end)
  `);
  await runtime.manual(config.chatId, { kind: 'button', value: 'click' });
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'state.write']);
  expect(getDisplaySnapshot(config.chatId)?.vars.local.count).toBe('64');
  expect(failures).toEqual([]);
});

test('host message events update the next production Lua operation without a state fetch', async () => {
  const { runtime, config, calls, events } = await fixture(`function onButtonClick(id) setChatVar(id,'seen',getChat(id,0).data) end`);
  events.get('MESSAGE_EDITED')!({ chatId: config.chatId, message: { id: 'user-message', role: 'user', content: 'edited', index_in_chat: 1 } }, { stateRevision: { epoch: 'host', sequence: 2 } });
  await runtime.manual(config.chatId, { kind: 'button', value: '' });
  expect(getDisplaySnapshot(config.chatId)?.vars.local.seen).toBe('edited');
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap', 'state.write']);
});

test('production display reads the current raw bubble without persisting it as chat text', async () => {
  const { config, calls } = await fixture(`listenEdit('editDisplay', function(id, data) return getChat(id,0).data end)`);
  const context = { chatId: config.chatId, messageId: 'user-message', role: 'user', isUser: true, depth: 0 };
  const current = withCurrentDisplayMessage(getDisplaySnapshot(config.chatId)!, context, 'current raw text');
  expect(await runEditDisplayChain(current, 'rendered', context, text => text, () => {})).toBe('current raw text');
  expect(getDisplaySnapshot(config.chatId)!.messagesHost[1]!.content).toBe('Hello');
  expect(calls.map(call => call.request.kind)).toEqual(['bootstrap']);
});

test('production display observes a native edit while its Lua callback is suspended', async () => {
  const { config, events, entered } = await fixture(`listenEdit('editDisplay', function(id, data)
    setChatVar(id, 'entered', '1'); hash(id,'pause'):await(); return getChat(id,0).data
  end)`);
  const context = { chatId: config.chatId, messageId: 'user-message', role: 'user', isUser: true, depth: 0 };
  const current = withCurrentDisplayMessage(getDisplaySnapshot(config.chatId)!, context, 'render input');
  const result = runEditDisplayChain(current, 'rendered', context, text => text, () => {});
  await entered;
  events.get('MESSAGE_EDITED')!({ chatId: config.chatId, message: { id: 'user-message', role: 'user', content: 'native edit', index_in_chat: 1 } }, { stateRevision: { epoch: 'host', sequence: 2 } });
  expect(await result).toBe('native edit');
});

test('late display configuration cannot restore old Lua sources after a newer configuration', async () => {
  const { runtime, config } = await fixture(`function onButtonClick(id) setChatVar(id,'source','old') end`);
  await runtime.snapshot({ ...snapshot(`function onButtonClick(id) setChatVar(id,'source','new') end`), configVersion: 3 });
  await runtime.snapshot({ ...config, configVersion: 2 });
  await runtime.manual(config.chatId, { kind: 'button', value: '' });
  expect(getDisplaySnapshot(config.chatId)!.vars.local.source).toBe('new');
});

test('an output trigger that sends the AI prompt starts one reply, other bindings start none', async () => {
  const sent: string[] = [];
  const operation = (binding: 'output' | 'start' | 'input'): FrontendLuaOperation => ({ kind: 'binding', binding });
  for (const binding of ['start', 'input', 'output'] as const) {
    const { ctx, runtime, config, failures } = await fixture('');
    (ctx as unknown as { composer: unknown }).composer = {
      getState: () => ({ mounted: true, chatId: config.chatId, text: '' }),
      send: async () => { sent.push(binding); },
    };
    const source = { type: binding, comment: '', conditions: [], lowLevelAccess: true, effect: [{ type: 'v2SendAIprompt', indent: 0 }] } as unknown as TriggerScript;
    await runtime.snapshot({ ...config, configVersion: 2, luaTriggers: [{ source, luaCode: '' }] });
    await runtime.manual(config.chatId, operation(binding));
    await Bun.sleep(0);
    expect(failures).toEqual([]);
  }
  expect(sent).toEqual(['output']);
});

test('a reply that cannot start is reported', async () => {
  const { ctx, runtime, config, failures } = await fixture('');
  (ctx as unknown as { composer: unknown }).composer = { getState: () => ({ mounted: false, chatId: null, text: '' }) };
  const alerts: string[] = [];
  (ctx as unknown as { ui: unknown }).ui = { showModal: () => { alerts.push('shown'); throw new Error('no document'); } };
  const source = { type: 'output', comment: '', conditions: [], lowLevelAccess: true, effect: [{ type: 'v2SendAIprompt', indent: 0 }] } as unknown as TriggerScript;
  await runtime.snapshot({ ...config, configVersion: 2, luaTriggers: [{ source, luaCode: '' }] });
  await runtime.manual(config.chatId, { kind: 'binding', binding: 'output' });
  await Bun.sleep(0);
  expect(String(failures[0])).toContain('no longer open');
  expect(alerts).toEqual(['shown']);
});
