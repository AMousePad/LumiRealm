import { el } from '../kit/elements.js';
import type { Edits } from './edits.js';

export interface Failure {
  readonly title: string;
  readonly body: string | Node;
  /** Checked after every push, so the message goes away once the change is saved after all. */
  readonly resolved: () => boolean;
}

export const NO_ANSWER = 'LumiRealm did not answer in time.';

/** Where the user finds what they entered: in a field, nowhere, or not applicable because a switch went back. */
export type Remains = 'field' | 'lost' | 'reverted';

/** Describes every change that is currently not saved, because a new message replaces the previous one. */
export function describeUnsaved(edits: Edits, cause: string, name: (key: string) => string, remains: (key: string) => Remains): Failure {
  const keys = edits.failedKeys();
  const outcome = cause === NO_ANSWER ? 'not confirmed' : 'not saved';
  const where = keys.map(remains);
  const lost = keys.filter((_, index) => where[index] === 'lost');
  const inField = keys.filter((_, index) => where[index] === 'field').map(key => `"${name(key)}"`).join(', ');
  const body = el('div', 'lr-stack lr-stack-tight', el('div', '', [
    cause,
    inField && (keys.length === 1 ? 'Your text is still here, so you can save it again.' : `Your text is still in the field of ${inField}, so you can save it again.`),
    where.includes('reverted') && 'The last saved value is shown. Try the change once more.',
  ].filter(Boolean).join(' ')));
  for (const key of lost) body.append(el('div', '', `Unsaved value of "${name(key)}":`), el('pre', 'lr-code', edits.failedValue(key)));
  return {
    title: keys.length === 1 ? `"${name(keys[0]!)}" was ${outcome}` : `Some changes were ${outcome}`,
    body,
    resolved: () => keys.length > 0 && !keys.some(key => edits.hasFailed(key)),
  };
}
