import { iconButton } from './kit/elements.js';
import { showToast } from './kit/toast.js';
import type { BackendToFrontend, FrontendToBackend } from '../types/messages.js';
import { retryFailedTranslations } from './translate-orchestrator.js';
import { canUseFallback, isTranslationAvailable, isUsingFallback, subscribeFallbackDisabled } from './browser-translator.js';

export interface TranslateToggleHandle {
  handleBackendMessage(msg: BackendToFrontend): void;
  destroy(): void;
}

export interface SetupTranslateToggleOpts {
  readonly mountTarget: HTMLElement;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: { info(s: string): void; warn(s: string): void; error(s: string, ...rest: unknown[]): void };
}

let lastTranslateEnabled = true;
const subscribers = new Set<(enabled: boolean) => void>();

export function getTranslateEnabled(): boolean {
  return lastTranslateEnabled;
}

export function subscribeTranslateEnabled(cb: (enabled: boolean) => void): () => void {
  subscribers.add(cb);
  return () => subscribers.delete(cb);
}

export function setupTranslateToggle(opts: SetupTranslateToggleOpts): TranslateToggleHandle {
  const btn = iconButton('translate', 'Translate names', () => {
    if (!apiAvailable) return;
    applyEnabled(!enabled, 'click');
    opts.sendToBackend({ type: 'update_settings', patch: { translateEnabled: enabled } });
  });
  let enabled = lastTranslateEnabled;
  let apiAvailable = isTranslationAvailable();

  function paint(): void {
    btn.setAttribute('aria-pressed', String(enabled && apiAvailable));
    btn.disabled = !apiAvailable;
    btn.title = !apiAvailable ? 'Translation is unavailable. Blame Google Translate.'
      : enabled ? `Translating names to English ${translatedBy()}. Click to show original names.`
        : `Showing original names. Click to translate them to English ${translatedBy()}.`;
  }

  function translatedBy(): string {
    if (isUsingFallback()) return 'with Google Translate';
    return canUseFallback() ? 'in your browser, or with Google Translate for languages it does not have' : 'in your browser only';
  }

  // Idempotent state-update path used by both click and settings_pushed.
  function applyEnabled(requested: boolean, source: 'click' | 'settings_pushed' | 'fallback'): void {
    const next = requested && apiAvailable;
    if (next === enabled && next === lastTranslateEnabled) return;
    enabled = next;
    lastTranslateEnabled = next;
    paint();
    if (next) retryFailedTranslations();
    opts.log.info(`translate-toggle: -> ${enabled ? 'on' : 'off'} (via ${source})`);
    for (const cb of subscribers) {
      try { cb(next); } catch (err) { opts.log.error('translate-toggle: subscriber threw', err); }
    }
  }

  if (!apiAvailable) applyEnabled(false, 'fallback');
  paint();
  opts.mountTarget.appendChild(btn);

  const unsubscribeFallback = subscribeFallbackDisabled((reason) => {
    apiAvailable = isTranslationAvailable();
    opts.log.warn(`translate-toggle: fallback disabled (${reason})`);
    if (apiAvailable) {
      paint();
      showToast('Google Translate is rate-limited. Only languages your browser can translate are shown in English.');
      return;
    }
    applyEnabled(false, 'fallback');
    paint();
    showToast('Translation rate-limited. Translator turned off.');
  });

  // settings_pushed is source of truth on boot.
  opts.sendToBackend({ type: 'request_settings' });

  function handleBackendMessage(msg: BackendToFrontend): void {
    if (msg.type !== 'settings_pushed') return;
    const settings = msg.settings as { translateEnabled?: unknown };
    if (!('translateEnabled' in settings)) return;
    applyEnabled(settings.translateEnabled === true, 'settings_pushed');
  }

  function destroy(): void {
    unsubscribeFallback();
    btn.remove();
  }

  return { handleBackendMessage, destroy };
}
