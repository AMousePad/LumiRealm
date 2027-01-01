import type { SpindleFrontendContext, SpindleInputBarActionHandle } from 'lumiverse-spindle-types';
import { risuShellSheet } from '../bghtml/island-styles.js';
import {
  isQuestionAnswered, parseMultipleValue, toggleMultipleValue, type CardOnboarding, type OnboardingQuestion,
} from '../core/onboarding.js';
import { renderOnboardingTemplate } from '../display/resolver.js';
import { getDisplaySnapshot, subscribeDisplaySnapshots, type DisplaySnapshot } from '../display/snapshot.js';
import type { FrontendLogger } from '../log/frontend-log.js';
import { createOnboardingCardView, type OnboardingCardView } from './onboarding-card-view.js';

const VAR_NAME = 'risu-change-var-name';
const VAR_VALUE = 'risu-change-var-value';
const VAR_MODE = 'risu-change-var-mode';
const ACTION = 'risu-onboarding-action';

const LANGUAGE = {
  onboarding: 'Onboarding',
  available: 'This character has an onboarding',
  availableDesc: 'Choose a few options to set up this chat.',
  skip: 'Skip',
  done: 'Done',
  requiredMissing: 'This question is required.',
};

const ICONS = {
  compass: '<path d="m16.24 7.76-1.804 5.411a2 2 0 0 1-1.265 1.265L7.76 16.24l1.804-5.411a2 2 0 0 1 1.265-1.265z"/><circle cx="12" cy="12" r="10"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
};

// Risu utilities used by its onboarding components that the bundled environment does not include.
const SHELL_CSS = `:host{font-family:var(--risu-font-family);font-size:1rem;line-height:1.5;text-align:start}
.bottom-4{bottom:1rem}.z-\\[60\\]{z-index:60}.max-w-\\[260px\\]{max-width:260px}.max-h-\\[160px\\]{max-height:160px}
.rounded-control{border-radius:.375rem}.text-bgcolor{color:var(--risu-theme-bgcolor)}.bg-textcolor{background-color:var(--risu-theme-textcolor)}
.bg-darkbg\\/90{background-color:color-mix(in oklab,var(--risu-theme-darkbg) 90%,transparent)}
.border-textcolor\\/40{border-color:color-mix(in oklab,var(--risu-theme-textcolor) 40%,transparent)}`;

const BUTTON = 'border text-textcolor rounded-control shadow-xs focus:outline-hidden focus:ring-2 transition-colors duration-200 px-2 py-1 text-sm';
const OUTLINED = 'bg-transparent hover:bg-darkbg focus:ring-selected border-darkborderc text-textcolor2';
const PRIMARY = 'bg-darkbutton hover:bg-selected focus:ring-selected border-darkborderc';

type FormControl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K, className: string, ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.append(...children);
  return node;
}

function iconSvg(name: keyof typeof ICONS, size: number, className = '', strokeWidth = 2): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" class="${className}">${ICONS[name]}</svg>`;
}

function icon(...args: Parameters<typeof iconSvg>): Node {
  const holder = document.createElement('template');
  holder.innerHTML = iconSvg(...args);
  return holder.content.firstChild!;
}

function button(className: string, onclick: () => void, ...children: (Node | string)[]): HTMLButtonElement {
  const node = el('button', className, ...children);
  node.type = 'button';
  node.addEventListener('click', onclick);
  return node;
}

function closeButton(size: number, className: string, onclick: () => void): HTMLButtonElement {
  const node = button(className, onclick, icon('x', size));
  node.setAttribute('aria-label', 'Close');
  return node;
}

function shell(): { host: HTMLElement; root: ShadowRoot } {
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [risuShellSheet()];
  const style = document.createElement('style');
  style.textContent = SHELL_CSS;
  root.appendChild(style);
  return { host, root };
}

function isFormControl(node: Element): node is FormControl {
  return node instanceof HTMLInputElement || node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement;
}

function readVar(snap: DisplaySnapshot | undefined, name: string): string | undefined {
  const value = snap?.vars.local[name] ?? snap?.scriptstateDefaults[name];
  return value === 'null' ? undefined : value;
}

interface Session {
  readonly chatId: string;
  close(): void;
}

export interface OnboardingHandle {
  refresh(): void;
  destroy(): void;
}

export function setupOnboarding(opts: {
  ctx: SpindleFrontendContext;
  log: FrontendLogger;
  stylesheets: () => readonly CSSStyleSheet[];
  save: (chatId: string, values: Record<string, string>, done: boolean) => Promise<void>;
}): OnboardingHandle {
  const { ctx, log, stylesheets } = opts;
  let session: Session | undefined;
  let action: SpindleInputBarActionHandle | undefined;
  let banner: HTMLElement | undefined;
  let floating: { host: HTMLElement; view?: OnboardingCardView; key: string } | undefined;
  let scheduled = false;
  let destroyed = false;

  function save(chatId: string, values: Record<string, string>, done = false): void {
    opts.save(chatId, values, done).catch((error: unknown) => {
      log.error('onboarding', error);
      window.alert(error instanceof Error ? error.message : String(error));
    });
  }

  function htmlBody(chatId: string, onboarding: CardOnboarding, scroller: HTMLElement,
    actions: { done(): void; skip(): void; close(): void; rendered(hasCloseAction: boolean): void }) {
    const view = createOnboardingCardView(ctx.dom, stylesheets, !onboarding.fullCustomHTML);
    const typed: Record<string, string> = {};
    const currentValue = (name: string): string | undefined =>
      Object.hasOwn(typed, name) ? typed[name] : readVar(getDisplaySnapshot(chatId), name);

    function commit(values: Record<string, string> = {}): void {
      const pending = { ...typed, ...values };
      for (const name of Object.keys(typed)) delete typed[name];
      if (Object.keys(pending).length) save(chatId, pending);
    }

    function sync(fillInputs: boolean): void {
      for (const node of Array.from(view.content.querySelectorAll(`[${VAR_NAME}]`))) {
        const name = node.getAttribute(VAR_NAME);
        if (!name) continue;
        const current = currentValue(name);
        if (isFormControl(node)) {
          if (!fillInputs || current === undefined) continue;
          if (node instanceof HTMLInputElement && (node.type === 'checkbox' || node.type === 'radio')) {
            node.checked = current === (node.getAttribute(VAR_VALUE) ?? (node.type === 'checkbox' ? '1' : node.value));
          } else node.value = current;
          continue;
        }
        const target = node.getAttribute(VAR_VALUE) ?? '';
        node.classList.toggle('selected', current !== undefined && (node.getAttribute(VAR_MODE) === 'toggle'
          ? parseMultipleValue(current).includes(target) : current === target));
      }
    }

    function render(): void {
      const snap = getDisplaySnapshot(chatId);
      if (!snap) return;
      const top = scroller.scrollTop;
      view.update(renderOnboardingTemplate(snap, onboarding.html));
      sync(true);
      scroller.scrollTop = top;
      actions.rendered(['done', 'close', 'skip'].some((value) => view.content.querySelector(`[${ACTION}="${value}"]`)));
    }

    // Typing stays local until the control changes, so each keystroke does not become a server write.
    function readControl(target: EventTarget | null): boolean {
      if (!(target instanceof Element) || !isFormControl(target)) return false;
      const name = target.getAttribute(VAR_NAME);
      if (!name) return false;
      const fixed = target.getAttribute(VAR_VALUE);
      if (target instanceof HTMLInputElement && target.type === 'checkbox') typed[name] = target.checked ? (fixed ?? '1') : '0';
      else if (target instanceof HTMLInputElement && target.type === 'radio') { if (target.checked) typed[name] = fixed ?? target.value; }
      else typed[name] = target.value;
      return true;
    }

    view.content.addEventListener('input', (event) => { if (readControl(event.target)) sync(false); });
    view.content.addEventListener('change', (event) => {
      if (!readControl(event.target)) return;
      commit();
      render();
    });
    view.content.addEventListener('click', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const choice = target?.closest(`[${VAR_NAME}]`);
      const requested = target?.closest(`[${ACTION}]`)?.getAttribute(ACTION)?.toLowerCase();
      const name = choice && !isFormControl(choice) ? choice.getAttribute(VAR_NAME) : null;
      if (choice && !isFormControl(choice)) event.preventDefault();
      if (choice && name) {
        const value = choice.getAttribute(VAR_VALUE) ?? '';
        commit({ [name]: choice.getAttribute(VAR_MODE) === 'toggle' ? toggleMultipleValue(currentValue(name), value) : value });
      }
      if (requested === 'done' || requested === 'skip' || requested === 'close') {
        event.preventDefault();
        actions[requested]();
      } else if (name) render();
    });
    return { view, render, commit };
  }

  function formBody(onboarding: CardOnboarding, questions: readonly OnboardingQuestion[], answers: Record<string, string>, body: HTMLElement) {
    const updates: (() => void)[] = [];
    let showErrors = false;
    const refreshForm = (): void => { for (const update of updates) update(); };
    if (onboarding.description) body.appendChild(el('p', 'text-sm text-textcolor/70 whitespace-pre-wrap', onboarding.description));

    for (const question of questions) {
      const { varName, type } = question;
      const title = el('h3', 'text-sm font-semibold text-textcolor/90', question.title || varName);
      if (question.required) title.append(' ', el('span', 'text-draculared', '*'));
      const heading = el('div', '', title);
      if (question.description) heading.appendChild(el('p', 'text-xs text-textcolor/50 mt-0.5 whitespace-pre-wrap', question.description));
      const section = el('section', 'flex flex-col gap-2', heading);

      if (type === 'text') {
        const input = el('input', 'risu-field border border-darkborderc peer focus:border-borderc rounded-control shadow-xs text-textcolor bg-transparent focus:ring-borderc focus:ring-2 focus:outline-hidden transition-colors duration-200 text-sm px-2 py-1 w-full');
        input.type = 'text';
        input.autocomplete = 'off';
        input.placeholder = question.placeholder;
        input.value = answers[varName] ?? '';
        input.addEventListener('input', () => { answers[varName] = input.value; refreshForm(); });
        section.appendChild(input);
      } else {
        const multiple = type === 'multiple';
        const list = el('div', 'flex flex-col gap-1.5');
        list.setAttribute('role', multiple ? 'group' : 'radiogroup');
        for (const option of question.options) {
          const value = option.value !== '' ? option.value : option.label;
          const mark = el('span', '');
          const choice = button('', () => {
            answers[varName] = multiple ? toggleMultipleValue(answers[varName], value) : value;
            refreshForm();
          }, mark, el('span', 'text-sm break-any', option.label || value));
          choice.setAttribute('role', multiple ? 'checkbox' : 'radio');
          updates.push(() => {
            const selected = multiple ? parseMultipleValue(answers[varName]).includes(value) : answers[varName] === value;
            choice.className = `flex items-center gap-3 w-full text-left px-3 py-2.5 rounded-md border transition-colors ${selected
              ? 'border-borderc bg-selected text-textcolor'
              : 'border-darkborderc bg-textcolor/5 text-textcolor/80 hover:bg-textcolor/10'}`;
            choice.setAttribute('aria-checked', String(selected));
            mark.className = `shrink-0 w-4 h-4 flex items-center justify-center border transition-colors ${multiple ? 'rounded-sm' : 'rounded-full'} ${selected
              ? 'border-textcolor bg-textcolor text-bgcolor' : 'border-textcolor/40'}`;
            mark.replaceChildren(...(!selected ? [] : [multiple ? icon('check', 12, '', 3) : el('span', 'w-1.5 h-1.5 rounded-full bg-bgcolor')]));
          });
          list.appendChild(choice);
        }
        section.appendChild(list);
      }

      const error = el('span', 'text-xs text-draculared', LANGUAGE.requiredMissing);
      updates.push(() => {
        if (showErrors && question.required && !isQuestionAnswered(question, answers[varName])) section.appendChild(error);
        else error.remove();
      });
      body.appendChild(section);
    }
    return {
      refreshForm, updates,
      missing: () => questions.some((question) => question.required && !isQuestionAnswered(question, answers[question.varName])),
      showErrors() { showErrors = true; refreshForm(); },
    };
  }

  function open(): void {
    const chatId = ctx.getActiveChat().chatId;
    const snap = chatId ? getDisplaySnapshot(chatId) : undefined;
    const onboarding = snap?.onboarding;
    if (!chatId || !snap || !onboarding || session) return;

    const { host, root } = shell();
    // Below the host's modal layer, so alerts raised by the card stay reachable.
    Object.assign(host.style, { position: 'relative', zIndex: '10001', outline: 'none' });
    host.tabIndex = -1;
    // Without focus inside, the host's arrow-key shortcuts would swipe or edit the chat behind the page.
    const holdFocus = (): void => { if (document.activeElement !== host) host.focus({ preventScroll: true }); };
    // A control's change event fires while focus is still moving to the next one, so wait until it lands.
    const holdFocusAfterRender = (): void => { setTimeout(() => { if (session?.close === close) holdFocus(); }, 0); };
    let html: ReturnType<typeof htmlBody> | undefined;

    const onKeydown = (event: KeyboardEvent): void => { if (event.key === 'Escape') close(); };
    function close(): void {
      if (!session) return;
      session = undefined;
      window.removeEventListener('keydown', onKeydown);
      html?.commit();
      html?.view.destroy();
      host.remove();
    }
    function skip(): void {
      save(chatId!, {}, true);
      close();
    }
    let finish = (): void => {
      html?.commit();
      skip();
    };
    const onBackdrop = (event: MouseEvent): void => { if (event.target === event.currentTarget) close(); };
    const footer = (): [HTMLButtonElement, HTMLButtonElement] => [
      button(`${OUTLINED} ${BUTTON}`, skip, LANGUAGE.skip),
      button(`${PRIMARY} ${BUTTON}`, () => finish(), LANGUAGE.done),
    ];

    if (onboarding.mode === 'html' && onboarding.fullCustomHTML) {
      const scroller = el('div', 'fixed inset-0 z-50 w-full h-dvh overflow-y-auto');
      scroller.addEventListener('click', onBackdrop);
      const controls = el('div', 'fixed bottom-4 right-4 z-[60] flex items-center gap-2 p-2 rounded-lg bg-darkbg/90 border border-darkborderc shadow-xl',
        ...footer(), closeButton(16, 'text-textcolor/60 hover:text-textcolor p-1 transition-colors', close));
      html = htmlBody(chatId, onboarding, scroller, { done: () => finish(), skip, close, rendered(hasCloseAction) {
        if (hasCloseAction) controls.remove();
        else scroller.appendChild(controls);
        holdFocusAfterRender();
      } });
      html.view.element.style.minHeight = '100%';
      scroller.appendChild(html.view.element);
      root.appendChild(scroller);
    } else {
      const title = el('span', 'flex items-center gap-2 min-w-0 text-base font-semibold text-textcolor/90',
        icon('compass', 18, 'shrink-0'), el('span', 'truncate', onboarding.title || snap.charName || LANGUAGE.onboarding));
      const body = el('div', 'overflow-y-auto flex-1 px-5 py-4 flex flex-col gap-5 break-any');
      const [skipButton, doneButton] = footer();
      const backdrop = el('div', 'fixed inset-0 z-50 bg-black/60 flex justify-center items-center p-4',
        el('div', 'bg-darkbg rounded-lg flex flex-col w-full max-w-2xl max-h-[90vh] overflow-hidden shadow-xl',
          el('div', 'flex items-center justify-between gap-2 px-5 py-3 border-b border-textcolor/10 shrink-0', title,
            closeButton(18, 'text-textcolor/50 hover:text-textcolor/90 transition-colors', close)),
          body,
          el('div', 'flex items-center justify-end gap-2 px-5 py-3 border-t border-textcolor/10 shrink-0', skipButton, doneButton)));
      backdrop.addEventListener('click', onBackdrop);
      root.appendChild(backdrop);
      if (onboarding.mode === 'html') {
        html = htmlBody(chatId, onboarding, body, { done: () => finish(), skip, close, rendered: holdFocusAfterRender });
        body.appendChild(html.view.element);
      } else {
        const questions = onboarding.questions.filter((question) => question.varName);
        const answers: Record<string, string> = {};
        for (const { varName } of questions) {
          const value = readVar(snap, varName);
          if (value !== undefined) answers[varName] = value;
        }
        const form = formBody(onboarding, questions, answers, body);
        form.updates.push(() => doneButton.classList.toggle('opacity-60', form.missing()));
        form.refreshForm();
        finish = () => {
          if (form.missing()) { form.showErrors(); return; }
          save(chatId, answers, true);
          close();
        };
      }
    }
    // Keys typed here would otherwise reach the host's chat shortcuts, which cannot see inputs in a shadow root.
    host.addEventListener('keydown', (event) => { if (event.key !== 'Escape') event.stopPropagation(); });
    window.addEventListener('keydown', onKeydown);
    session = { chatId, close };
    document.body.appendChild(host);
    holdFocus();
    html?.render();
  }

  function syncBanner(visible: boolean): void {
    if (!visible) { banner?.remove(); banner = undefined; return; }
    if (banner) return;
    const { host, root } = shell();
    root.appendChild(el('div', 'mx-4 my-2 flex justify-center', button(
      'w-full max-w-xl flex items-center gap-3 px-4 py-3 rounded-md border border-darkborderc bg-darkbg text-left text-textcolor hover:bg-selected transition-colors',
      open,
      icon('compass', 20, 'shrink-0 text-textcolor2'),
      el('span', 'flex flex-col min-w-0 flex-1',
        el('span', 'text-sm font-semibold', LANGUAGE.available),
        el('span', 'text-xs text-textcolor2', LANGUAGE.availableDesc)),
      icon('chevronRight', 18, 'shrink-0 text-textcolor2'))));
    // The host scrolls to its last message, so a banner inside the list would open behind the composer.
    ctx.ui.mount('chat_composer_above').appendChild(host);
    banner = host;
  }

  function syncFloating(snap: DisplaySnapshot | undefined): void {
    const onboarding = snap?.onboarding;
    const html = onboarding?.floatingButtonHTML.trim() ?? '';
    const key = onboarding?.floatingButton ? JSON.stringify([snap!.chatId, onboarding.title, !!html]) : '';
    if (floating && floating.key !== key) {
      floating.view?.destroy();
      floating.host.remove();
      floating = undefined;
    }
    if (!key) return;
    if (!floating) {
      const { host, root } = shell();
      const label = onboarding!.title || LANGUAGE.onboarding;
      let control: HTMLElement;
      let view: OnboardingCardView | undefined;
      if (html) {
        view = createOnboardingCardView(ctx.dom, stylesheets, false);
        control = el('div', 'max-w-[260px] max-h-[160px] overflow-hidden cursor-pointer', view.element);
        control.setAttribute('role', 'button');
        control.tabIndex = 0;
        control.addEventListener('click', open);
        control.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          open();
        });
      } else {
        control = button('bg-blue-500 text-white px-4 py-2 rounded-full shadow-lg flex items-center gap-2 hover:bg-blue-600 transition-colors',
          open, icon('compass', 20));
      }
      control.title = label;
      control.setAttribute('aria-label', label);
      root.appendChild(el('div', 'absolute right-0 top-0 flex flex-col items-end gap-3', control));
      Object.assign(host.style, { position: 'sticky', top: '1rem', height: '0', zIndex: '50' });
      // A sticky box only travels within its parent, so the mount root must not form one.
      const mount = ctx.ui.mount('chat_stream_before') as HTMLElement;
      mount.style.display = 'contents';
      mount.appendChild(host);
      floating = { host, key, ...(view ? { view } : {}) };
    }
    floating.view?.update(renderOnboardingTemplate(snap!, html));
  }

  function refreshNow(): void {
    const { chatId } = ctx.getActiveChat();
    if (session && session.chatId !== chatId) session.close();
    const snap = chatId ? getDisplaySnapshot(chatId) : undefined;
    const onboarding = snap?.onboarding;
    syncBanner(!!onboarding && !snap!.onboardingDone);
    syncFloating(snap);
    if (onboarding && !action) {
      action = ctx.ui.registerInputBarAction({ id: 'onboarding', label: LANGUAGE.onboarding, iconSvg: iconSvg('compass', 14), enabled: true });
      action.onClick(open);
    }
    action?.setEnabled(!!onboarding);
  }

  function refresh(): void {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (destroyed) return;
      try { refreshNow(); } catch (error) { log.error('onboarding', error); }
    });
  }

  const unsubscribe = subscribeDisplaySnapshots(refresh);

  return {
    refresh,
    destroy() {
      destroyed = true;
      unsubscribe();
      session?.close();
      syncBanner(false);
      syncFloating(undefined);
      action?.destroy();
    },
  };
}
