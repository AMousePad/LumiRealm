import { readLoreDecorators } from '../core/mappers/lorebook-decorators.js';
import {
  activateOnlyAfterPredicate,
  activateOnlyEveryPredicate,
  buildScanWindow,
  computeStickyWrites,
  dontActivateAfterMatchPredicate,
  isGreetingPredicate,
  keepActivateAfterMatchPredicate,
  parseInjectPlan,
  readPositionPtName,
  scanKeysMatch,
  stickyIdentity,
  type DecoratorEvalResult,
  type StickyWrite,
  type WorldInfoCtx,
} from './lorebook-decorator-runtime.js';
import type { WorldInfoEntryView } from './world-info-entry.js';

export interface OwnedLoreEntry extends WorldInfoEntryView {
  /** The host matches the keys of entries that LumiRealm imported. */
  readonly hostKeyScan: boolean;
  readonly forceActivation?: boolean;
  readonly zeroProbability?: boolean;
  readonly storedContent: string;
}

interface OwnedLoreMutation {
  readonly entryId: string;
  readonly content: string;
  readonly slotName?: string;
  readonly ownerData?: Readonly<Record<string, string>>;
}

export interface OwnedLoreOutcome {
  readonly disabled: readonly string[];
  readonly forced: readonly string[];
  readonly reasons: Readonly<Record<string, number>>;
  readonly stickyWrites: readonly StickyWrite[];
  readonly mutated: readonly OwnedLoreMutation[];
}

const decoratorsOf = (entry: WorldInfoEntryView) =>
  readLoreDecorators(entry.content, entry.extensions['_risu_decorators']);

export function hasAfterDescriptionPosition(entry: WorldInfoEntryView): boolean {
  const { position } = decoratorsOf(entry);
  return position === 'personality' || position === 'scenario';
}

export function evaluateOwnedGates(entry: OwnedLoreEntry, ctx: WorldInfoCtx): DecoratorEvalResult {
  if (entry.forceActivation === false) return { keep: false, reason: 'activate:missing_key' };
  let forced: DecoratorEvalResult | undefined = entry.forceActivation === true
    ? { keep: true, force: true, reason: 'activate' } : undefined;
  let blocked: DecoratorEvalResult | undefined;
  const window = () => buildScanWindow(ctx.messages, entry.scan_depth ?? ctx.defaultScanDepth);
  for (const { name, args } of decoratorsOf(entry).active) {
    let result: DecoratorEvalResult = { keep: true };
    switch (name) {
      case 'activate': forced = { keep: true, force: true, reason: name }; continue;
      case 'dont_activate': forced = { keep: false, reason: name }; continue;
      case 'is_greeting': result = isGreetingPredicate(args, ctx); break;
      case 'activate_only_after': result = activateOnlyAfterPredicate(args, ctx); break;
      case 'activate_only_every': result = activateOnlyEveryPredicate(args, ctx); break;
      case 'dont_activate_after_match': result = dontActivateAfterMatchPredicate(args, ctx, stickyIdentity(entry)); break;
      case 'keep_activate_after_match': result = keepActivateAfterMatchPredicate(args, ctx, stickyIdentity(entry)); break;
      case 'additional_keys':
        if (!entry.hostKeyScan && !entry.constant && !scanKeysMatch(window(), args)) result = { keep: false, reason: 'additional_keys:unmatched' };
        break;
      case 'exclude_keys':
        if (!entry.hostKeyScan && scanKeysMatch(window(), args)) result = { keep: false, reason: 'exclude_keys:matched' };
        break;
      case 'exclude_keys_all':
        if (!entry.hostKeyScan && args.length > 0 && args.every((key) => scanKeysMatch(window(), [key]))) {
          result = { keep: false, reason: 'exclude_keys_all:all_matched' };
        }
        break;
    }
    // loadLoreBookV3Prompt applies the last force state after all ordinary gates.
    if (result.force || (!result.keep && name === 'dont_activate_after_match')) forced = result;
    else if (!result.keep) blocked ??= result;
  }
  return forced ?? blocked ?? { keep: true };
}

/** Injectors and slots keep their own entry, because the host selects and budgets them before the preset reads them. */
function mutationOf(entry: OwnedLoreEntry): OwnedLoreMutation | null {
  const { active, remainingContent: content } = decoratorsOf(entry);
  const plan = parseInjectPlan(active);
  const slotName = readPositionPtName(active);
  if (plan) {
    const { location, operation, param, lore } = plan;
    return {
      entryId: entry.id, content,
      ...(!lore && slotName !== null ? { slotName } : {}),
      ownerData: lore ? { injectLore: location, operation, param } : { injectAt: location, operation, param },
    };
  }
  if (slotName !== null) return { entryId: entry.id, content, slotName };
  return content === entry.storedContent ? null : { entryId: entry.id, content };
}

export function runOwnedLoreInterceptor(
  ctx: Omit<WorldInfoCtx, 'entries'> & { readonly entries: readonly OwnedLoreEntry[] },
): OwnedLoreOutcome {
  const disabled: string[] = [];
  const forced: string[] = [];
  const reasons: Record<string, number> = {};
  const stickyWrites: StickyWrite[] = [];
  const mutated: OwnedLoreMutation[] = [];
  const reject = (id: string, reason: string): void => {
    disabled.push(id);
    const name = reason.split(':')[0]!;
    reasons[name] = (reasons[name] ?? 0) + 1;
  };

  for (const entry of ctx.entries) {
    if (entry.disabled) continue;
    const result = evaluateOwnedGates(entry, ctx);
    if (!result.keep) reject(entry.id, result.reason ?? 'unknown');
    // The host retries positive probabilities on each eligible pass in source order.
    else if (!result.force && entry.zeroProbability) reject(entry.id, 'probability');
    else {
      if (result.force) forced.push(entry.id);
      const mutation = mutationOf(entry);
      if (mutation) mutated.push(mutation);
      // The host decides owned matches after recursive, probability and exclusion checks.
      stickyWrites.push(...computeStickyWrites(entry, ctx, entry.hostKeyScan));
    }
  }
  return { disabled, forced, reasons, stickyWrites, mutated };
}
