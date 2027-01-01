import type { BackendToFrontend } from '../types/messages.js';
import type { FrontendLogger } from '../log/frontend-log.js';
import { badge, button, disclosure, el, iconButton, rowCopy, setButtonLabel, type Tone } from './kit/elements.js';

const MAX_ENTRIES = 50;
const COPY_FEEDBACK_MS = 1200;
const KIND_TONES: Readonly<Record<Capture['kind'], Tone>> = { request: 'accent', response: 'good', error: 'bad' };

type Capture = Extract<BackendToFrontend, { type: 'aux_debug_capture' }>;

export interface AuxDebugHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    try { return String(value); } catch { return '<unserialisable>'; }
  }
}

function metaLine(msg: Capture, channel: string): string {
  const time = new Date(msg.ts);
  const clock = [time.getHours(), time.getMinutes(), time.getSeconds()].map(part => String(part).padStart(2, '0')).join(':');
  const short = (id: string | null, none: string): string => id ? `${id.slice(0, 8)}…` : none;
  return `${clock} · ${channel} · conn=${short(msg.auxConnectionId, '<default>')} · model=${msg.auxModelOverride ?? '<connection>'} · chat=${short(msg.chatId, '<no-chat>')}`;
}

export function createAuxDebugPanel(log: FrontendLogger): AuxDebugHandle {
  log.info('aux-debug: creating panel');
  const entries: HTMLElement[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let unread = 0;
  let open = false;

  const count = badge('', 'accent');
  const launcher = button('Model captures', () => setOpen(!open), { icon: 'activity', title: 'Open the model capture panel.' });
  launcher.classList.add('lr-capture-launcher');
  launcher.append(count);
  const clearButton = button('Clear', clear, { variant: 'quiet', small: true, title: 'Drop captured entries.' });
  const title = el('h3', '', 'Model captures');
  title.id = 'lumirealm-capture-title';
  const empty = el('p', 'lr-muted lr-capture-empty', 'No captures. Turn them on in LumiRealm settings, under Diagnostics.');
  const list = el('div', 'lr-capture-list', empty);
  const panel = el('div', 'lr-capture-panel',
    el('header', 'lr-capture-head', title, clearButton, iconButton('close', 'Close the panel', () => setOpen(false))), list);
  panel.id = 'lumirealm-capture-panel';
  panel.tabIndex = -1;
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-labelledby', title.id);
  launcher.setAttribute('aria-controls', panel.id);
  const host = el('div', 'lr-surface lr-capture', panel, launcher);
  document.body.append(host);

  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
  });

  function render(): void {
    host.hidden = entries.length === 0 && !open;
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    count.hidden = unread === 0;
    count.textContent = String(unread);
    launcher.setAttribute('aria-label', unread ? `Model captures, ${unread} unread` : 'Model captures');
    empty.hidden = entries.length > 0;
    clearButton.disabled = entries.length === 0;
  }

  function setOpen(next: boolean): void {
    const hadFocus = panel.contains(document.activeElement);
    open = next;
    if (open) unread = 0;
    render();
    if (open) panel.focus({ preventScroll: true });
    else if (hadFocus && !host.hidden) launcher.focus({ preventScroll: true });
  }

  function clear(): void {
    for (const entry of entries.splice(0)) entry.remove();
    unread = 0;
    render();
    panel.focus({ preventScroll: true });
    log.info('aux-debug: cleared');
  }

  function buildEntry(msg: Capture): HTMLElement {
    const channel = msg.channel ?? 'aux';
    const json = formatJson(msg.payload);
    const block = disclosure([
      rowCopy(el('span', 'lr-capture-tags',
        badge(msg.kind, KIND_TONES[msg.kind]),
        badge(channel, 'neutral', channel === 'submodel' ? "V2 runLLM(model='submodel') call" : 'Aux model (axLLMMain / LLMMain) call'),
        el('span', 'lr-muted', msg.elapsedMs === null ? '-' : `${msg.elapsedMs}ms`)), metaLine(msg, channel)),
    ], { onToggle(shown) { if (shown && !code.textContent) code.textContent = json; } });
    const code = el('pre', 'lr-code');
    code.tabIndex = 0;
    block.body.append(code);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const copy = button('Copy', () => {
      void copyText(json).then(copied => {
        if (!host.isConnected) return;
        if (!copied) log.warn('aux-debug: copy failed');
        setButtonLabel(copy, copied ? 'Copied!' : 'Failed');
        if (timer) { clearTimeout(timer); timers.delete(timer); }
        timer = setTimeout(() => { timers.delete(timer!); setButtonLabel(copy, 'Copy'); }, COPY_FEEDBACK_MS);
        timers.add(timer);
      });
    }, { variant: 'quiet', small: true });
    return el('div', 'lr-capture-entry', block.root, copy);
  }

  render();
  log.info('aux-debug: ready');

  return {
    handleBackendMessage(msg) {
      if (msg.type !== 'aux_debug_capture') return;
      log.info(`aux-debug: capture id=${msg.id} channel=${msg.channel ?? 'aux'} kind=${msg.kind} chatId=${msg.chatId ?? '<none>'} elapsed=${msg.elapsedMs ?? '-'}ms`);
      const entry = buildEntry(msg);
      list.prepend(entry);
      entries.push(entry);
      if (entries.length > MAX_ENTRIES) entries.shift()!.remove();
      if (!open) unread++;
      render();
    },
    destroy() {
      log.info('aux-debug: destroy');
      for (const timer of timers) clearTimeout(timer);
      entries.length = 0;
      host.remove();
    },
  };
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* The legacy path below still works without clipboard permission. */ }
  const focused = document.activeElement as HTMLElement | null;
  const area = el('textarea', 'lr-capture-copy', text);
  area.value = text;
  document.body.append(area);
  area.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    area.remove();
    focused?.focus({ preventScroll: true });
  }
}
