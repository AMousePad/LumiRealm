import { button, el } from '../kit/elements.js';
import { setButtonBusy } from '../busy.js';
import { setText } from './dom.js';
import { normalizeText, sentence } from './source.js';
import { canSave, isDirty, isWaiting, type Draft } from './drafts.js';

const MIN_ROWS = 6;

export interface CodeEditorOptions {
  readonly label: string;
  readonly placeholder?: string;
  readonly maxRows: number;
  readonly saveTitle: string;
  readonly revertLabel: string;
  readonly revertTitle: string;
  /** Cancel closes the editor, so it works without edits too. */
  readonly revertAlways?: boolean;
  readonly actions?: readonly HTMLElement[];
  onInput(text: string): void;
  onSave(): void;
  onRevert(): void;
}

export interface CodeEditorHandle {
  readonly root: HTMLDivElement;
  readonly input: HTMLTextAreaElement;
  /** `idle` is the state text when there is nothing to save. */
  update(stored: string, draft: Draft | null, idle: string): void;
}

export function createCodeEditor(opts: CodeEditorOptions): CodeEditorHandle {
  const input = el('textarea', 'lr-textarea lr-textarea-code');
  input.spellcheck = false;
  input.setAttribute('aria-label', opts.label);
  input.setAttribute('autocapitalize', 'off');
  if (opts.placeholder) input.placeholder = opts.placeholder;
  const state = el('span', 'lr-editor-state');
  state.setAttribute('role', 'status');
  const save = button('Save', opts.onSave, { variant: 'primary', title: opts.saveTitle });
  const revert = button(opts.revertLabel, opts.onRevert, { variant: 'quiet', title: opts.revertTitle });
  const root = el('div', 'lr-editor', input,
    el('div', 'lr-editor-foot', state, el('div', 'lr-actions', ...(opts.actions ?? []), revert, save)));

  function fit(): void {
    input.rows = Math.min(opts.maxRows, Math.max(MIN_ROWS, input.value.split('\n').length + 1));
  }

  input.addEventListener('input', () => { fit(); opts.onInput(input.value); });
  input.addEventListener('keydown', event => {
    if (event.isComposing) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!save.disabled) opts.onSave();
    } else if (event.key === 'Escape' && !revert.disabled) {
      event.preventDefault();
      event.stopPropagation();
      opts.onRevert();
    }
  });

  return {
    root, input,
    update(stored, draft, idle) {
      const text = draft ? draft.text : normalizeText(stored);
      if (input.value !== text) {
        const { selectionStart, selectionEnd, scrollTop } = input;
        input.value = text;
        input.setSelectionRange(Math.min(selectionStart, text.length), Math.min(selectionEnd, text.length));
        input.scrollTop = scrollTop;
        fit();
      }
      const saving = draft !== null && isWaiting(draft) && draft.save!.text === draft.text;
      const dirty = draft !== null && isDirty(draft);
      const failed = !saving && Boolean(draft?.error);
      setText(state, saving ? 'Saving' : failed ? `Not saved: ${sentence(draft!.error!)} Your text is still here.` : dirty ? 'Unsaved changes' : draft?.note ?? idle);
      state.dataset['tone'] = failed ? 'bad' : dirty && !saving ? 'warn' : 'neutral';
      state.setAttribute('role', failed ? 'alert' : 'status');
      setButtonBusy(save, 'Save', saving, !draft || !canSave(draft));
      revert.disabled = (draft !== null && isWaiting(draft)) || !(dirty || failed || opts.revertAlways);
    },
  };
}
