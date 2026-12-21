import { diffWordsWithSpace } from 'diff';
import { TranslationError } from '../core/errors.js';

interface Change {
  readonly start: number;
  end: number;
  text: string;
}

// Both sets of changes use offsets into the translated baseline, never the user's text.
function changes(base: string, value: string, conflict: TranslationError): Change[] {
  const parts = diffWordsWithSpace(base, value, { maxEditLength: 2048, timeout: 500 });
  if (!parts) throw conflict;
  const edits: Change[] = [];
  let offset = 0;
  for (const part of parts) {
    if (part.added || part.removed) {
      let change = edits.at(-1);
      if (!change || change.end !== offset) {
        change = { start: offset, end: offset, text: '' };
        edits.push(change);
      }
      if (part.added) change.text += part.value;
      else change.end += part.value.length;
    }
    if (!part.added) offset += part.value.length;
  }
  return edits;
}

// The legacy translator emitted these Spindle calls. Added calls have no counterpart in the baseline diff.
const legacyCall = /\{\{\s*risu(chatvar|globalvar|calc|list|contains|length|and|or|any|not|equal|notequal)\s*::/gi;

export function restoreAddedCalls(content: string, source: string | undefined, name: string): string {
  if (!content.includes('{{') || content === source) return content;
  // A name already present in the Risu source is literal. Extra occurrences would be ambiguous.
  const literals = new Map<string, number>();
  for (const match of (source ?? '').matchAll(legacyCall)) {
    const key = match[1]!.toLowerCase();
    literals.set(key, (literals.get(key) ?? 0) + 1);
  }
  return content.replace(legacyCall, (header, helper: string) => {
    if (source === undefined) {
      throw new TranslationError('risup/source_mismatch', 'Select the original file for this preset.');
    }
    const key = helper.toLowerCase();
    const left = literals.get(key);
    if (left) {
      literals.set(key, left - 1);
      return header;
    }
    if (left === 0 || key === 'list') {
      throw new TranslationError('risup/migration_conflict',
        'Cannot safely translate an added helper in "' + name + '". Replace it with the original Risu expression before upgrading.');
    }
    return '{{' + (key === 'chatvar' ? 'getvar' : key === 'globalvar' ? 'getglobalvar' : key) + '::';
  });
}

export function restoreEditedSource(base: string, source: string, edited: string, name: string): string {
  if (base === source || edited === source) return edited;
  if (base === edited) return source;
  if (base.includes('{{') && !edited.includes('{{') && !base.includes('§')) return edited;
  const offset = base ? edited.indexOf(base) : -1;
  if (offset >= 0 && edited.lastIndexOf(base) === offset) {
    return edited.slice(0, offset) + source + edited.slice(offset + base.length);
  }

  const conflict = new TranslationError('risup/migration_conflict',
    `Cannot safely restore the edited block "${name}". Save your edits and restore the original block before upgrading.`);
  const edits = [...changes(base, source, conflict), ...changes(base, edited, conflict)]
    .sort((a, b) => a.start - b.start || a.end - b.end);
  let result = '';
  let cursor = 0;
  let previous: Change | undefined;
  for (const edit of edits) {
    if (previous && edit.start === previous.start && edit.end === previous.end && edit.text === previous.text) continue;
    if (edit.start < cursor || (edit.start === edit.end && previous?.start === edit.start)) throw conflict;
    result += base.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
    previous = edit;
  }
  return result + base.slice(cursor);
}
