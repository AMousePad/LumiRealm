import type { ViewerTriggerEntry } from '../../types/messages.js';
import { normalizeText } from './source.js';

/** `gone` means nothing similar is left, `unclear` that more than one trigger could be the one. */
export type TriggerMatch = number | 'gone' | 'unclear';

// The backend numbers unnamed triggers by position, so that name says nothing about identity.
const nameOf = (trigger: ViewerTriggerEntry): string => /^trigger #\d+$/.test(trigger.name) ? '' : trigger.name;

/**
 * Finds the trigger that was at `at` in `before` inside `after`. Triggers carry no stable id, and a wrong
 * guess would save over another trigger, so anything short of certain is `unclear`.
 */
export function matchTrigger(
  before: readonly ViewerTriggerEntry[], after: readonly ViewerTriggerEntry[], at: number, ownTexts: readonly string[],
): TriggerMatch {
  const own = before[at]!;
  const ownEffects = JSON.stringify(own.effects);
  const lua = (trigger: ViewerTriggerEntry | undefined): string => normalizeText(trigger?.lua);
  const alike = (trigger: ViewerTriggerEntry): boolean => nameOf(trigger) === nameOf(own) && trigger.bindingType === own.bindingType;
  const same = (trigger: ViewerTriggerEntry): boolean => alike(trigger) && JSON.stringify(trigger.effects) === ownEffects;
  const isOurs = (trigger: ViewerTriggerEntry): boolean => same(trigger) && ownTexts.includes(lua(trigger));

  const here = after[at];
  if (here && after.length === before.length && same(here)) {
    if (isOurs(here)) return at;
    const tookOver = before.some((trigger, i) => i !== at && same(trigger) && lua(trigger) === lua(here) && lua(after[i]) !== lua(trigger));
    return tookOver ? 'unclear' : at;
  }
  const candidates = after.flatMap((trigger, i) => alike(trigger) ? [i] : []);
  if (candidates.length === 0) return 'gone';
  const ours = candidates.filter(i => isOurs(after[i]!));
  const hadTwin = before.some((trigger, i) => i !== at && isOurs(trigger));
  if (ours.length === 1 && !hadTwin) return ours[0]!;
  const only = after[candidates[0]!]!;
  const wasOnly = candidates.length === 1 && before.filter(alike).length === 1;
  return wasOnly && (nameOf(own) !== '' || same(only) || ownTexts.includes(lua(only))) ? candidates[0]! : 'unclear';
}
