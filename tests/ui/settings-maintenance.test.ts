import { describe, expect, test } from 'bun:test';
import { currentTask, finishTask, startTask } from '../../src/ui/busy.js';
import type { BackendToFrontend, OrphanAssetEntry, RepairApplyResult, RepairScanSummary } from '../../src/types/messages.js';
import { answer, confirms, mount, usePage, type Harness } from './settings-harness.js';

usePage();

type ScanResult = Extract<BackendToFrontend, { type: 'orphan_scan_result' }>;
type DeleteResult = Extract<BackendToFrontend, { type: 'orphan_delete_result' }>;

const SCAN = 'Scan for leftover images';
const CARD = { characterId: 'char-0', characterName: 'Card 0', canRetranslate: true, attachedModuleCount: 1 };
const MODULE = { moduleId: 'module-0', moduleName: 'Module 0', missing: false, attachmentCount: 1 };

const orphan = (index: number, more: Partial<OrphanAssetEntry> = {}): OrphanAssetEntry =>
  ({ id: `orphan-${index}`, filename: `image ${index}.png`, mime: 'image/png', width: 10, height: 20, url: `/i/${index}`, ownerCharacterId: null, createdAt: 1, ...more });
const scanned = (orphans: readonly OrphanAssetEntry[], summary: Partial<ScanResult['summary']> = {}): ScanResult => ({
  type: 'orphan_scan_result', orphans,
  summary: { scannedTotal: 9, liveCharacterRefs: 1, liveModuleRefs: 2, liveJournalRefs: 3, charactersScanned: 1, modulesScanned: 2, elapsedMs: 5, totalOrphans: orphans.length, truncated: false, ...summary },
});
const deleted = (more: Partial<DeleteResult>): DeleteResult => ({ type: 'orphan_delete_result', requested: 2, deleted: 2, absent: 0, failed: 0, skipped: 0, skippedIds: [], ...more });
const repairSummary = (more: Partial<RepairScanSummary> = {}): RepairScanSummary => ({
  staleModuleRegex: 0, staleCharRegex: 0, deadJournals: 0, charactersToRetranslate: 0, modulesToReattach: 0, danglingModuleRefs: 0,
  cardTargets: [], moduleTargets: [], elapsedMs: 12, ...more,
});
const repairResult = (more: Partial<RepairApplyResult> = {}): RepairApplyResult => ({
  staleModuleRegexDeleted: 0, staleCharRegexDeleted: 0, deadJournalsCleared: 0, charactersRetranslated: 0, charactersSkippedLegacy: 0,
  modulesReattached: 0, modulesScrubbed: 0, failures: [], elapsedMs: 3, ...more,
});
const group = (page: Harness, name: string): HTMLElement => page.root.querySelector<HTMLElement>(`section[aria-label="${name}"]`)!;
const startButton = (page: Harness, name: string): HTMLButtonElement => group(page, name).querySelector('button')!;
const boxes = (page: Harness): HTMLInputElement[] => [...group(page, 'Leftover images').querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
const choice = (page: Harness, label: string): HTMLInputElement =>
  [...group(page, 'Repair').querySelectorAll('label')].find(node => node.querySelector('strong')?.textContent === label)!.querySelector('input')!;

describe('leftover images', () => {
  test('scan, select and delete keeps skipped images', () => {
    const page = mount();
    page.button(SCAN).click();
    expect(page.button('Scanning…').disabled).toBe(true);
    page.push({ type: 'orphan_scan_started' }, scanned([orphan(0), orphan(1)], { orphanRegexCleaned: 2, truncated: true, totalOrphans: 5 }));
    const text = group(page, 'Leftover images').textContent!;
    expect(text).toContain('2 leftover images found. Checked 9 images against 6 references in 1 character and 2 modules (5ms).');
    expect(text).toContain('Showing the newest 2 of 5.');
    expect(text).toContain('removed 2 regex rules');
    expect(page.button('Delete selected (0)').disabled).toBe(true);
    page.button('Select all').click();
    answer.confirm = false;
    page.button('Delete selected (2)').click();
    expect(page.of('delete_orphan_assets')).toHaveLength(0);
    answer.confirm = true;
    page.button('Delete selected (2)').click();
    expect(page.of('delete_orphan_assets')[0]!.imageIds).toEqual(['orphan-0', 'orphan-1']);
    page.push(deleted({ deleted: 1, skipped: 1, skippedIds: ['orphan-1'] }));
    expect(boxes(page).map(box => box.value)).toEqual(['orphan-1']);
    expect(group(page, 'Leftover images').textContent).toContain('1 leftover image found. Requested 2, deleted 1, skipped 1 (now in use).');
    expect(page.button('Delete selected (0)').disabled).toBe(true);
  });

  test('the selection is locked while deleting', () => {
    const page = mount();
    page.push(scanned([orphan(0), orphan(1)]));
    boxes(page)[0]!.click();
    page.button('Delete selected (1)').click();
    expect(boxes(page).every(box => box.disabled)).toBe(true);
    page.push(deleted({ requested: 1, deleted: 1 }));
    expect(boxes(page).map(box => [box.value, box.disabled])).toEqual([['orphan-1', false]]);
  });

  test('a partly failed delete removes nothing and asks for a new scan', () => {
    const page = mount();
    page.push(scanned([orphan(0), orphan(1)]));
    page.button('Select all').click();
    page.button('Delete selected (2)').click();
    page.push(deleted({ deleted: 1, failed: 1 }));
    expect(boxes(page)).toHaveLength(2);
    expect(group(page, 'Leftover images').textContent).toContain('Requested 2, deleted 1, failed 1. The list may be out of date. Scan again');
  });

  test('errors read cleanly and an empty scan says so', () => {
    const page = mount();
    page.push(scanned([]));
    expect(group(page, 'Leftover images').textContent).toContain('No leftover images found.');
    page.push({ ...scanned([]), error: 'An import is in progress.' });
    expect(group(page, 'Leftover images').textContent).toContain('Scan failed: An import is in progress.');
    expect(group(page, 'Leftover images').textContent).not.toContain('..');
  });

  test('entries describe missing data, and files that are not images get no preview', () => {
    const page = mount();
    page.push(scanned([orphan(0, { filename: '', mime: '', width: null, createdAt: 0, ownerCharacterId: 'character-long-id' }), orphan(1, { mime: 'audio/mpeg' })]));
    const rows = boxes(page).map(box => box.closest('label')!);
    expect(rows[0]!.textContent).toBe('(no filename)orphan-0… · was tagged for character characte…');
    expect(rows[0]!.querySelector('img')!.getAttribute('loading')).toBe('lazy');
    expect(rows[1]!.querySelector('img')).toBeNull();
  });

  test('showMaintenance opens the section and scans once', () => {
    const page = mount();
    page.panel.showMaintenance();
    page.panel.showMaintenance();
    expect(page.of('request_orphan_scan')).toHaveLength(1);
    expect(document.getElementById('lumirealm-settings-maintenance')!.hidden).toBe(false);
  });

  test('showMaintenance does not scan during another task', () => {
    const page = mount();
    startTask({ id: 'import', kind: 'import', label: 'Import' });
    page.panel.showMaintenance();
    expect(page.of('request_orphan_scan')).toHaveLength(0);
  });
});

test('a reconnect repeats running scans, and replaces a lost deletion result with a new scan', () => {
  const page = mount();
  page.button(SCAN).click();
  page.panel.onReconnect!();
  expect(page.of('request_orphan_scan')).toHaveLength(2);
  page.push(scanned([orphan(0)]));
  page.button('Select all').click();
  page.button('Delete selected (1)').click();
  page.push(scanned([orphan(0)]));
  expect(boxes(page)[0]!.disabled).toBe(true);
  page.panel.onReconnect!();
  expect(group(page, 'Leftover images').textContent).toContain('The connection dropped before the result of the deletion arrived. Scanning');
  expect(page.of('request_orphan_scan')).toHaveLength(3);
  page.push(scanned([]));
  startButton(page, 'Repair').click();
  page.panel.onReconnect!();
  expect(page.of('request_repair_scan')).toHaveLength(2);
});

describe('repair', () => {
  test('keeps large libraries compact and sends only the selected targets', () => {
    const page = mount();
    const many = <T,>(make: (index: number) => T): T[] => Array.from({ length: 120 }, (_, index) => make(index));
    page.push({ type: 'repair_scan_result', summary: repairSummary({
      charactersToRetranslate: 120,
      cardTargets: many(index => ({ ...CARD, characterId: `char-${index}`, characterName: `Card ${index}` })),
      moduleTargets: many(index => ({ ...MODULE, moduleId: `module-${index}`, moduleName: `Module ${index}` })),
    }) });
    for (const [name, first] of [['Cards (120 repairable)', 'Card 0'], ['Modules (120 in use)', 'Module 0']] as const) {
      const picker = group(page, name);
      expect(picker.querySelectorAll('button[aria-label^="Remove "]')).toHaveLength(6);
      const labels = [...picker.querySelectorAll('button')].map(node => node.textContent);
      expect(labels).toContain('+114 more');
      expect(labels.indexOf('Select all')).toBeLessThan(labels.indexOf('Clear'));
      page.button(`Remove ${first}`).click();
    }
    expect(page.button('Apply repair').disabled).toBe(true);
    choice(page, 'Force re-translate').click();
    page.button('Apply repair').click();
    const { options } = page.of('apply_repair')[0]!;
    expect(options.applyForceRetranslate).toBe(true);
    expect(options.characterIds).toHaveLength(119);
    expect(options.moduleIds).toHaveLength(119);
    expect(options.characterIds).not.toContain('char-0');
    expect(options.moduleIds).not.toContain('module-0');
  });

  test.each([false, true])('excludes other tasks while applying, failed=%p', failed => {
    const page = mount();
    page.push({ type: 'repair_scan_result', summary: repairSummary({ staleCharRegex: 1 }) });
    const apply = page.button('Apply repair');
    startTask({ id: 'module-action', kind: 'module', label: 'Delete' });
    expect(apply.disabled).toBe(true);
    finishTask('module-action');
    expect(apply.disabled).toBe(false);
    apply.click();
    expect(confirms[0]).toBe('Apply repair? This will:\n\n• delete 1 stale character regex row\n\nDeleted rows cannot be recovered.');
    expect(currentTask()?.kind).toBe('repair');
    expect(apply.getAttribute('aria-busy')).toBe('true');
    expect(startTask({ id: 'module-action', kind: 'module', label: 'Delete' })).toBe(false);
    expect(page.of('apply_repair')[0]!.options).toMatchObject({ applyStaleCharRegex: true, characterIds: [], moduleIds: [] });
    page.push({ type: 'repair_apply_result', result: repairResult({ staleCharRegexDeleted: failed ? 0 : 1 }), ...(failed ? { error: 'A repair is already in progress.' } : {}) });
    expect(currentTask()).toBeNull();
    expect(group(page, 'Repair').querySelector('[role=alert], .lr-notice')!.textContent)
      .toBe(failed ? 'Repair failed: A repair is already in progress.' : 'Repair complete (3ms): 1 character regex row deleted.');
    expect(startButton(page, 'Repair').textContent).toBe('Scan again');
    expect(startButton(page, 'Repair').disabled).toBe(false);
  });

  test('problems are listed instead of reporting success', () => {
    const page = mount();
    page.push({ type: 'repair_apply_result', result: repairResult({ charactersRetranslated: 2, failures: ['Card 1: no source', 'Dead image journals: disk full'] }) });
    const text = group(page, 'Repair').querySelector('.lr-notice')!.textContent!;
    expect(text).toContain('Repair finished with 2 problems (3ms): 2 characters re-translated.');
    expect(text).toContain('Card 1: no source');
    expect(text).toContain('Dead image journals: disk full');
  });

  test('a reconnect asks for the result of a running repair', () => {
    const page = mount();
    page.push({ type: 'repair_scan_result', summary: repairSummary({ deadJournals: 2 }) });
    page.button('Apply repair').click();
    page.panel.onReconnect!();
    expect(page.of('request_repair_result')).toEqual([{ type: 'request_repair_result', requestId: page.of('apply_repair')[0]!.requestId }]);
    page.push({ type: 'repair_scan_result', summary: repairSummary() });
    expect(currentTask()?.kind).toBe('repair');
    page.push({ type: 'repair_apply_result', result: repairResult({ deadJournalsCleared: 2 }) });
    expect(currentTask()).toBeNull();
    page.panel.onReconnect!();
    expect(page.of('request_repair_result')).toHaveLength(1);
  });

  test('a declined confirmation takes no lock', () => {
    const page = mount();
    page.push({ type: 'repair_scan_result', summary: repairSummary({ deadJournals: 2 }) });
    answer.confirm = false;
    page.button('Apply repair').click();
    expect(currentTask()).toBeNull();
    expect(page.of('apply_repair')).toHaveLength(0);
  });

  test('scan buttons follow each other and the lock in both directions', () => {
    const page = mount();
    const repair = startButton(page, 'Repair');
    page.button(SCAN).click();
    expect(repair.disabled).toBe(true);
    startTask({ id: 'import', kind: 'import', label: 'Import' });
    finishTask('import');
    expect(repair.disabled).toBe(true);
    page.push(scanned([]));
    expect(repair.disabled).toBe(false);
    repair.click();
    expect(page.button(SCAN).disabled).toBe(true);
    page.push({ type: 'repair_scan_result', summary: repairSummary(), error: 'Busy.' });
    expect(page.button(SCAN).disabled).toBe(false);
    expect(group(page, 'Repair').textContent).toContain('Scan failed: Busy.');
  });

  test('choices survive a new scan, legacy cards are not selectable, missing modules are named', () => {
    const page = mount();
    const result: BackendToFrontend = { type: 'repair_scan_result', summary: repairSummary({
      deadJournals: 1, charactersToRetranslate: 1, cardTargets: [CARD, { ...CARD, characterId: 'old', characterName: 'Old', canRetranslate: false }],
      moduleTargets: [{ moduleId: 'gone-module-id', moduleName: null, missing: true, attachmentCount: 2 }, MODULE],
    }) };
    page.push(result);
    choice(page, 'Dead image journals').click();
    page.push(result);
    expect(choice(page, 'Dead image journals').checked).toBe(false);
    expect(group(page, 'Cards (1 repairable)').textContent).toContain('1 legacy card cannot be repaired.');
    expect(group(page, 'Cards (1 repairable)').querySelectorAll('button[aria-label^="Remove "]')).toHaveLength(1);
    choice(page, 'Force re-translate').click();
    expect(page.button('Remove Missing module gone-mod…')).toBeDefined();
    page.button('Apply repair').click();
    expect(confirms[0]).toContain('• re-translate 1 selected character + refresh 1 selected module attachment + scrub 2 dangling refs (slow)');
    expect(page.of('apply_repair')[0]!.options.applyDeadJournals).toBe(false);
  });
});

test('results are accepted without requestAnimationFrame, and destroy is safe mid-scan', () => {
  delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  const page = mount();
  page.push({ type: 'repair_scan_result', summary: repairSummary({ staleCharRegex: 1 }) });
  page.button(SCAN).click();
  const before = page.sent.length;
  expect(() => page.panel.destroy()).not.toThrow();
  startTask({ id: 'import', kind: 'import', label: 'Import' });
  expect(page.sent).toHaveLength(before);
});
