import { button, el, group, switchField } from '../kit/elements.js';
import { createSearchableSelect } from '../searchable-select.js';
import { DEFAULT_LOG_LEVEL, isLogThreshold, logStore, type LogThreshold } from '../../log/store.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import type { BackendToFrontend, FrontendToBackend } from '../../types/messages.js';
import { pickerField, plural } from './controls.js';
import { createPendingState } from './pending.js';
import type { SettingsStore } from './store.js';

const POLL_MS = 1000;
const MESSAGE_MS = 6000;

const LEVELS: readonly { value: LogThreshold; label: string; secondary: string }[] = [
  { value: 'silent', label: 'Silent', secondary: 'Drop everything, including errors. Same as logging off but the master switch stays on.' },
  { value: 'error', label: 'Error', secondary: 'Errors only.' },
  { value: 'warn', label: 'Warn', secondary: 'Errors + warnings.' },
  { value: 'info', label: 'Info (default)', secondary: 'Lifecycle events: chat open/close, import phases, generation start/end, button clicks.' },
  { value: 'debug', label: 'Debug', secondary: 'Per-call internals: resolveReadonly, ensureActiveCardForChat, refreshBgHtml, macroInterceptor enter/exit.' },
  { value: 'trace', label: 'Trace', secondary: 'Everything: WS frame traffic, [macro-tap], per-Lua-call ctx, periodic summaries. Very noisy.' },
];

interface LogSettings {
  readonly enabled: boolean;
  readonly includeChatData: boolean;
  readonly level: LogThreshold;
}

export interface DiagnosticsHandle {
  readonly root: HTMLElement;
  sync(): void;
  handleBackendMessage(msg: BackendToFrontend): void;
  /** Sends a lost change again and asks for the current state. */
  onReconnect(): void;
  destroy(): void;
}

interface DiagnosticsDeps {
  readonly store: SettingsStore;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
}

function isShown(node: HTMLElement): boolean {
  return typeof node.checkVisibility === 'function' ? node.checkVisibility() : node.isConnected && !node.closest('[hidden]');
}

export function mountDiagnostics({ store, sendToBackend, log }: DiagnosticsDeps): DiagnosticsHandle {
  let backend = { events: 0, bytes: 0 };
  let messageTimer: ReturnType<typeof setTimeout> | undefined;
  const state = createPendingState<LogSettings>(render);

  const enable = switchField('Enable logging', 'Captures events for a bug report.', false, checked => {
    const { events } = totals();
    if (!checked && events > 0 && !confirm(`Turn logging off? This deletes ${plural(events, 'captured event')}. Use Download first if you still need ${events === 1 ? 'it' : 'them'}.`)) {
      enable.input.checked = true;
      return;
    }
    change({ enabled: checked });
  });
  const chatData = switchField('Include chat data', 'Off: message content and page HTML are redacted. The page address and its stylesheets are still included. On: everything is captured as is.', false, checked => change({ includeChatData: checked }));
  const level = createSearchableSelect({
    items: LEVELS, value: DEFAULT_LOG_LEVEL, searchPlaceholder: 'Search levels…', emptyMessage: 'No matches',
    onChange: value => { if (isLogThreshold(value)) change({ level: value }); },
  });
  const counts = el('p', 'lr-muted', 'Loading state…');
  const message = el('p', 'lr-log-message');
  message.setAttribute('role', 'status');
  const downloadButton = button('Download', download, { icon: 'download', title: 'Save the log file and turn logging off.' });
  const clearButton = button('Clear', clear, { variant: 'quiet', title: 'Delete captured events. Logging stays on.' });
  const logging = group('Logging', 'Turn this on, repeat the problem, then download the log. Downloading turns logging off.',
    enable.root, chatData.root, pickerField('Verbosity', 'Each level includes the ones above it.', level),
    counts, el('div', 'lr-actions', downloadButton, clearButton), message);

  const requests = switchField('Capture requests', 'What is sent to the auxiliary model and submodel.', false, checked => capture({ auxDebugCaptureRequest: checked }));
  const responses = switchField('Capture responses', 'What they answer, including errors.', false, checked => capture({ auxDebugCaptureResponse: checked }));
  const captures = group('Model captures', 'Shows auxiliary model and submodel calls in a panel in the corner of the page.', requests.root, responses.root);

  const root = el('div', 'lr-stack lr-columns', logging, captures);

  // The worker and the page keep separate buffers that only meet in the download.
  function totals(): { events: number; bytes: number } {
    const local = logStore.getState();
    return { events: backend.events + local.eventCount, bytes: backend.bytes + local.bufferBytes };
  }

  function render(): void {
    const current = state.get();
    for (const control of [enable.input, chatData.input, downloadButton, clearButton]) control.disabled = !current;
    level.setDisabled(!current);
    if (!current) return;
    if (state.isRejected()) {
      state.clearRejected();
      say('The last logging change was not saved. Try again.');
    }
    enable.input.checked = current.enabled;
    chatData.input.checked = current.includeChatData;
    chatData.input.disabled = !current.enabled;
    if (level.getValue() !== current.level) level.setValue(current.level);
    const { events, bytes } = totals();
    counts.textContent = `${current.enabled ? 'Logging is on.' : 'Logging is off.'} ${plural(events, 'event')}, ${(bytes / 1024).toFixed(1)} KB.`;
  }

  function change(patch: Partial<LogSettings>): void {
    state.edit(patch);
    const next = state.get();
    if (!next) return;
    log.info(`settings: logging enabled=${next.enabled} includeChatData=${next.includeChatData} level=${next.level}`);
    sendToBackend({ type: 'log_set_state', ...next });
  }

  function capture(patch: { auxDebugCaptureRequest: boolean } | { auxDebugCaptureResponse: boolean }): void {
    log.info(`settings: save ${JSON.stringify(patch)}`);
    store.save(patch);
  }

  function say(text: string): void {
    clearTimeout(messageTimer);
    message.textContent = text;
    messageTimer = setTimeout(() => { message.textContent = ''; }, MESSAGE_MS);
  }

  function download(): void {
    if (!state.get()?.enabled && totals().events === 0) {
      say('Nothing to download. Enable logging first.');
      return;
    }
    log.info('settings: log export requested');
    say('Preparing download…');
    sendToBackend({ type: 'log_request_export' });
  }

  function clear(): void {
    log.info('settings: log clear requested');
    sendToBackend({ type: 'log_clear' });
    logStore.clear();
    render();
  }

  render();
  const poll = setInterval(() => {
    if (!isShown(root)) return;
    if (state.get()?.enabled) sendToBackend({ type: 'log_request_state' });
    else render();
  }, POLL_MS);

  return {
    root,
    sync() {
      const settings = store.get();
      for (const { input } of [requests, responses]) input.disabled = !settings;
      if (!settings) return;
      requests.input.checked = settings.auxDebugCaptureRequest;
      responses.input.checked = settings.auxDebugCaptureResponse;
    },
    handleBackendMessage(msg) {
      if (msg.type === 'log_export_pushed') say('Log downloaded. Logging is off.');
      if (msg.type !== 'log_state_pushed') return;
      backend = { events: msg.eventCount, bytes: msg.bufferBytes };
      state.receive({
        enabled: msg.enabled, includeChatData: msg.includeChatData,
        level: isLogThreshold(msg.level) ? msg.level : state.get()?.level ?? DEFAULT_LOG_LEVEL,
      });
    },
    onReconnect() {
      if (state.renew()) sendToBackend({ type: 'log_set_state', ...state.get()! });
      sendToBackend({ type: 'log_request_state' });
    },
    destroy() {
      clearInterval(poll);
      clearTimeout(messageTimer);
      level.destroy();
    },
  };
}
