import { badge, button, el, group, notice, type Tone } from '../kit/elements.js';
import { currentTask, finishTask, setButtonBusy, startTask } from '../busy.js';
import { createChipMultiSelect, type ChipMultiSelectHandle, type ChipMultiSelectItem } from '../chip-multi-select.js';
import type { FrontendLogger } from '../../log/frontend-log.js';
import type { BackendToFrontend, FrontendToBackend, RepairApplyResult, RepairScanSummary } from '../../types/messages.js';
import { newUuid } from '../../util/uuid.js';
import type { Activity } from './activity.js';
import { plural, sentence } from './controls.js';

type ChoiceKey = 'applyStaleCharRegex' | 'applyStaleModuleRegex' | 'applyDeadJournals' | 'applyForceRetranslate';

const TASK_ID = 'repair';

export interface RepairHandle {
  readonly root: HTMLElement;
  handleBackendMessage(msg: BackendToFrontend): void;
  onReconnect(): void;
  destroy(): void;
}

interface RepairDeps {
  readonly activity: Activity;
  readonly sendToBackend: (msg: FrontendToBackend) => void;
  readonly log: FrontendLogger;
}

function resultText(result: RepairApplyResult, error: string | undefined): string {
  const details = ([
    [result.staleCharRegexDeleted, 'character regex row', 'deleted'],
    [result.staleModuleRegexDeleted, 'module regex row', 'deleted'],
    [result.deadJournalsCleared, 'journal', 'cleared'],
    [result.charactersRetranslated, 'character', 're-translated'],
    [result.charactersSkippedLegacy, 'pre-0.3 card', 'skipped (import again)'],
    [result.modulesReattached, 'module', 'reattached'],
    [result.modulesScrubbed, 'dangling reference', 'removed'],
  ] as const).filter(([count]) => count > 0).map(([count, noun, done]) => `${plural(count, noun)} ${done}`).join(', ');
  if (error !== undefined) return `Repair failed: ${sentence(error)}${details ? ` ${details}.` : ''}`;
  const problems = result.failures.length;
  return `${problems ? `Repair finished with ${plural(problems, 'problem')}` : 'Repair complete'} (${result.elapsedMs}ms): `
    + (details ? `${details}.` : problems ? 'Nothing was repaired.' : 'Nothing to repair.');
}

export function mountRepair({ activity, sendToBackend, log }: RepairDeps): RepairHandle {
  const choices: Record<ChoiceKey, boolean> = {
    applyStaleCharRegex: true, applyStaleModuleRegex: true, applyDeadJournals: true, applyForceRetranslate: false,
  };
  let requestId = '';
  let summary: RepairScanSummary | null = null;
  let cards: ChipMultiSelectHandle | null = null;
  let modules: ChipMultiSelectHandle | null = null;
  let applyButton: HTMLButtonElement | null = null;
  let retranslateCount: HTMLElement | null = null;

  const scanButton = button('Scan for problems', scan, { icon: 'search' });
  const status = el('p', 'lr-muted', 'No scan run yet.');
  status.setAttribute('role', 'status');
  const body = el('div', 'lr-stack');
  const root = group('Repair', 'Fixes cards that stopped working after a failed migration, manual edits or an old version.',
    el('div', 'lr-actions', scanButton), status, body);

  const cardIds = (): readonly string[] => cards?.getSelectedValues() ?? [];
  const moduleIds = (): readonly string[] => modules?.getSelectedValues() ?? [];

  /** What applying would do, one line per step. */
  function plan(): { lines: string[]; deletesRows: boolean; retranslates: boolean } {
    const lines: string[] = [];
    if (!summary) return { lines, deletesRows: false, retranslates: false };
    if (choices.applyStaleCharRegex && summary.staleCharRegex > 0) lines.push(`delete ${plural(summary.staleCharRegex, 'stale character regex row')}`);
    if (choices.applyStaleModuleRegex && summary.staleModuleRegex > 0) lines.push(`delete ${plural(summary.staleModuleRegex, 'stale module regex row')}`);
    const deletesRows = lines.length > 0;
    if (choices.applyDeadJournals && summary.deadJournals > 0) lines.push(`clear ${plural(summary.deadJournals, 'dead journal')}`);
    const picked = new Set(moduleIds());
    const attachments = (missing: boolean): number => summary!.moduleTargets
      .filter(target => picked.has(target.moduleId) && target.missing === missing)
      .reduce((sum, target) => sum + target.attachmentCount, 0);
    const retranslates = choices.applyForceRetranslate && (cardIds().length > 0 || picked.size > 0);
    if (retranslates) {
      const live = attachments(false);
      const missing = attachments(true);
      const steps = [
        cardIds().length > 0 && `re-translate ${plural(cardIds().length, 'selected character')}`,
        live > 0 && `refresh ${plural(live, 'selected module attachment')}`,
        missing > 0 && `scrub ${plural(missing, 'dangling ref')}`,
      ].filter(Boolean);
      lines.push(`${steps.join(' + ') || `check ${plural(picked.size, 'selected module')}`} (slow)`);
    }
    return { lines, deletesRows, retranslates };
  }

  function refresh(): void {
    const scanning = activity.running('repair-scan');
    const applying = activity.running('repair-apply');
    setButtonBusy(scanButton, scanning ? 'Scanning…' : summary || body.childElementCount ? 'Scan again' : 'Scan for problems', scanning, activity.blocked());
    if (retranslateCount) retranslateCount.textContent = `${plural(cardIds().length, 'card')} · ${plural(moduleIds().length, 'module')}`;
    if (applyButton) setButtonBusy(applyButton, applying ? 'Applying…' : 'Apply repair', applying, applying || currentTask() !== null || plan().lines.length === 0);
  }

  function clearBody(): void {
    cards?.destroy();
    modules?.destroy();
    summary = null;
    cards = modules = applyButton = retranslateCount = null;
    body.replaceChildren();
  }

  function scan(): void {
    if (activity.blocked()) return;
    log.info('settings: repair scan requested');
    clearBody();
    status.textContent = 'Scanning…';
    activity.set('repair-scan', true);
    sendToBackend({ type: 'request_repair_scan' });
  }

  function choice(key: ChoiceKey, label: string, hint: string | null, count: HTMLElement, disabled: boolean): HTMLElement {
    const input = el('input', 'lr-check');
    input.type = 'checkbox';
    input.checked = choices[key];
    input.disabled = disabled;
    input.addEventListener('change', () => { choices[key] = input.checked; refresh(); });
    const row = el('label', 'lr-row lr-repair-choice', input,
      el('span', 'lr-row-copy', el('strong', '', label), hint ? el('small', 'lr-muted', hint) : null), count);
    row.toggleAttribute('data-disabled', disabled);
    return row;
  }

  function targetPicker(title: string, note: string | null, items: readonly ChipMultiSelectItem[], noun: string): { root: HTMLElement; picker: ChipMultiSelectHandle } {
    const picker = createChipMultiSelect({
      items,
      selectedValues: items.filter(item => !item.disabled).map(item => item.value),
      placeholder: `Search ${noun}… (${items.length})`,
      searchPlaceholder: `Search ${noun} by name or ID…`,
      emptySearchMessage: `No matching ${noun}`,
      emptySelectionMessage: `No ${noun} selected`,
      collapsedChipLimit: 6,
      onChange: refresh,
    });
    const section = el('section', 'lr-stack lr-stack-tight', el('div', 'lr-field-copy', el('span', 'lr-field-label', title), note ? el('small', 'lr-muted', note) : null), picker.root);
    section.setAttribute('aria-label', title);
    return { root: section, picker };
  }

  function showScan(next: RepairScanSummary): void {
    summary = next;
    const clean = next.staleCharRegex + next.staleModuleRegex + next.deadJournals + next.cardTargets.length + next.moduleTargets.length === 0;
    status.textContent = clean ? 'No issues detected.' : `Scan complete (${next.elapsedMs}ms). Choose what to fix.`;
    const count = (value: number): HTMLElement => badge(String(value), value > 0 ? 'warn' : 'neutral');
    retranslateCount = badge('', 'bad');
    const targets: HTMLElement[] = [];
    if (next.cardTargets.length + next.moduleTargets.length > 0) {
      const legacy = next.cardTargets.filter(target => !target.canRetranslate).length;
      const cardSection = targetPicker(`Cards (${next.charactersToRetranslate} repairable)`,
        legacy > 0 ? `${plural(legacy, 'legacy card')} cannot be repaired. Import ${legacy === 1 ? 'it' : 'them'} again instead.` : null,
        next.cardTargets.map(target => ({
          value: target.characterId, label: target.characterName, title: `${target.characterName}\n${target.characterId}`,
          secondary: target.canRetranslate ? plural(target.attachedModuleCount, 'attached module') : 'Legacy card - re-import required',
          disabled: !target.canRetranslate,
        })), 'cards');
      const moduleSection = targetPicker(`Modules (${next.moduleTargets.length} in use)`, null,
        [...next.moduleTargets].sort((a, b) => Number(a.missing) - Number(b.missing)).map(target => {
          const label = target.moduleName ?? `Missing module ${target.moduleId.slice(0, 8)}…`;
          return {
            value: target.moduleId, label, title: `${label}\n${target.moduleId}`, danger: target.missing,
            group: target.missing ? 'Missing references' : 'Available modules',
            secondary: plural(target.attachmentCount, target.missing ? 'dangling reference' : 'character attachment'),
          };
        }), 'modules');
      cards = cardSection.picker;
      modules = moduleSection.picker;
      targets.push(el('p', 'lr-muted', 'Force re-translate works on the cards and modules below. Modules are refreshed on every character that uses them. Missing modules are removed from those characters.'),
        cardSection.root, moduleSection.root);
    }
    applyButton = button('Apply repair', apply, { variant: 'danger', icon: 'wrench' });
    body.replaceChildren(
      el('div', 'lr-list',
        choice('applyStaleCharRegex', 'Stale character regex rows', 'Their character no longer has LumiRealm data.', count(next.staleCharRegex), next.staleCharRegex === 0),
        choice('applyStaleModuleRegex', 'Stale module regex rows', 'Their module is gone.', count(next.staleModuleRegex), next.staleModuleRegex === 0),
        choice('applyDeadJournals', 'Dead image journals', 'Upload records whose owner is gone.', count(next.deadJournals), next.deadJournals === 0),
        choice('applyForceRetranslate', 'Force re-translate', 'Rebuilds the selected cards and modules. Slow.', retranslateCount, next.charactersToRetranslate === 0 && next.moduleTargets.length === 0)),
      ...targets, el('div', 'lr-actions', applyButton));
  }

  function apply(): void {
    if (currentTask() || activity.running('repair-apply')) return;
    const { lines, deletesRows, retranslates } = plan();
    if (lines.length === 0) return;
    const warnings = `${deletesRows ? 'Deleted rows cannot be recovered. ' : ''}${retranslates ? 'Re-translation may take a while for large libraries.' : ''}`;
    if (!confirm(`Apply repair? This will:\n\n• ${lines.join('\n• ')}\n\n${warnings}`.trim())) return;
    if (!startTask({ id: TASK_ID, kind: 'repair', label: 'Repair' })) return;
    log.info(`settings: repair apply requested cards=${cardIds().length} modules=${moduleIds().length}`);
    cards?.setDisabled(true);
    modules?.setDisabled(true);
    for (const input of body.querySelectorAll<HTMLInputElement>('.lr-repair-choice input')) input.disabled = true;
    status.textContent = 'Applying…';
    activity.set('repair-apply', true);
    // The backend reads missing id lists as "all", so both are always sent.
    requestId = newUuid();
    sendToBackend({ type: 'apply_repair', requestId, options: { ...choices, characterIds: [...cardIds()], moduleIds: [...moduleIds()] } });
  }

  function onApplied(result: RepairApplyResult, error: string | undefined): void {
    log.info(`settings: repair result elapsed=${result.elapsedMs}ms${error ? ` error=${error}` : ''}`);
    clearBody();
    const tone: Tone = error !== undefined ? 'bad' : result.failures.length > 0 ? 'warn' : 'good';
    status.textContent = '';
    body.append(notice(el('div', 'lr-stack lr-stack-tight', resultText(result, error), ...result.failures.map(failure => el('div', '', failure))), { tone }));
    finishTask(TASK_ID);
    activity.set('repair-apply', false);
    refresh();
  }

  activity.subscribe(refresh);
  refresh();

  return {
    root,
    handleBackendMessage(msg) {
      if (msg.type === 'repair_apply_result') onApplied(msg.result, msg.error);
      // A scan that was asked for again after a reconnect can answer twice.
      else if (msg.type === 'repair_scan_result' && !activity.running('repair-apply')) {
        log.info(`settings: repair scan result${msg.error ? ` error=${msg.error}` : ''}`);
        clearBody();
        if (msg.error) status.textContent = `Scan failed: ${sentence(msg.error)}`;
        else showScan(msg.summary);
        activity.set('repair-scan', false);
        refresh();
      }
    },
    onReconnect() {
      if (activity.running('repair-apply')) sendToBackend({ type: 'request_repair_result', requestId });
      if (activity.running('repair-scan')) sendToBackend({ type: 'request_repair_scan' });
    },
    destroy() { cards?.destroy(); modules?.destroy(); },
  };
}
