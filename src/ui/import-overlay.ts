import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';
import { startTask, finishTask } from './busy.js';
import { button, el, iconButton, setButtonLabel } from './kit/elements.js';
import { icon } from './kit/icons.js';
import { visibleTimeout } from './visible-timeout.js';

export interface ImportOverlayLog {
  info(msg: string, ...rest: unknown[]): void;
  warn(msg: string, ...rest: unknown[]): void;
}

export interface ImportOverlayHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  notifyImportStart(
    label: string,
    source: 'realm' | 'drawer' | 'module',
    onCancel?: () => boolean | void,
    totalBytes?: number,
  ): boolean;
  notifyImportError(message: string): void;
  /** Reaching the total means the server has the whole file, so the local cancel no longer applies. */
  setUploadProgress(sent: number, total: number): void;
  /** From here on the running import ignores progress with another id. */
  setImportId(importId: string): void;
  destroy(): void;
}

type OperationMessage = Extract<BackendToFrontend, { type: 'operation_progress' }>;
type Tone = 'busy' | 'good' | 'warn' | 'bad';

const PHASE_LABEL: Record<string, string> = {
  decoding: 'Decoding',
  translating: 'Translating',
  awaiting_consent: 'Awaiting consent',
  creating_character: 'Creating character',
  uploading_assets: 'Uploading assets',
  saving_payload: 'Saving',
  done: 'Done',
  error: 'Error',
};
const PLACEHOLDER_NAME = /^realm-[0-9a-f-]+\.[a-z0-9]+$/i;
const AUTO_HIDE_DELAY_MS = 1200;
const SILENCE_MS = 60_000;

export function setupImportOverlay(
  log: ImportOverlayLog,
  sendToBackend: (msg: FrontendToBackend) => void,
): ImportOverlayHandle {
  const state = el('span', 'lr-progress-state');
  const title = el('strong', 'lr-progress-title');
  const toggle = iconButton('down', 'Minimize', () => setMinimized(toggle.getAttribute('aria-expanded') === 'true'), 'lr-progress-toggle');
  const phase = el('span', 'lr-progress-phase');
  const percent = el('span', 'lr-muted lr-progress-percent');
  const message = el('p', 'lr-muted lr-progress-message');
  const consentText = el('p', 'lr-progress-consent-text');
  const decline = button('', () => answerConsent(false));
  const grant = button('', () => answerConsent(true), { variant: 'primary' });
  const consent = el('div', 'lr-progress-consent', consentText, el('div', 'lr-actions lr-actions-end', decline, grant));
  const fill = el('i');
  const bar = el('div', 'lr-progress', fill);
  const cancel = button('Cancel', onCancelClick, { small: true });
  const dismiss = button('Dismiss', onDismissClick, { small: true });
  const actions = el('div', 'lr-actions lr-actions-end lr-progress-actions', cancel, dismiss);
  const root = el('div', 'lr-surface lr-progress-card',
    el('div', 'lr-progress-head', state, title, toggle),
    el('div', 'lr-progress-line', phase, percent), message, consent, bar, actions);

  root.hidden = true;
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'Operation progress');
  root.setAttribute('aria-live', 'polite');
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', 'Progress');
  bar.setAttribute('aria-valuemin', '0');
  bar.setAttribute('aria-valuemax', '100');
  percent.setAttribute('aria-hidden', 'true');
  toggle.setAttribute('aria-expanded', 'true');
  document.body.append(root);

  let visible = false;
  let importing = false;
  let uploading = false;
  let importId: string | null = null;
  let failed = false;
  let backendStarted = false;
  let label = '';
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let stopWaiting = (): void => {};
  let consentId: string | null = null;
  let pendingCancel: (() => boolean | void) | null = null;
  let operation: OperationMessage | null = null;
  const queue = new Map<string, OperationMessage>();

  function setMinimized(minimized: boolean): void {
    root.toggleAttribute('data-minimized', minimized);
    toggle.setAttribute('aria-expanded', String(!minimized));
    toggle.title = minimized ? 'Expand' : 'Minimize';
    toggle.setAttribute('aria-label', toggle.title);
  }

  function setTitle(text: string): void {
    title.textContent = text;
    title.title = text;
  }

  function setTone(tone: Tone): void {
    root.dataset['tone'] = tone;
    state.replaceChildren(...(tone === 'busy' ? [] : [icon(tone === 'good' ? 'check' : 'warning')]));
    state.classList.toggle('lr-busy', tone === 'busy');
  }

  function setText(phaseText: string, messageText: string): void {
    phase.textContent = phaseText;
    message.removeAttribute('aria-live');
    message.textContent = messageText;
  }

  function setFraction(fraction: number | null): void {
    bar.toggleAttribute('data-indeterminate', fraction === null);
    if (fraction === null) {
      bar.removeAttribute('aria-valuenow');
      fill.style.width = '';
      percent.textContent = '';
      return;
    }
    const value = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
    bar.setAttribute('aria-valuenow', String(value));
    fill.style.width = `${value}%`;
    percent.textContent = `${value}%`;
  }

  function clearConsent(): void {
    consentId = null;
    consent.hidden = true;
  }

  function dropCancel(): void {
    pendingCancel = null;
    cancel.hidden = true;
  }

  function open(): void {
    clearTimeout(hideTimer);
    visible = true;
    failed = false;
    backendStarted = false;
    clearConsent();
    dismiss.hidden = true;
    cancel.hidden = true;
    setTone('busy');
    root.hidden = false;
  }

  function openImport(name: string): void {
    // An operation the import covers up comes back once the import is gone.
    if (operation && operation.phase !== 'done') queue.set(operation.operationId, operation);
    operation = null;
    label = name;
    open();
    setTitle(`Importing ${label}`);
    setText('Starting', 'Preparing import…');
    setFraction(null);
    log.info(`import-overlay: show label=${label}`);
  }

  /** A lost request or reply would otherwise hold the lock until a reload. */
  function waitForServer(): void {
    stopWaiting();
    if (!importing) return;
    stopWaiting = visibleTimeout(() => {
      log.warn(`import-overlay: no answer from the server for ${SILENCE_MS} ms label=${label}`);
      setMinimized(false);
      setTone('warn');
      setText('No answer', 'The server has not answered. The import may still finish. Dismiss this to stop waiting.');
      dismiss.hidden = false;
    }, SILENCE_MS);
  }

  function endImport(): void {
    stopWaiting();
    importing = false;
    uploading = false;
    clearConsent();
    dropCancel();
    finishTask('import');
  }

  function succeed(phaseText: string, messageText: string, fraction = 1): void {
    setTone('good');
    setText(phaseText, messageText);
    setFraction(fraction);
    dismiss.hidden = true;
    hideTimer = setTimeout(hide, AUTO_HIDE_DELAY_MS);
  }

  function fail(text: string): void {
    failed = true;
    setMinimized(false);
    setTone('bad');
    setText('Error', text);
    setFraction(1);
    dismiss.hidden = false;
  }

  function hide(): void {
    clearTimeout(hideTimer);
    visible = false;
    failed = false;
    operation = null;
    clearConsent();
    root.hidden = true;
    log.info('import-overlay: hidden');
    const next = queue.values().next().value;
    if (next) applyOperation(next);
  }

  function onDismissClick(): void {
    if (importing) endImport();
    hide();
  }

  function onCancelClick(): void {
    const callback = pendingCancel;
    dropCancel();
    uploading = false;
    try {
      if (callback?.() === true) {
        clearConsent();
        setText('Cancelling', 'Waiting for the current batch and removing temporary assets…');
        setFraction(null);
        waitForServer();
        return;
      }
    } catch (err) {
      log.warn('import-overlay: cancel callback threw', err);
    }
    endImport();
    hide();
  }

  function isForeign(id: string | undefined): boolean {
    return importing && importId !== null && id !== undefined && id !== importId;
  }

  function onImportProgress(msg: Extract<BackendToFrontend, { type: 'import_progress' }>): void {
    // The server cannot know a file that is still being sent, so this reports an import from another tab.
    if (uploading || isForeign(msg.importId)) return;
    const terminal = msg.phase === 'done' || msg.phase === 'error';
    if (!visible && terminal) return;
    if (!visible || (!terminal && (failed || operation))) openImport(label || 'character');
    clearTimeout(hideTimer);
    backendStarted = true;
    if (msg.phase === 'done') {
      endImport();
      if (msg.cancelled) succeed('Cancelled', 'Import cancelled', 0);
      else succeed('Done', msg.message);
      return;
    }
    if (msg.phase === 'error') {
      endImport();
      fail(msg.error ?? msg.message);
      return;
    }
    if (msg.phase === 'saving_payload') dropCancel();
    cancel.hidden = !pendingCancel || msg.cancellable !== true;
    dismiss.hidden = true;
    if (!consentId) waitForServer();
    setTone('busy');
    setText(PHASE_LABEL[msg.phase] ?? msg.phase, msg.error ?? msg.message);
    setFraction(msg.fraction);
  }

  function applyOperation(msg: OperationMessage): void {
    clearTimeout(hideTimer);
    queue.delete(msg.operationId);
    if (!visible || operation?.operationId !== msg.operationId || msg.phase === 'started') {
      dropCancel();
      open();
    }
    operation = msg;
    setTitle(msg.title);
    if (msg.phase === 'done') {
      finishTask(msg.operationId);
      succeed('Done', msg.message);
    } else if (msg.phase === 'error') {
      finishTask(msg.operationId);
      fail(msg.error || msg.message || 'Operation failed');
    } else {
      setText(msg.phase === 'started' ? 'Starting' : 'Working', msg.message);
      setFraction(msg.fraction);
    }
  }

  function onOperation(msg: OperationMessage): void {
    const covered = visible && (failed || operation !== null) && operation?.operationId !== msg.operationId;
    if (!importing && !consentId && !covered) { applyOperation(msg); return; }
    queue.set(msg.operationId, msg);
    if (msg.phase === 'done' || msg.phase === 'error') finishTask(msg.operationId);
  }

  function showConsent(prompt: Extract<BackendToFrontend, { type: 'consent_prompt' }>): void {
    if (!visible || failed || operation) openImport(label || 'character');
    clearTimeout(hideTimer);
    stopWaiting();
    dismiss.hidden = true;
    consentId = prompt.requestId;
    setMinimized(false);
    setTone('warn');
    setTitle(prompt.title);
    setText('Awaiting consent', '');
    setFraction(null);
    consentText.textContent = prompt.message;
    setButtonLabel(grant, prompt.confirmLabel);
    setButtonLabel(decline, prompt.cancelLabel);
    consent.hidden = false;
    log.info(`import-overlay: consent prompt requestId=${prompt.requestId}`);
  }

  function answerConsent(confirmed: boolean): void {
    if (!consentId) return;
    const requestId = consentId;
    clearConsent();
    setTone('busy');
    setTitle(`Importing ${label}`);
    setText(confirmed ? 'Access granted' : 'Access declined', 'Waiting for the server…');
    log.info(`import-overlay: consent response requestId=${requestId} confirmed=${confirmed}`);
    sendToBackend({ type: 'consent_response', requestId, confirmed });
    // Re-translating an installed card also asks for consent, and no import progress follows that.
    if (!importing) hide();
    else if (!uploading) waitForServer();
  }

  return {
    handleBackendMessage(msg) {
      switch (msg.type) {
        case 'realm_download_started': {
          if (uploading || isForeign(msg.requestId)) break;
          if (!msg.ok) {
            if (visible && !operation) { endImport(); fail(msg.error ?? 'Download failed'); }
            break;
          }
          const name = msg.fileName && !PLACEHOLDER_NAME.test(msg.fileName) ? msg.fileName : label || 'character';
          if (!visible || failed || operation) openImport(name);
          label = name;
          setTitle(`Importing ${name}`);
          break;
        }
        case 'import_progress': onImportProgress(msg); break;
        case 'consent_prompt': showConsent(msg); break;
        case 'operation_progress': onOperation(msg); break;
        case 'rasterize_svgs':
          if (!visible || failed || operation || uploading) break;
          waitForServer();
          setText('Rasterizing SVGs', `Rasterizing ${msg.svgs.length} SVG${msg.svgs.length === 1 ? '' : 's'}…`);
          setFraction(null);
          break;
      }
    },
    notifyImportStart(name, source, onCancel, totalBytes) {
      if (!startTask({ id: 'import', kind: 'import', label: name })) return false;
      log.info(`import-overlay: start label=${name} source=${source} cancellable=${!!onCancel} totalBytes=${totalBytes ?? '?'}`);
      importing = true;
      importId = null;
      uploading = totalBytes !== undefined;
      openImport(name);
      pendingCancel = onCancel ?? null;
      cancel.hidden = !pendingCancel;
      return true;
    },
    notifyImportError(text) {
      if (!importing) return;
      endImport();
      fail(text);
    },
    setUploadProgress(sent, total) {
      if (!importing || backendStarted) return;
      if (total > 0 && sent >= total) {
        uploading = false;
        cancel.hidden = true;
        waitForServer();
        setText('Uploaded', 'Waiting for the server to start…');
        setFraction(null);
        return;
      }
      phase.textContent = 'Uploading';
      message.setAttribute('aria-live', 'off');
      message.textContent = total > 0 ? `Sent ${formatBytes(sent)} of ${formatBytes(total)}…` : `Sent ${formatBytes(sent)}…`;
      setFraction(total > 0 ? sent / total : null);
    },
    setImportId(id) { importId = id; },
    destroy() {
      clearTimeout(hideTimer);
      stopWaiting();
      if (importing) {
        try { pendingCancel?.(); } catch (err) { log.warn('import-overlay: cancel callback threw', err); }
        finishTask('import');
      }
      if (operation) finishTask(operation.operationId);
      root.remove();
    },
  };
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}
