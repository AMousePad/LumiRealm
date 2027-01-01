import type { SpindleFrontendContext } from 'lumiverse-spindle-types';
import type { DisplaySnapshot } from '../display/snapshot.js';
import { getDisplaySnapshot, setDisplaySnapshot, clearDisplaySnapshot, diffSnapshotVars, snapshotMessagesChanged } from '../display/snapshot.js';
import { messageReloadDepKey } from '../display/risu-button-click.js';
import { MSG_DEP_KEY } from '../interpreter/evaluator/context.js';
import { prepareTriggerSources } from '../interpreter/dispatcher.js';
import { createFrontendLuaReceiver } from './receiver.js';
import { createRuntimeServices, type RuntimeServiceReply } from './services.js';
import { FrontendRuntimeState } from './state.js';
import { createFrontendHost } from './host.js';
import { createFrontendLuaUi } from './ui.js';
import { runtimeDisplaySnapshot } from './snapshot.js';
import { runFrontendLuaOperation } from './executor.js';
import { requestReply } from './reply-request.js';
import type { DispatchBindingOutcome } from '../interpreter/dispatcher.js';
import { setDisplayLuaEnvironment } from '../display/lua-runner.js';
import type { FrontendLuaCall, FrontendLuaOperation } from './protocol.js';
import { FrontendLuaUnavailableError } from '../core/errors.js';
import type { DisplayUpdate, RuntimeBootstrap, RuntimeConfig, RuntimeSettings, RuntimeStateDto, RuntimeStatePatch } from './state-contract.js';
import { sameStateValue, type StateRevision } from './ordered-state.js';
import { ONBOARDING_DONE_KEY } from '../core/onboarding.js';

type StateEvent = { event: string; payload: Record<string, unknown>; revision: StateRevision; mutationId?: string };
interface Entry { config: RuntimeConfig; settings: RuntimeSettings; state: FrontendRuntimeState; updates: Promise<void>; lifetime: AbortController }

function displayConfiguration(snapshot: DisplaySnapshot) {
  const { configVersion: _version, vars: _vars, chat: _chat, messagesHost: _messages, ...configuration } = snapshot;
  return configuration;
}

export function setupFrontendLua(ctx: SpindleFrontendContext, invalidate: (chatId: string, keys: string[], resetScripts?: boolean, reload?: { readonly messageId?: string }) => void, report: (error: unknown) => void,
  capture?: (chatId: string, event: import('../interpreter/runtime/dispatch-context.js').AuxDebugCaptureEvent) => void) {
  const sessionId = (ctx as SpindleFrontendContext & { frontendSessionId?: string }).frontendSessionId;
  if (!sessionId) throw new FrontendLuaUnavailableError('Frontend Lua requires Lumiverse browser session routing');
  const services = createRuntimeServices(request => ctx.sendToBackend(request));
  const refreshing = new Map<string, Promise<void>>();
  const entries = new Map<string, Entry>();
  const loading = new Map<string, { characterId: string; promise: Promise<Entry>; events: StateEvent[]; invalidated?: FrontendLuaUnavailableError }>();
  const cleanups: (() => void)[] = [];
  const ui = createFrontendLuaUi(ctx);
  const localCalls = new Set<AbortController>();
  let connected = true;
  let socketAuthenticated = true;
  let workerAvailable = true;
  let connectionGeneration = 0;
  let reconnectChat: { chatId: string; characterId: string } | undefined;
  let sharedPreferences: { version: number; values: RuntimeConfig['togglePreferences'] } | undefined;

  function remove(entry: Entry, reason: string): void {
    entry.lifetime.abort(new FrontendLuaUnavailableError(reason));
    refreshing.delete(entry.state.chatId);
    entries.delete(entry.state.chatId);
    clearDisplaySnapshot(entry.state.chatId);
  }

  function resync(entry: Entry, reason: string): void {
    remove(entry, reason);
    const { chatId, characterId } = ctx.getActiveChat();
    if (chatId === entry.state.chatId && characterId === entry.state.characterId) {
      void ensure(chatId, characterId).catch(report);
    }
  }

  function publish(entry: Entry, keys?: readonly string[]): void {
    if (entries.get(entry.state.chatId) !== entry) return;
    const previous = getDisplaySnapshot(entry.state.chatId);
    const variablesOnly = keys?.every(key => key.startsWith('["vars",') || key.startsWith('["global",'));
    const next = previous && variablesOnly ? { ...previous,
      vars: { local: entry.state.variables(), global: entry.state.globalVariables(), chat: {} } } : runtimeDisplaySnapshot(entry.config, entry.state);
    setDisplaySnapshot(next);
    if (!previous) { invalidate(next.chatId, ['*'], true); return; }
    const changed = diffSnapshotVars(previous, next);
    if (snapshotMessagesChanged(previous, next)) changed.push(MSG_DEP_KEY);
    // Risu retains script results across history/variable changes; host bookkeeping is not a GUI reload.
    const configurationMayChange = !keys || keys.some(key => !['vars', 'global', 'message'].includes(JSON.parse(key)[0]));
    if (configurationMayChange && !sameStateValue(displayConfiguration(previous), displayConfiguration(next))) changed.push('*');
    if (changed.length) invalidate(next.chatId, changed, changed.includes('*'));
  }

  function updateSharedPreferences(config: RuntimeConfig | DisplayUpdate): RuntimeConfig['togglePreferences'] {
    const version = config.configVersion ?? 0;
    if (sharedPreferences && version <= sharedPreferences.version) return sharedPreferences.values;
    const changed = !sharedPreferences || !sameStateValue(sharedPreferences.values, config.togglePreferences);
    sharedPreferences = { version, values: config.togglePreferences };
    if (changed) for (const entry of entries.values()) {
      if (entry.state.chatId === config.chatId) continue;
      entry.state.setToggles(sharedPreferences.values, entry.config.presetToggles, entry.config.pinnedToggles);
      publish(entry, []);
    }
    return sharedPreferences.values;
  }

  function ensureDisplay(chatId: string, characterId: string): Promise<Entry> {
    const pending = loading.get(chatId);
    if (pending?.characterId !== characterId) return ensure(chatId, characterId);
    const generation = connectionGeneration;
    // A display notification received during recovery may be the last one for this card.
    return pending.promise.catch(error => {
      const active = ctx.getActiveChat();
      if (generation !== connectionGeneration || active.chatId !== chatId ||
          (active.characterId && active.characterId !== characterId)) throw error;
      return ensure(chatId, characterId, false);
    });
  }

  async function applySnapshot(value: RuntimeConfig | DisplayUpdate, retry = true): Promise<void> {
    const generation = connectionGeneration;
    const current = entries.get(value.chatId);
    const entry = current?.state.characterId === value.characterId ? current : await ensureDisplay(value.chatId, value.characterId);
    // Queue edits with state reads so a following Lua call cannot run the previous script.
    entry.updates = entry.updates.then(async () => {
      entry.lifetime.signal.throwIfAborted();
      if ((value.configVersion ?? 0) < (entry.config.configVersion ?? 0)) return;
      let config: RuntimeConfig;
      if ('character' in value) config = value;
      else if (entry.config.cardVersion === value.cardVersion) config = { ...entry.config, ...value };
      else {
        const signal = AbortSignal.any([entry.lifetime.signal, AbortSignal.timeout(4000)]);
        const read = () => services.call<RuntimeConfig>(value.chatId, value.characterId, { kind: 'config.read' }, signal);
        try { config = await read(); }
        catch (error) {
          // An unchanged card may never broadcast again. Retry once within this entry's lifetime.
          if (signal.aborted) throw error;
          await new Promise(resolve => setTimeout(resolve, 100));
          entry.lifetime.signal.throwIfAborted();
          config = await read();
        }
        entry.lifetime.signal.throwIfAborted();
      }
      entry.config = config;
      entry.state.setToggles(updateSharedPreferences(config), config.presetToggles, config.pinnedToggles);
      publish(entry);
    });
    try { await entry.updates; }
    catch (error) {
      if (entries.get(value.chatId) === entry) resync(entry, 'The Lua configuration could not be synchronized');
      else if (retry && generation === connectionGeneration && (loading.has(value.chatId) || entries.has(value.chatId))) {
        return applySnapshot(value, false);
      }
      throw error;
    }
  }

  function reload(entry: Entry): void {
    entry.updates = entry.updates.then(async () => {
      const value = await services.call<RuntimeStateDto>(entry.state.chatId, entry.state.characterId, { kind: 'state.read' },
        AbortSignal.any([entry.lifetime.signal, AbortSignal.timeout(4000)]));
      entry.state.replace(value);
    });
    void entry.updates.catch(error => {
      if (entries.get(entry.state.chatId) !== entry) return;
      resync(entry, 'The Lua state could not be synchronized');
      report(error);
    });
  }

  function observe(entry: Entry, { event, payload, revision, mutationId }: StateEvent): void {
    const apply = (patch: RuntimeStatePatch) => entry.state.apply(revision, patch, mutationId);
    const chatId = payload.chatId ?? (payload.chat as { id?: string } | undefined)?.id;
    if (event.startsWith('MESSAGE_') || event === 'CHAT_CHANGED' || event === 'CHAT_DELETED') {
      if (chatId !== entry.state.chatId && payload.id !== entry.state.chatId) return;
      if (event === 'CHAT_DELETED') { remove(entry, 'The Lua chat was deleted'); return; }
      if (event === 'MESSAGE_DELETED') apply({ deletedMessageId: String(payload.messageId) });
      else if (payload.message) apply({ message: payload.message as NonNullable<RuntimeStatePatch['message']> });
      else if (payload.chat) apply({ chat: payload.chat as RuntimeStateDto['chat'] });
      else reload(entry);
    } else if (event === 'CHARACTER_EDITED' && payload.id === entry.state.characterId) {
      const character = payload.character as RuntimeStateDto['character'];
      if (!character) { reload(entry); return; }
      const { extensions, ...value } = character;
      const extra = extensions as Record<string, unknown> | undefined;
      const worldBookIds = Array.isArray(extra?.world_book_ids) ? extra.world_book_ids : typeof extra?.world_book_id === 'string' ? [extra.world_book_id] : [];
      const previous = entry.state.character().worldBookIds ?? [];
      apply({ character: { ...value, world_book_ids: worldBookIds } });
      if (JSON.stringify(previous) !== JSON.stringify(worldBookIds)) reload(entry);
    } else if (event === 'PERSONA_CHANGED') {
      if (payload.id !== entry.state.persona()?.id) return;
      if (payload.persona) apply({ persona: payload.persona as RuntimeStateDto['persona'] });
      else reload(entry);
    } else if (event === 'WORLD_BOOK_ENTRY_CHANGED' || event === 'WORLD_BOOK_ENTRY_DELETED') {
      if (!entry.state.character().worldBookIds?.includes(String(payload.worldBookId))) return;
      if (event === 'WORLD_BOOK_ENTRY_DELETED') apply({ deletedLoreId: String(payload.id) });
      else if (payload.entry) apply({ loreEntry: payload.entry as RuntimeStateDto['lore'][number] });
      else reload(entry);
    } else if (event === 'SETTINGS_UPDATED') {
      const keys = Array.isArray(payload.keys) ? payload.keys : [payload.key];
      if (keys.some(key => key === 'activePersonaId')) reload(entry);
    } else if (event === 'SPINDLE_BATCH_CHANGED' || event === 'WORLD_BOOK_CHANGED' || event === 'WORLD_BOOK_DELETED') reload(entry);
    else if (event === 'CHARACTER_DELETED' && payload.id === entry.state.characterId) {
      remove(entry, 'The Lua character was deleted');
    }
  }

  async function ensure(chatId: string, characterId: string, retryReplay = true): Promise<Entry> {
    if (!connected) throw new FrontendLuaUnavailableError('The frontend Lua connection is unavailable');
    const existing = entries.get(chatId);
    if (existing?.state.characterId === characterId) return existing;
    const pending = loading.get(chatId);
    if (pending) {
      if (pending.characterId !== characterId) throw new FrontendLuaUnavailableError('The Lua character changed during initialization');
      return pending.promise;
    }
    if (existing) remove(existing, 'The Lua character changed');
    const generation = connectionGeneration;
    const events: StateEvent[] = [];
    const promise: Promise<Entry> = services.call<RuntimeBootstrap>(chatId, characterId, { kind: 'bootstrap' }, AbortSignal.timeout(30000)).then(value => {
      if (!connected || generation !== connectionGeneration) throw new FrontendLuaUnavailableError('The frontend Lua connection closed during initialization');
      let entry: Entry | undefined;
      const state = new FrontendRuntimeState(value.state, (command, mutationId) => services.call(chatId, characterId, { kind: 'state.write', command, mutationId }), keys => {
        if (entry) publish(entry, keys);
      });
      entry = { config: value.snapshot, settings: value.settings, state, updates: Promise.resolve(), lifetime: new AbortController() };
      const invalidated = loading.get(chatId)?.invalidated;
      try {
        if (invalidated) throw invalidated;
        state.setToggles(updateSharedPreferences(value.snapshot), value.snapshot.presetToggles, value.snapshot.pinnedToggles);
        entries.set(chatId, entry);
        for (const event of events) observe(entry, event);
      } catch (error) {
        remove(entry, 'The Lua state could not be synchronized');
        const active = ctx.getActiveChat();
        if (!retryReplay || active.chatId !== chatId || active.characterId !== characterId) throw error;
        if (error !== invalidated) report(error);
        loading.delete(chatId);
        return ensure(chatId, characterId, false);
      }
      publish(entry);
      return entry;
    }).finally(() => { if (loading.get(chatId)?.promise === promise) loading.delete(chatId); });
    loading.set(chatId, { characterId, promise, events });
    return promise;
  }

  // Risu's row index excludes the greeting, which is row -1.
  function risuRowMessageId(entry: Entry, index: unknown): string | undefined {
    const row = typeof index === 'string' && !index.trim() ? NaN : Number(index);
    if (!Number.isInteger(row)) return undefined;
    const messages = entry.state.hostMessages();
    const view = entry.state.chatView(messages);
    if (row === -1) return view.greeting === undefined ? undefined : messages[0]?.id;
    return view.messages[row]?.id;
  }

  function reloadRequested(entry: Entry, source: string | undefined, index: unknown, resetNative: boolean): void {
    const { chatId } = entry.state;
    if (source === 'reloadChat' || source === 'updateChatAt') {
      const messageId = risuRowMessageId(entry, index);
      if (messageId) invalidate(chatId, [messageReloadDepKey(messageId)], false, resetNative ? { messageId } : undefined);
      return;
    }
    invalidate(chatId, ['*'], true, resetNative ? {} : undefined);
  }

  function environment(entry: Entry, signal?: AbortSignal) {
    const { chatId, characterId } = entry.state;
    return createFrontendHost(entry.state, () => {
      entry.lifetime.signal.throwIfAborted();
      const snapshot = getDisplaySnapshot(chatId);
      if (!snapshot) throw new FrontendLuaUnavailableError('The Lua display state is unavailable');
      return snapshot;
    }, entry.settings, {
      call: request => services.call(chatId, characterId, request), ui: ui.api(signal),
      expression: async label => { const imageId = entry.config.character.emotionImages[label]?.imageIds[0]; if (imageId) ctx.display!.setExpression({ chatId, characterId, label, imageId }); },
      invalidate: (source, index) => reloadRequested(entry, source, index, true), synchronize: () => entry.updates,
      ...(capture ? { capture: (event: import('../interpreter/runtime/dispatch-context.js').AuxDebugCaptureEvent) => capture(chatId, event) } : {}),
    }, entry.config.attachedModuleWorldBookIds);
  }
  async function synchronize(chatId: string): Promise<void> {
    const latest = () => refreshing.get(chatId) ?? entries.get(chatId)?.updates;
    let pending = latest();
    while (pending) {
      await pending;
      const next = latest();
      if (pending === next) return;
      pending = next;
    }
  }

  setDisplayLuaEnvironment(snapshot => {
    const entry = entries.get(snapshot.chatId);
    if (!entry) throw new FrontendLuaUnavailableError('The display Lua runtime is not ready');
    entry.lifetime.signal.throwIfAborted();
    const host = environment(entry);
    const options = host.prepareRuntime();
    // Render arguments may precede persistence; keep that invocation's raw row without publishing it as stored state.
    const view = entry.state.displayChat(snapshot.messagesHost, options.luaChat?.persistence);
    // Display Lua runs on every render, so a native reset here would wipe user state each time.
    return { api: host.api, options: { ...options, stateChanged: (source, index) => reloadRequested(entry, source, index, false), luaSignal: entry.lifetime.signal, luaChat: view.chat,
      preloaded: { ...options.preloaded, messagesRaw: snapshot.messagesHost } },
      async flush() { try { await entry.state.flush(); } finally { view.release(); } } };
  }, synchronize);

  // Not awaited by the trigger: the new prompt runs its own Lua operations.
  async function startReply(entry: Entry): Promise<void> {
    try {
      if (!ctx.composer) throw new FrontendLuaUnavailableError('The card asked for another reply, which requires the Lumiverse capability composer-v1');
      await requestReply(ctx.composer, entry.state.chatId, entry.lifetime.signal);
    } catch (error) {
      report(error);
      await ui.api(entry.lifetime.signal).alert!(error instanceof Error ? error.message : String(error));
    }
  }

  async function run(chatId: string, characterId: string, operation: FrontendLuaOperation, signal: AbortSignal): Promise<unknown> {
    const entry = await ensure(chatId, characterId);
    signal = AbortSignal.any([signal, entry.lifetime.signal]);
    await synchronize(chatId);
    signal.throwIfAborted();
    const host = environment(entry, signal);
    let result: unknown;
    try {
      result = await runFrontendLuaOperation(operation, {
        ...host, data: { characterId, characterName: entry.state.character().name ?? '', userName: entry.state.persona()?.name ?? '' },
        compiled: prepareTriggerSources(entry.config.luaTriggers.map(trigger => trigger.source), characterId),
        triggers: entry.config.luaTriggers, atActions: entry.config.atActions,
      }, signal);
    } finally { await entry.state.flush(); publish(entry); }
    // Risu reads this flag only from the output trigger.
    if (operation.kind === 'binding' && operation.binding === 'output' && (result as DispatchBindingOutcome).sendAIprompt) {
      void startReply(entry).catch(report);
    }
    return result;
  }
  const createReceiver = () => createFrontendLuaReceiver(sessionId, (call, signal) => run(call.chatId, call.characterId, call.operation, signal), reply => ctx.sendToBackend(reply));
  let receiver = createReceiver();
  const eventNames = ['CHAT_CHANGED', 'CHAT_DELETED', 'MESSAGE_SENT', 'MESSAGE_EDITED', 'MESSAGE_DELETED', 'MESSAGE_SWIPED',
    'CHARACTER_EDITED', 'CHARACTER_DELETED', 'PERSONA_CHANGED', 'SETTINGS_UPDATED', 'WORLD_BOOK_CHANGED', 'WORLD_BOOK_DELETED',
    'WORLD_BOOK_ENTRY_CHANGED', 'WORLD_BOOK_ENTRY_DELETED', 'SPINDLE_BATCH_CHANGED'];
  for (const event of eventNames) cleanups.push(ctx.events.on(event, ((raw: unknown, metadata?: { stateRevision?: StateRevision; runtimeMutationId?: string }) => {
    if (!metadata?.stateRevision) {
      const error = new FrontendLuaUnavailableError('The host state event is missing its revision');
      for (const pending of loading.values()) pending.invalidated = error;
      for (const entry of entries.values()) resync(entry, error.message);
      report(error); return;
    }
    const value = { event, payload: raw as Record<string, unknown>, revision: metadata.stateRevision,
      ...(metadata.runtimeMutationId ? { mutationId: metadata.runtimeMutationId } : {}) };
    for (const pending of loading.values()) pending.events.push(value);
    for (const entry of entries.values()) { try { observe(entry, value); } catch (error) { resync(entry, 'The Lua state could not be synchronized'); report(error); } }
  })));
  function disconnect(): void {
    const { chatId } = ctx.getActiveChat();
    const characterId = chatId ? entries.get(chatId)?.state.characterId ?? loading.get(chatId)?.characterId : undefined;
    if (chatId && characterId) reconnectChat = { chatId, characterId };
    connected = false; receiver.dispose(); services.dispose(); ui.dispose();
    sharedPreferences = undefined;
    connectionGeneration++; loading.clear(); refreshing.clear();
    for (const controller of localCalls) controller.abort(new FrontendLuaUnavailableError('The frontend Lua connection closed'));
    for (const entry of entries.values()) remove(entry, 'The frontend Lua connection closed');
  }
  function reconnect(): void {
    if (connected || !socketAuthenticated || !workerAvailable) return;
    connected = true;
    receiver = createReceiver();
    const active = ctx.getActiveChat();
    if (reconnectChat?.chatId === active.chatId && reconnectChat?.characterId === active.characterId) {
      void ensure(reconnectChat.chatId, reconnectChat.characterId).catch(report);
    } else if (active.chatId && !entries.has(active.chatId) && !loading.has(active.chatId)) {
      ctx.sendToBackend({ type: 'request_variables_snapshot', chatId: active.chatId });
    }
    reconnectChat = undefined;
  }
  cleanups.push(ctx.events.on('__ws_close', () => {
    socketAuthenticated = false;
    // Worker lifecycle events can be missed offline; authenticate before probing the new connection.
    workerAvailable = true;
    disconnect();
  }));
  cleanups.push(ctx.events.on('__ws_open', () => { socketAuthenticated = false; }));
  cleanups.push(ctx.events.on('CONNECTED', raw => {
    const userId = (raw as { userId?: unknown } | null)?.userId;
    if (typeof userId !== 'string' || !userId) return;
    socketAuthenticated = true;
    reconnect();
  }));
  cleanups.push(ctx.events.on('SPINDLE_EXTENSION_UNLOADED', raw => {
    if ((raw as { extensionId?: string } | null)?.extensionId !== ctx.host.extensionInstallationId) return;
    workerAvailable = false;
    disconnect();
  }));
  cleanups.push(ctx.events.on('SPINDLE_EXTENSION_LOADED', raw => {
    if ((raw as { extensionId?: string } | null)?.extensionId !== ctx.host.extensionInstallationId) return;
    disconnect();
    workerAvailable = true;
    reconnect();
  }));
  return {
    receive(raw: unknown): boolean {
      const message = raw as { type?: string };
      if (message?.type === 'lua_service_reply') { services.receive(raw as RuntimeServiceReply); return true; }
      if (message?.type === 'lua_call' || message?.type === 'lua_cancel') {
        void receiver.receive(raw as FrontendLuaCall).catch(report); return true;
      }
      if (message?.type === 'display_snapshot_available') {
        const { chatId, characterId } = raw as Pick<RuntimeConfig, 'chatId' | 'characterId'>;
        if (connected && !entries.has(chatId) && ctx.getActiveChat().chatId === chatId) {
          void ensureDisplay(chatId, characterId).catch(report);
        }
        return true;
      }
      if (connected && (message?.type === 'display_snapshot' || message?.type === 'display_update')) {
        updateSharedPreferences((raw as { snapshot: RuntimeConfig | DisplayUpdate }).snapshot);
      }
      return false;
    },
    snapshot(value: RuntimeConfig | DisplayUpdate): Promise<void> {
      const update = applySnapshot(value).finally(() => {
        if (refreshing.get(value.chatId) === update) refreshing.delete(value.chatId);
      });
      refreshing.set(value.chatId, update);
      return update;
    },
    settings(value: RuntimeSettings): void { for (const entry of entries.values()) entry.settings = value; },
    writeback(chatId: string, values: Record<string, string | null>): void {
      const entry = entries.get(chatId);
      if (!entry) throw new FrontendLuaUnavailableError('The display Lua runtime is not ready');
      entry.state.stageVariables(values);
      void entry.state.flush().catch(report);
    },
    async saveOnboarding(chatId: string, values: Record<string, string>, done: boolean): Promise<void> {
      const entry = entries.get(chatId);
      if (!entry) throw new FrontendLuaUnavailableError('The display Lua runtime is not ready');
      entry.state.stageVariables(values);
      // flush() rethrows a failed write.
      if (done) void entry.state.write({ kind: 'chat.metadata', key: ONBOARDING_DONE_KEY, value: true }).catch(() => {});
      await entry.state.flush();
    },
    async manual(chatId: string, operation: FrontendLuaOperation): Promise<boolean> {
      const value = getDisplaySnapshot(chatId);
      if (!value) throw new FrontendLuaUnavailableError('The Lua runtime is not ready for this chat');
      const controller = new AbortController();
      localCalls.add(controller);
      try { return await run(chatId, value.characterId, operation, controller.signal) === true; }
      finally { localCalls.delete(controller); }
    },
    owns(chatId: string): boolean { return entries.has(chatId) || loading.has(chatId); },
    dispose(): void {
      connected = false;
      connectionGeneration++; loading.clear(); refreshing.clear();
      for (const controller of localCalls) controller.abort(new FrontendLuaUnavailableError('The frontend Lua runtime stopped'));
      for (const entry of entries.values()) remove(entry, 'The frontend Lua runtime stopped');
      setDisplayLuaEnvironment(undefined); receiver.dispose(); services.dispose(); ui.dispose(); for (const cleanup of cleanups) cleanup();
    },
  };
}
