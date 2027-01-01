import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { setupHostServices } from '../../src/host-services/client.js';
import { deletePrompt, describeFailures, mediaKind, rangeBetween, splitFileName, uniqueName } from '../../src/ui/inspect/asset-model.js';
import { asset, C1, card, confirms, dialogs, isShown, M1, mod, mount, wait, type Harness } from './inspect-harness.js';

let h: Harness;
const NAMES = ['a1', 'a2', 'bg_1', 'bg_2', 'c1', 'c2'];
const assets = (...names: string[]) => names.map(name => asset(name));
const tile = (name: string): HTMLElement => h.root.querySelector<HTMLElement>(`[data-asset="${name}"]`)!;
const picture = (name: string): HTMLElement => tile(name).querySelector('img')!;
const search = (): HTMLInputElement => h.root.querySelector<HTMLInputElement>('[type=search]')!;
const filter = async (text: string): Promise<void> => { h.type(search(), text); await wait(110); };
const selectedNames = (): string[] => [...h.root.querySelectorAll<HTMLInputElement>('[data-asset] [type=checkbox]')].filter(node => node.checked)
  .map(node => node.closest<HTMLElement>('[data-asset]')!.dataset['asset']!).sort();
const click = (target: Element, shiftKey = false): void => { target.dispatchEvent(new h.win.MouseEvent('click', { bubbles: true, cancelable: true, shiftKey }) as never); };
function pointer(target: Element, type: string, pointerType: string, x = 0): void {
  const event = new h.win.Event(type, { bubbles: true });
  Object.assign(event, { pointerType, clientX: x, clientY: 0 });
  target.dispatchEvent(event as never);
}
const startSelecting = (): void => h.control('Select assets').click();

beforeEach(async () => {
  h = mount();
  h.cards(card('c1'), card('c2'));
  h.modules([mod('m1')]);
  h.pick('module::m1');
  // The picker focuses its search field one frame after opening.
  await wait(5);
  h.data(M1, { assets: assets(...NAMES) });
});
afterEach(() => { h.close(); });

describe('browsing', () => {
  test('previews by extension and opens the file in a new tab', () => {
    h.data(M1, { assets: [asset('clip', 'MP4'), asset('song', 'ogg'), asset('pic', 'webp', true)] });
    expect(tile('clip').querySelector('video')!.getAttribute('src')).toBe('/api/v1/images/clip');
    expect(tile('clip').querySelector('img')).toBeNull();
    expect(tile('song').querySelector('audio')).not.toBeNull();
    expect(picture('pic').getAttribute('alt')).toBe('pic');
    expect(tile('pic').textContent).toContain('webp · multi');
    const link = tile('pic').querySelector('a')!;
    expect([link.getAttribute('href'), link.target, link.rel]).toEqual(['/api/v1/images/pic', '_blank', 'noopener noreferrer']);
    expect([mediaKind('ts'), mediaKind('weba'), mediaKind(undefined)]).toEqual(['video', 'audio', 'image']);
  });

  test('filters by name, counts, and keeps the search field through pushes', async () => {
    const input = search();
    expect(input.placeholder).toBe('Search 6 assets…');
    input.focus();
    await filter(' BG_ ');
    expect(h.text()).toContain('2 of 6');
    expect(tile('a1')).toBeNull();
    h.data(M1, { assets: assets(...NAMES, 'bg_3') });
    expect(search()).toBe(input);
    expect(document.activeElement).toBe(input);
    expect(h.text()).toContain('3 of 7');
    await filter('zzz');
    expect(h.text()).toContain('No matches for "zzz"');
    expect(h.maybe('Add')).not.toBeNull();
  });

  test('an empty source still offers adding', () => {
    h.data(M1, { assets: [] });
    expect(h.text()).toContain('No assets');
    expect(h.maybe('Add')).not.toBeNull();
  });

  test('S-13: selecting, pushes and status changes keep mounted tiles and the scroll container', () => {
    const before = NAMES.map(tile);
    const scroller = before[0]!.parentElement!.parentElement!;
    startSelecting();
    click(picture('a1'));
    h.data(M1, { assets: assets(...NAMES.slice(1)) });
    expect(NAMES.slice(1).map(tile)).toEqual(before.slice(1));
    expect(tile('a2').parentElement!.parentElement).toBe(scroller);
    expect(tile('a1')).toBeNull();
  });

  test('a file added in the middle is also in the middle of the tab order', () => {
    h.data(M1, { assets: assets('a1', 'a2', 'b', 'bg_1') });
    expect([...h.root.querySelectorAll<HTMLElement>('[data-asset]')].map(node => node.dataset['asset'])).toEqual(['a1', 'a2', 'b', 'bg_1']);
  });
});

describe('rename', () => {
  const input = (): HTMLInputElement => h.root.querySelector<HTMLInputElement>('[data-asset] [type=text]')!;
  const start = (name: string): void => h.control(`Rename "${name}"`).click();

  test('sends the exact message and closes when the new name arrives', () => {
    start('a1');
    expect(input().value).toBe('a1');
    expect(document.activeElement).toBe(input());
    h.type(input(), '  new ');
    h.control('Save', tile('a1')).click();
    expect(h.sent.at(-1)).toEqual({ type: 'rename_asset', oldName: 'a1', newName: 'new', source: M1 });
    expect(input().readOnly).toBe(true);
    h.data(M1, { assets: assets('a2', 'new') });
    expect(input()).toBeNull();
  });

  test('uses the character source for characters', () => {
    h.pick('character::c1');
    h.data(C1, { assets: assets('a1') });
    h.section('Assets');
    start('a1');
    h.type(input(), 'x');
    h.key(input(), 'Enter');
    expect(h.sent.at(-1)).toEqual({ type: 'rename_asset', oldName: 'a1', newName: 'x', source: C1 });
  });

  test('unchanged, empty and cancelled names send nothing', () => {
    for (const end of [() => h.key(input(), 'Enter'), () => { h.type(input(), ' '); h.key(input(), 'Enter'); }, () => h.key(input(), 'Escape'), () => h.control('Cancel').click()]) {
      start('a1');
      end();
      expect(input()).toBeNull();
    }
    expect(h.ofType('rename_asset')).toEqual([]);
  });

  test('S-7: a refused rename says why and keeps the text', () => {
    start('a1');
    h.type(input(), 'other');
    h.key(input(), 'Enter');
    h.push({ type: 'error', request: 'rename_asset', message: 'rename_asset: asset "other" already exists' });
    expect(tile('a1').querySelector('[role=alert]')!.textContent).toBe('asset "other" already exists');
    expect(input().value).toBe('other');
    expect(input().readOnly).toBe(false);
  });

  test('a rename cut off by a lost connection can be sent again', () => {
    start('a1');
    h.type(input(), 'other');
    h.key(input(), 'Enter');
    h.panel.onReconnect!();
    expect(tile('a1').querySelector('[role=alert]')!.textContent).toContain('connection dropped');
    h.key(input(), 'Enter');
    expect(h.ofType('rename_asset').length).toBe(2);
  });

  test('S-7: a name that is already listed is refused before sending', () => {
    start('a1');
    h.type(input(), 'a2');
    h.key(input(), 'Enter');
    expect(h.ofType('rename_asset')).toEqual([]);
    expect(tile('a1').querySelector('[role=alert]')!.textContent).toContain('taken');
  });

  test('S-8: typed text and focus survive pushes', () => {
    start('a2');
    const field = input();
    h.type(field, 'half typ');
    h.data(M1, { assets: assets('a0', ...NAMES) });
    expect(input()).toBe(field);
    expect(field.value).toBe('half typ');
    expect(document.activeElement).toBe(field);
  });
});

describe('selection', () => {
  test('clicks toggle, media and buttons do not, and leaving clears', () => {
    h.data(M1, { assets: [...assets('a1', 'a2'), asset('clip', 'mp4')] });
    click(picture('a1'));
    expect(h.text()).not.toContain('1 selected');
    startSelecting();
    click(picture('a1'));
    click(tile('clip').querySelector('video')!);
    expect(h.text()).toContain('1 selected');
    click(picture('a1'));
    expect(h.control('Delete 0').disabled).toBe(true);
    click(picture('a2'));
    h.control('Leave selection mode').click();
    startSelecting();
    expect(h.text()).toContain('0 selected');
  });

  test('the checkbox selects, and shift extends from the last one', () => {
    startSelecting();
    h.root.querySelector<HTMLInputElement>('[aria-label="Select a2"]')!.click();
    click(h.root.querySelector('[aria-label="Select c1"]')!, true);
    expect(selectedNames()).toEqual(['a2', 'bg_1', 'bg_2', 'c1']);
  });

  test('S-17: the range starts from the same asset after the list changed', () => {
    startSelecting();
    click(picture('bg_1'));
    h.data(M1, { assets: assets('a0', ...NAMES) });
    click(picture('bg_2'), true);
    expect(selectedNames()).toEqual(['bg_1', 'bg_2']);
    expect(rangeBetween(['x', 'y'], 'gone', 'y')).toBeNull();
  });

  test('touch hold selects, then extends, and the click that follows is swallowed', async () => {
    pointer(picture('a1'), 'pointerdown', 'touch');
    await wait(480);
    pointer(picture('a1'), 'pointerup', 'touch');
    click(picture('a1'));
    expect(h.text()).toContain('1 selected');
    pointer(picture('bg_1'), 'pointerdown', 'touch');
    await wait(480);
    expect(selectedNames()).toEqual(['a1', 'a2', 'bg_1']);
  });

  test('scrolling and mouse holds do not select', async () => {
    pointer(picture('a1'), 'pointerdown', 'touch');
    pointer(picture('a1'), 'pointermove', 'touch', 60);
    await wait(480);
    pointer(picture('a1'), 'pointerdown', 'mouse');
    await wait(480);
    expect(h.maybe('Select assets')).not.toBeNull();
  });

  test('S-16: Escape leaves selection only when the view is visible and the user is not elsewhere', () => {
    startSelecting();
    const outside = document.createElement('input');
    document.body.append(outside);
    h.key(outside, 'Escape');
    h.root.hidden = true;
    h.key(document.body, 'Escape');
    h.root.hidden = false;
    expect(h.maybe('Leave selection mode')).not.toBeNull();
    h.key(document.body, 'Escape');
    expect(h.maybe('Leave selection mode')).toBeNull();
  });

  test('leaving the section ends selection', () => {
    startSelecting();
    h.section('Lore');
    h.section('Assets');
    expect(h.maybe('Select assets')).not.toBeNull();
  });
});

describe('delete', () => {
  test('one asset: confirmed, declined, and worded for one', () => {
    dialogs.answer = false;
    h.control('Remove "a1" from the asset list').click();
    expect(h.ofType('delete_assets')).toEqual([]);
    dialogs.answer = true;
    h.control('Remove "a1" from the asset list').click();
    expect(h.sent.at(-1)).toEqual({ type: 'delete_assets', assetNames: ['a1'], source: M1 });
    expect(confirms[0]).toStartWith('Delete this asset?\n\n  a1\n');
    expect(tile('a1')).not.toBeNull();
  });

  test('a filtered select-all deletes exactly the matches', async () => {
    await filter('bg_');
    startSelecting();
    h.control('Select all 2 matching').click();
    h.control('Delete 2').click();
    expect(h.sent.at(-1)).toEqual({ type: 'delete_assets', assetNames: ['bg_1', 'bg_2'], source: M1 });
    expect(h.maybe('Select assets')).not.toBeNull();
  });

  test('all matches can be deleted without selecting', async () => {
    await filter('bg_');
    h.control('Delete all 2 matching').click();
    expect(h.ofType('delete_assets')[0]!.assetNames).toEqual(['bg_1', 'bg_2']);
  });

  test('S-18: deleting one asset keeps the rest of the selection', () => {
    startSelecting();
    click(picture('a1'));
    click(picture('c1'));
    h.control('Remove "a1" from the asset list').click();
    expect(h.text()).toContain('2 selected');
    h.data(M1, { assets: assets(...NAMES.slice(1)) });
    expect(h.text()).toContain('1 selected');
    expect(selectedNames()).toEqual(['c1']);
  });

  test('S-7: a failed delete is shown', () => {
    h.control('Remove "a1" from the asset list').click();
    h.push({ type: 'error', request: 'delete_assets', message: 'delete_assets: module m1 not in library' });
    expect([...h.root.querySelectorAll('[role=alert]')].find(isShown)!.textContent).toContain('Could not delete 1 asset: module m1 not in library.');
  });

  test('S-19: prompts', () => {
    expect(deletePrompt(['a', 'b', 'c', 'd', 'e', 'f', 'g'], { kind: 'selected' })).toStartWith('Delete 7 selected assets?\n\n  a\n  b\n  c\n  d\n  e\n  …and 2 more\n');
    expect(deletePrompt(['a'], { kind: 'matching', query: 'q' })).toStartWith('Delete 1 asset matching "q"?');
  });
});

describe('upload', () => {
  let dispose: () => void;
  let failFor: string[];
  const fileInput = (): HTMLInputElement => document.querySelector<HTMLInputElement>('[type=file]')!;
  const file = (name: string, size = 4): File => size > 100 ? { name, size } as File : new File(['data'], name, { type: 'image/png' });
  async function choose(...files: File[]): Promise<void> {
    const input = fileInput();
    Object.defineProperty(input, 'files', { configurable: true, value: files });
    input.dispatchEvent(new h.win.Event('change') as never);
    for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve));
    await wait();
  }

  beforeEach(() => {
    failFor = [];
    let receive: (msg: unknown) => void = () => {};
    dispose = setupHostServices({
      onBackendMessage(listener: (msg: unknown) => void) { receive = listener; return () => {}; },
      sendToBackend(raw: unknown) {
        const msg = raw as { requestId: string; operation: string; input: { name?: string; offset?: number } };
        const value = msg.operation === 'file.create' ? { fileId: 'f' } : msg.operation === 'file.write' ? 4
          : msg.operation === 'image.upload' ? `img-${msg.input.name}` : null;
        const failed = msg.operation === 'image.upload' && failFor.includes(msg.input.name!);
        queueMicrotask(() => receive({ type: 'host_service_reply', requestId: msg.requestId, ok: !failed, ...(failed ? { error: 'bad file' } : { value }) }));
      },
    } as never);
  });
  afterEach(() => dispose());

  test('adds files under unique names and clears its status on the push', async () => {
    h.control('Add').click();
    expect(fileInput().multiple).toBe(true);
    expect(fileInput().accept).toBe('image/*,video/*,audio/*');
    await choose(file('a1.PNG'), file('a1.png'), file('.png'));
    expect(h.sent.at(-1)).toEqual({ type: 'add_assets', source: M1, entries: [
      { assetName: 'a1 (2)', imageId: 'img-a1.PNG', ext: 'png' }, { assetName: 'a1 (3)', imageId: 'img-a1.png', ext: 'png' }, { assetName: '.png', imageId: 'img-.png' },
    ] });
    expect(h.text()).toContain('Saving 3 assets…');
    h.data(M1, { assets: assets(...NAMES, 'a1 (2)') });
    expect(h.text()).not.toContain('Saving');
    expect(document.querySelector('[type=file]')).toBeNull();
  });

  test('S-14: files go to the source that was shown when the picker opened', async () => {
    h.control('Add').click();
    h.pick('character::c1');
    await choose(file('a1.png'));
    expect(h.sent.at(-1)).toEqual({ type: 'add_assets', source: M1, entries: [{ assetName: 'a1 (2)', imageId: 'img-a1.png', ext: 'png' }] });
    h.data(C1);
    h.section('Assets');
    expect(h.text()).not.toContain('Saving');
  });

  test('S-15: a partly failed batch ends with what was added and what failed', async () => {
    failFor = ['bad.png'];
    h.control('Add').click();
    await choose(file('good.png'), file('bad.png'), file('huge.png', 60 * 1024 * 1024));
    expect(h.ofType('add_assets')[0]!.entries.map(item => item.assetName)).toEqual(['good']);
    h.data(M1, { assets: assets(...NAMES, 'good') });
    expect(h.text()).toContain('Added 1 asset. 2 failed: "huge.png" (60.0 MB > 50 MB), "bad.png" (bad file).');
    h.control('Dismiss').click();
    expect(h.text()).not.toContain('Added 1 asset');
  });

  test('nothing is sent when every file fails, is too large, or none was chosen', async () => {
    failFor = ['bad.png'];
    h.control('Add').click();
    await choose(file('bad.png'));
    expect(h.text()).toContain('All 1 upload failed. "bad.png" (bad file).');
    h.control('Add').click();
    await choose(file('huge.png', 60 * 1024 * 1024));
    expect(h.text()).toContain('1 file skipped, all over 50 MB.');
    h.control('Add').click();
    await choose();
    expect(h.ofType('add_assets')).toEqual([]);
  });

  test('names and failure lists', () => {
    expect([splitFileName('a.b.JPG'), splitFileName('.png'), splitFileName('x')]).toEqual([{ name: 'a.b', ext: 'jpg' }, { name: '.png' }, { name: 'x' }]);
    expect(uniqueName('a', new Set(['a', 'a (2)']))).toBe('a (3)');
    expect(describeFailures(['1', '2', '3', '4', '5'].map(name => ({ file: name, reason: 'r' })))).toBe('"1" (r), "2" (r), "3" (r), and 2 more. The browser console lists them all.');
  });
});
