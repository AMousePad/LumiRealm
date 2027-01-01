import { currentTask, setButtonBusy } from '../busy.js';
import { button, el, type Child } from '../kit/elements.js';
import { icon, type IconName } from '../kit/icons.js';
import { lockReason } from './actions.js';

/** `progress` lines change many times a second, so they are shown without being announced. */
export type SetStatus = (text: string, tone?: 'neutral' | 'good' | 'bad' | 'progress') => void;

export interface ImportBlockOptions {
  readonly icon: IconName;
  readonly title: string;
  readonly hint: string;
  readonly buttonLabel: string;
  readonly busyLabel: string;
  readonly buttonTitle: string;
  readonly options?: readonly Child[];
  onPick(): void;
}

export interface ImportBlock {
  readonly root: HTMLElement;
  readonly setStatus: SetStatus;
  render(running: boolean): void;
}

export function createImportBlock(opts: ImportBlockOptions): ImportBlock {
  const pick = button(opts.buttonLabel, opts.onPick);
  const status = el('p', 'lr-muted lr-library-status');
  status.setAttribute('role', 'status');
  const root = el('section', 'lr-group lr-library-import',
    el('header', 'lr-library-import-head', icon(opts.icon),
      el('div', 'lr-group-head', el('h3', '', opts.title), el('p', 'lr-muted', opts.hint)), pick),
    ...(opts.options ?? []), status);
  root.setAttribute('aria-label', opts.title);
  return {
    root,
    setStatus(text, tone = 'neutral') {
      if (tone === 'progress') status.setAttribute('aria-live', 'off');
      else status.removeAttribute('aria-live');
      status.dataset['tone'] = tone;
      if (status.textContent !== text) status.textContent = text;
    },
    render(running) {
      setButtonBusy(pick, running ? opts.busyLabel : opts.buttonLabel, running, running || currentTask() !== null);
      pick.title = (running ? null : lockReason()) ?? opts.buttonTitle;
    },
  };
}
