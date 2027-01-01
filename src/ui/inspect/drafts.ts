import type { ViewerData, ViewerSourceRef, ViewerTriggerEntry } from '../../types/messages.js';
import { normalizeText, sourceKey, sourceRef } from './source.js';
import { matchTrigger } from './trigger-match.js';

const REPLY_TIMEOUT_MS = 30_000;
export const NO_REPLY = 'No reply from the server.';
export const DROPPED = 'The connection dropped before this was confirmed.';

export type DraftField = 'defaults' | 'html' | 'trigger';

const FIELD_BY_MESSAGE: Readonly<Record<string, DraftField>> = {
  set_default_variables_text: 'defaults',
  set_background_html: 'html',
  set_module_background_embedding: 'html',
  set_trigger_lua: 'trigger',
};

interface TriggerMark {
  label: string;
  /** Position in the latest data, or null until the user says which trigger it belongs to. */
  index: number | null;
  /** The data that position was last checked against. */
  list: readonly ViewerTriggerEntry[];
  lost: 'gone' | 'unclear' | null;
  /** The editor is on screen, so a clean draft has to stay. */
  open: boolean;
}

/** `exact` stores the sent text. `empty` and `reset` make the card's own text come back, which cannot be predicted. */
export type SaveMode = 'exact' | 'empty' | 'reset';

interface SentSave {
  text: string;
  readonly mode: SaveMode;
  readonly from: string;
  /** False once it timed out. The reply may still come. */
  waiting: boolean;
  /** A push came that showed the old text, or this one too early to be its reply. */
  answered: boolean;
  /** An earlier save whose reply has to come first, because a push showing this text could be older than both. */
  after: string | null;
  timer?: ReturnType<typeof setTimeout>;
}

export interface Draft {
  readonly source: ViewerSourceRef;
  readonly name: string;
  readonly key: string;
  readonly field: DraftField;
  readonly trigger: TriggerMark | null;
  text: string;
  base: string;
  save: SentSave | null;
  /** Every text sent from this draft, since replies can arrive late and out of step. */
  sent: string[];
  error: string | null;
  note: string | null;
}

export function isWaiting(draft: Draft): boolean { return draft.save?.waiting ?? false; }

export function isDirty(draft: Draft): boolean {
  const { save } = draft;
  return draft.text !== draft.base || draft.trigger?.index === null || (save !== null && (draft.text !== save.text || save.after !== null));
}

export function canSave(draft: Draft): boolean {
  return isDirty(draft) && draft.trigger?.index !== null && !(isWaiting(draft) && draft.save!.text === draft.text);
}

type Source = ViewerData['source'];

export interface DraftStore {
  get(source: ViewerSourceRef, field: 'defaults' | 'html'): Draft | null;
  triggers(source: ViewerSourceRef): readonly Draft[];
  /** Records typed text. Going back to the stored text drops the draft. */
  edit(source: Source, field: 'defaults' | 'html', base: string, text: string): void;
  openTrigger(source: Source, triggers: readonly ViewerTriggerEntry[], index: number): Draft;
  /** Points a draft that lost its trigger at the one the user picked. */
  assignTrigger(draft: Draft, triggers: readonly ViewerTriggerEntry[], index: number): void;
  closeTriggers(source: ViewerSourceRef): void;
  saving(draft: Draft, mode: SaveMode): void;
  /** Marks a fallback to the card's own text, which has no typed text of its own. */
  resetting(source: Source, field: 'defaults' | 'html', base: string): void;
  discard(draft: Draft): void;
  discardSource(key: string): void;
  /** Applies pushed data and returns the drafts it confirmed. */
  reconcile(data: ViewerData): readonly Draft[];
  /** True when a save took the error. */
  fail(message: string): boolean;
  /** Replies to anything sent before this are lost. */
  reconnected(): void;
  unsaved(): readonly Draft[];
  destroy(): void;
}

export function createDraftStore(onChange: () => void): DraftStore {
  let drafts: Draft[] = [];

  function endSave(draft: Draft): void {
    clearTimeout(draft.save?.timer);
    draft.save = null;
  }
  function discard(draft: Draft): void {
    endSave(draft);
    drafts = drafts.filter(item => item !== draft);
  }
  function add(source: Source, field: DraftField, base: string, trigger: TriggerMark | null): Draft {
    const draft: Draft = {
      source: sourceRef(source), name: source.name, key: sourceKey(source), field, trigger, text: base, base, save: null, sent: [], error: null, note: null,
    };
    drafts.push(draft);
    return draft;
  }
  function get(source: ViewerSourceRef, field: DraftField): Draft | null {
    const key = sourceKey(source);
    return drafts.find(draft => draft.key === key && draft.field === field) ?? null;
  }
  function triggersOf(source: ViewerSourceRef): readonly Draft[] {
    const key = sourceKey(source);
    return drafts.filter(draft => draft.key === key && draft.field === 'trigger');
  }

  function saving(draft: Draft, mode: SaveMode): void {
    const earlier = draft.save;
    endSave(draft);
    draft.error = draft.note = null;
    const seenBefore = draft.text === draft.base || draft.sent.includes(draft.text);
    draft.sent.push(draft.text);
    const save: SentSave = {
      text: draft.text, mode, from: draft.base, waiting: true, answered: false,
      after: mode === 'exact' && earlier && seenBefore && earlier.text !== draft.text ? earlier.text : null,
    };
    save.timer = setTimeout(() => { expire(draft, save); onChange(); }, REPLY_TIMEOUT_MS);
    draft.save = save;
  }

  function expire(draft: Draft, save: SentSave): void {
    save.waiting = false;
    if (!save.answered || (save.mode === 'exact' && draft.base !== save.text)) { draft.error = NO_REPLY; return; }
    endSave(draft);
    if (save.mode !== 'exact' && draft.text === save.text) {
      draft.text = draft.base;
      draft.note = 'The card already uses this text';
    } else if (!isDirty(draft) && !draft.trigger?.open) discard(draft);
  }

  /** `cardText` says whether the pushed text is the card's own, when the data tells. */
  function apply(draft: Draft, value: string, cardText?: boolean): boolean {
    const { save } = draft;
    const wasClean = !isDirty(draft);
    if (!save) {
      draft.base = value;
      if (!wasClean && draft.text !== value) return false;
      if (draft.trigger?.open) draft.text = value;
      else discard(draft);
      return false;
    }
    const confirmed = save.mode === 'exact' ? value === save.text && save.after === null
      : (save.mode === 'empty' && value === '') || (cardText ?? (value !== save.from && !draft.sent.includes(value)));
    const untouched = draft.text === save.text;
    draft.base = value;
    if (!confirmed) {
      if (value === save.from || value === save.text) save.answered = true;
      if (value === save.after) save.after = null;
      if (save.mode === 'reset' && untouched) draft.text = save.text = value;
      return false;
    }
    endSave(draft);
    draft.error = null;
    if (untouched || draft.text === value) discard(draft);
    return untouched;
  }

  function applyTrigger(draft: Draft, triggers: readonly ViewerTriggerEntry[]): boolean {
    const mark = draft.trigger!;
    if (mark.index === null) return false;
    const match = matchTrigger(mark.list, triggers, mark.index, [draft.base, ...draft.sent]);
    if (typeof match === 'number') {
      mark.index = match;
      mark.list = triggers;
      return apply(draft, normalizeText(triggers[match]!.lua));
    }
    if (!isDirty(draft)) { discard(draft); return false; }
    endSave(draft);
    draft.error = null;
    mark.index = null;
    mark.lost = match;
    return false;
  }

  /** Only one trigger editor is open per source. */
  function closeEditors(source: ViewerSourceRef, except: Draft | null): void {
    for (const draft of triggersOf(source)) {
      if (draft === except) continue;
      draft.trigger!.open = false;
      if (!isDirty(draft) && !isWaiting(draft)) discard(draft);
    }
  }

  return {
    get,
    triggers: triggersOf,
    edit(source, field, base, text) {
      const draft = get(source, field) ?? add(source, field, base, null);
      draft.text = text;
      draft.error = draft.note = null;
      if (!isDirty(draft) && !isWaiting(draft)) discard(draft);
    },
    openTrigger(source, triggers, index) {
      const existing = triggersOf(source).find(draft => draft.trigger!.index === index) ?? null;
      closeEditors(source, existing);
      if (existing) { existing.trigger!.open = true; return existing; }
      const trigger = triggers[index]!;
      return add(source, 'trigger', normalizeText(trigger.lua), { label: trigger.name, index, list: triggers, lost: null, open: true });
    },
    assignTrigger(draft, triggers, index) {
      closeEditors(draft.source, draft);
      const trigger = triggers[index]!;
      Object.assign(draft.trigger!, { label: trigger.name, index, list: triggers, lost: null, open: true });
      draft.base = normalizeText(trigger.lua);
      draft.sent = [];
    },
    closeTriggers(source) {
      for (const draft of triggersOf(source)) if (!isDirty(draft) && !isWaiting(draft)) discard(draft);
    },
    saving,
    resetting(source, field, base) {
      const existing = get(source, field);
      if (existing) discard(existing);
      const draft = add(source, field, base, null);
      draft.sent = existing?.sent ?? [];
      saving(draft, 'reset');
    },
    discard,
    discardSource(key) { for (const draft of drafts.filter(item => item.key === key)) discard(draft); },
    reconcile(data) {
      const key = sourceKey(data.source);
      return drafts.filter(draft => draft.key === key).filter(draft =>
        draft.field === 'defaults' ? apply(draft, normalizeText(data.defaultVariablesText), !data.defaultVariablesUserEdited)
          : draft.field === 'html' ? apply(draft, normalizeText(data.backgroundHtml))
          : applyTrigger(draft, data.triggers));
    },
    fail(message) {
      const match = /^(\w+): (.*)$/s.exec(message);
      const field = FIELD_BY_MESSAGE[match?.[1] ?? ''];
      const hit = drafts.filter(draft => field ? draft.save && draft.field === field : isWaiting(draft));
      for (const draft of hit) {
        draft.error = field ? match![2]! : message;
        if (field) { endSave(draft); continue; }
        // Nothing ties this error to the save, so its reply may still come.
        clearTimeout(draft.save!.timer);
        draft.save!.waiting = false;
      }
      return hit.length > 0;
    },
    reconnected() {
      for (const draft of drafts) {
        if (!draft.save) continue;
        if (draft.save.waiting) draft.error = DROPPED;
        clearTimeout(draft.save.timer);
        draft.save.waiting = false;
        draft.save.after = null;
      }
    },
    unsaved: () => drafts.filter(draft => isDirty(draft) || draft.error !== null),
    destroy() { for (const draft of [...drafts]) discard(draft); },
  };
}
