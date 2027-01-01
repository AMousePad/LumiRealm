import type { FrontendToBackend, ViewerData } from '../../types/messages.js';
import { button, el } from '../kit/elements.js';
import { createCodeEditor } from './code-editor.js';
import { isWaiting, type DraftStore } from './drafts.js';
import { normalizeText, type Section } from './source.js';

export interface TextSectionDeps {
  readonly drafts: DraftStore;
  readonly send: (msg: FrontendToBackend) => void;
  /** Called after a draft changed, so every view of it repaints. */
  readonly changed: () => void;
}

interface TextField {
  readonly id: 'defaults' | 'html';
  readonly label: string;
  readonly placeholder: string;
  readonly saveTitle: string;
  readonly resetTitle: string;
  readonly resetPrompt: string;
  read(data: ViewerData): string;
  idle(data: ViewerData): string;
  canReset(data: ViewerData): boolean;
  message(data: ViewerData, text: string | null): FrontendToBackend;
  /** True when saving this text makes the backend fall back to text of its own. */
  fallsBack(data: ViewerData, text: string): boolean;
}

function createTextSection(field: TextField, deps: TextSectionDeps): Section {
  let data: ViewerData | null = null;
  const stored = (): string => normalizeText(field.read(data!));

  const reset = button('Reset to card', () => {
    if (!data || !confirm(field.resetPrompt)) return;
    deps.drafts.resetting(data.source, field.id, stored());
    deps.send(field.message(data, null));
    deps.changed();
  }, { variant: 'quiet', title: field.resetTitle });

  const editor = createCodeEditor({
    label: field.label, placeholder: field.placeholder, maxRows: 30, saveTitle: field.saveTitle,
    revertLabel: 'Revert', revertTitle: 'Discard unsaved edits (Esc)', actions: [reset],
    onInput(text) {
      deps.drafts.edit(data!.source, field.id, stored(), text);
      deps.changed();
    },
    onSave() {
      const draft = deps.drafts.get(data!.source, field.id);
      if (!draft) return;
      deps.drafts.saving(draft, field.fallsBack(data!, draft.text) ? 'empty' : 'exact');
      deps.send(field.message(data!, draft.text));
      deps.changed();
    },
    onRevert() {
      const draft = deps.drafts.get(data!.source, field.id);
      if (draft) deps.drafts.discard(draft);
      deps.changed();
    },
  });
  const root = el('div', 'lr-stack', editor.root);

  return {
    root,
    update(next) {
      data = next;
      const draft = deps.drafts.get(next.source, field.id);
      editor.update(field.read(next), draft, field.idle(next));
      reset.hidden = !field.canReset(next);
      reset.disabled = draft !== null && isWaiting(draft);
    },
    reset() {},
    destroy() {},
  };
}

export function createDefaultsSection(deps: TextSectionDeps): Section {
  return createTextSection({
    id: 'defaults',
    label: 'Default variables, one name=value per line',
    placeholder: 'mood=happy\naffection=0',
    saveTitle: 'Save as the default variables (Ctrl+Enter)',
    resetTitle: 'Discard your edits and use the defaults that came with the card',
    resetPrompt: 'Reset default variables to the ones that came with the card? This discards every edit you have saved.',
    read: data => data.defaultVariablesText,
    idle: data => data.defaultVariablesUserEdited ? 'Saved (your edit)' : 'Card defaults',
    canReset: data => data.defaultVariablesUserEdited,
    message: (data, text) => ({
      type: 'set_default_variables_text', characterId: (data.source as { characterId: string }).characterId, text,
    }),
    fallsBack: () => false,
  }, deps);
}

export function createHtmlSection(deps: TextSectionDeps): Section {
  return createTextSection({
    id: 'html',
    label: 'Background HTML',
    placeholder: '<style>\n  /* background CSS */\n</style>\n<div class="bg">…</div>',
    saveTitle: 'Save background HTML (Ctrl+Enter)',
    resetTitle: 'Discard your edits and use the background that came with the card',
    resetPrompt: 'Reset background HTML to the one that came with the card? Your edits are discarded.',
    read: data => data.backgroundHtml ?? '',
    idle: data => data.backgroundHtml ? 'Saved' : 'Empty',
    canReset: data => data.source.kind === 'character',
    message: ({ source }, text) => source.kind === 'character'
      ? { type: 'set_background_html', characterId: source.characterId, html: text || null }
      : { type: 'set_module_background_embedding', moduleId: source.moduleId, html: text || null },
    fallsBack: (data, text) => data.source.kind === 'character' && text === '',
  }, deps);
}
