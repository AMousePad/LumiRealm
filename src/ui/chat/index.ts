import type { BackendToFrontend } from '../../types/messages.js';
import { button, el, emptyState, notice, segments } from '../kit/elements.js';
import type { Panel, PanelDeps } from '../panel.js';
import { errorOwner, errorText } from '../request-errors.js';
import type { Failure } from './failure.js';
import { isInteractive } from './toggle-plan.js';
import { createTogglesView, type Definitions, type LocalToggles } from './toggles.js';
import { createVariablesView, type Snapshot } from './variables.js';

type ViewId = 'toggles' | 'variables';
interface Stamp { readonly chatId: string; readonly seq: number; readonly ts: number }

/** The sequence restarts when the backend reloads the chat, so a lower number is only old if it is not newer in time. */
function isOutdated(held: Stamp | null, next: Stamp): boolean {
  return held !== null && held.chatId === next.chatId && next.seq < held.seq && next.ts <= held.ts;
}

function redacted(value: string): string {
  return value.length <= 50 ? JSON.stringify(value) : `<${value.length} chars>`;
}

export function mountChat({ root, sendToBackend, log }: PanelDeps): Panel {
  let chatId: string | null = null;
  let snapshot: (Snapshot & { readonly localToggles?: LocalToggles }) | null = null;
  let definitions: Definitions | null = null;
  let failure: Failure | null = null;

  const toggles = createTogglesView({
    set(key, value) {
      if (chatId === null) return;
      log.info(`toggles: set chat=${chatId} key=${key} value=${redacted(value)}`);
      sendToBackend({ type: 'set_toggle', chatId, key, value });
    },
    setLocal(enabled) {
      if (chatId === null) return;
      log.info(`toggles: local chat=${chatId} enabled=${enabled}`);
      sendToBackend({ type: 'set_local_toggles', chatId, enabled });
    },
    unpin(key) {
      if (chatId === null) return;
      log.info(`toggles: unpin chat=${chatId} key=${key}`);
      sendToBackend({ type: 'remove_local_toggle', chatId, key });
    },
    onFailure: showFailure,
  });
  const variables = createVariablesView({
    log,
    set(key, value) {
      if (chatId === null) return;
      log.info(`variables: set chat=${chatId} key=${key} len=${value.length}`);
      sendToBackend({ type: 'set_variable', chatId, scope: 'local', key, value });
    },
    remove(key) {
      if (chatId === null) return;
      log.info(`variables: delete chat=${chatId} key=${key}`);
      sendToBackend({ type: 'delete_variable', chatId, scope: 'local', key });
    },
    refresh() {
      if (chatId !== null) sendToBackend({ type: 'request_variables_snapshot', chatId });
    },
    onFailure: showFailure,
  });

  const pills = segments<ViewId>('pills', 'Chat state', [
    { id: 'toggles', label: 'Toggles', icon: 'toggle', title: 'Options that modules and the character offer.' },
    { id: 'variables', label: 'Variables', icon: 'variable', title: 'Values the character keeps for this chat.' },
  ], show);
  const views: Record<ViewId, HTMLElement> = { toggles: toggles.root, variables: variables.root };
  for (const id of ['toggles', 'variables'] as const) {
    const tab = pills.button(id);
    tab.id = `lumirealm-chat-tab-${id}`;
    views[id].id = `lumirealm-chat-${id}`;
    views[id].setAttribute('role', 'tabpanel');
    views[id].setAttribute('aria-labelledby', tab.id);
    tab.setAttribute('aria-controls', views[id].id);
  }
  const failures = el('div');
  // Kept apart from unsaved changes, because that message can hold the only copy of what the user entered.
  const loadFailures = { toggles: el('div'), variables: el('div') };
  const content = el('div', 'lr-stack', pills.root, failures, loadFailures.toggles, loadFailures.variables, toggles.root, variables.root);
  const noChat = emptyState('chat', 'No LumiRealm chat open', 'Open a chat with a character from your LumiRealm library. Its toggles and variables appear here.');
  root.append(noChat, content);

  function show(id: ViewId): void {
    pills.select(id);
    toggles.root.hidden = id !== 'toggles';
    variables.root.hidden = id !== 'variables';
  }

  function clearFailure(): void {
    failure = null;
    failures.replaceChildren();
    failures.hidden = true;
  }

  function showFailure(next: Failure): void {
    log.warn(`chat: ${next.title}`);
    failure = next;
    failures.replaceChildren(notice(next.body, { tone: 'bad', title: next.title, onDismiss: clearFailure }));
    failures.hidden = false;
  }

  function setLoadFailure(what: ViewId, message: string | null): void {
    const slot = loadFailures[what];
    slot.hidden = message === null;
    slot.replaceChildren(...(message === null ? [] : [notice(message, {
      tone: 'bad', title: `Could not load the ${what}`,
      actions: [button('Try again', () => { setLoadFailure(what, null); requestState(); }, { small: true, icon: 'refresh' })],
    })]));
  }

  function clearFailures(): void {
    clearFailure();
    setLoadFailure('toggles', null);
    setLoadFailure('variables', null);
  }

  function requestState(): void {
    if (chatId === null) return;
    sendToBackend({ type: 'request_toggle_definitions', chatId });
    sendToBackend({ type: 'request_variables_snapshot', chatId });
  }

  function showChat(): void {
    noChat.hidden = chatId !== null;
    content.hidden = chatId === null;
  }

  function applyDefinitions(): void {
    toggles.setDefinitions(definitions);
    pills.setCount('toggles', definitions?.toggles.filter(isInteractive).length ?? null);
  }

  function applySnapshot(): void {
    if (snapshot) toggles.setValues(snapshot.scopes.global, snapshot.localToggles);
    variables.setSnapshot(snapshot);
    pills.setCount('variables', snapshot ? Object.keys(snapshot.scopes.local).length : null);
  }

  /** With no chat open, the last push is kept so that opening its chat shows it at once. */
  function accepts(held: Stamp | null, next: Stamp): boolean {
    return (chatId === null || next.chatId === chatId) && !isOutdated(held, next);
  }

  clearFailures();
  show('toggles');
  showChat();

  return {
    setActiveChatId(next) {
      if (next === chatId) return;
      chatId = next;
      if (definitions?.chatId !== next) definitions = null;
      if (snapshot?.chatId !== next) snapshot = null;
      clearFailures();
      toggles.reset();
      variables.reset();
      applyDefinitions();
      applySnapshot();
      showChat();
      requestState();
    },
    onReconnect() {
      toggles.resend();
      variables.resend();
      requestState();
    },
    handleBackendMessage(msg: BackendToFrontend) {
      if (msg.type === 'set_toggle_definitions') {
        if (!accepts(definitions, msg)) return;
        definitions = msg;
        setLoadFailure('toggles', null);
        if (chatId !== null) applyDefinitions();
      } else if (msg.type === 'set_variables') {
        if (!accepts(snapshot, msg)) return;
        const { seq, scopes, defaults, defaultsCardSide = defaults, characterId = null, ts, localToggles } = msg;
        snapshot = { chatId: msg.chatId, seq, scopes, defaults, defaultsCardSide, characterId, ts, ...(localToggles ? { localToggles } : {}) };
        setLoadFailure('variables', null);
        if (chatId === null) return;
        applySnapshot();
        if (failure?.resolved()) clearFailure();
      } else if (msg.type === 'toggle_preferences_changed') {
        // The writing chat gets its own push, and every other chat has to ask.
        if (chatId !== null && msg.chatId !== chatId) sendToBackend({ type: 'request_variables_snapshot', chatId });
      } else if (msg.type === 'error') {
        if (errorOwner(msg) !== 'chat' || (msg.chatId && msg.chatId !== chatId)) return;
        if (msg.request === 'request_toggle_definitions') { setLoadFailure('toggles', errorText(msg)); return; }
        if (msg.request === 'request_variables_snapshot') {
          variables.stopRefreshing();
          setLoadFailure('variables', errorText(msg));
          return;
        }
        const variable = msg.request === 'set_variable' || msg.request === 'delete_variable';
        if (variable ? variables.handleError(msg.message) : toggles.handleError(errorText(msg))) log.warn(`chat: ${msg.message}`);
      }
    },
    destroy() {
      toggles.destroy();
      variables.destroy();
      root.replaceChildren();
    },
  };
}
