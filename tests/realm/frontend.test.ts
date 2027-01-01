import { afterEach, beforeEach, expect, test } from 'bun:test';
import { finishTask, startTask } from '../../src/ui/busy.js';
import { CARD, createRealmHarness, type RealmHarness } from './realm-harness.js';

const ID = '7f3c9a10-52be-4d1e-9f00-1234567890ab';
let h: RealmHarness;
let starts: string[];
let accept: boolean | void;

beforeEach(() => {
  starts = [];
  accept = undefined;
  h = createRealmHarness(label => { starts.push(label); return accept; });
  h.realm.open();
  h.reply([CARD]);
});
afterEach(async () => {
  finishTask('other');
  await h.dispose();
});

const downloads = () => h.sent.filter(msg => msg.type === 'realm_download');
const detail = () => document.querySelector('section[aria-label="Example"]');
const link = () => document.querySelector<HTMLInputElement>('form input');
const submit = () => link()!.form!.dispatchEvent(new h.win.Event('submit', { cancelable: true }) as unknown as Event);
function openLink(value: string): void {
  h.control('Import by link').click();
  h.type(link()!, value);
}
function downloadReply(ok: boolean, error?: string, requestId = downloads().at(-1)!.requestId): void {
  h.realm.handleBackendMessage({ type: 'realm_download_started', requestId, ok, id: CARD.id, ...(error ? { error } : {}) });
}

test('importing keeps the browser open and returns to the results once downloaded', () => {
  h.cards()[0]!.click();
  h.control('Import to Lumiverse').click();
  expect(starts).toEqual(['Example']);
  expect(downloads()).toEqual([{ type: 'realm_download', requestId: expect.stringMatching(/^download-/), id: CARD.id }]);
  expect(h.control('Downloading…').disabled).toBe(true);
  downloadReply(true);
  expect(h.realm.isOpen()).toBe(true);
  expect(detail()).toBeNull();
  expect(h.text()).toContain('Downloaded. Translating now.');
  downloadReply(false, 'Translation failed');
  expect(document.querySelector('[role=alert]')!.textContent).toBe('Translation failed');
});

test('a failed download reports over the character page, which stays open for a retry', () => {
  h.cards()[0]!.click();
  h.control('Import to Lumiverse').click();
  downloadReply(false, 'Ignored', 'download-other');
  expect(h.text()).not.toContain('Ignored');
  downloadReply(false);
  expect(h.text()).toContain('Download failed');
  expect(detail()).not.toBeNull();
  expect(h.control('Import to Lumiverse').disabled).toBe(false);
});

test('a refused import sends nothing and says so', () => {
  accept = false;
  h.cards()[0]!.click();
  h.control('Import to Lumiverse').click();
  expect(downloads()).toHaveLength(0);
  expect(h.text()).toContain('Another import is running.');
});

test('the import button follows the busy lock and names what it waits for', () => {
  h.cards()[0]!.click();
  startTask({ id: 'other', kind: 'module', label: 'Example module' });
  expect(h.control('Import to Lumiverse').disabled).toBe(true);
  expect(h.text()).toContain('Waiting for Example module to finish.');
  finishTask('other');
  expect(h.control('Import to Lumiverse').disabled).toBe(false);
  expect(h.text()).not.toContain('Waiting for');
});

test('importing by link sends the id and closes the form', () => {
  openLink(`realm.risuai.net/character/${ID}`);
  submit();
  expect(starts).toEqual([`RisuRealm character ${ID}`]);
  expect(downloads()).toMatchObject([{ id: ID }]);
  expect(link()).toBeNull();
});

test('an unusable link is explained in the form and sends nothing', () => {
  openLink('not a link');
  submit();
  expect(link()!.form!.querySelector('[role=alert]')!.textContent).toContain('That is not a RisuRealm link or character ID.');
  expect(link()!.getAttribute('aria-invalid')).toBe('true');
  expect(downloads()).toHaveLength(0);
  h.type(link()!, 'x');
  expect(link()!.getAttribute('aria-invalid')).toBe('false');
});

test('a link submitted during another task keeps the form, its text and Escape working', () => {
  startTask({ id: 'other', kind: 'repair', label: 'Repair' });
  openLink(ID);
  submit();
  expect(h.text()).toContain('Waiting for Repair to finish.');
  finishTask('other');
  expect(link()!.value).toBe(ID);
  expect(downloads()).toHaveLength(0);
  h.key(link()!, 'Escape');
  expect(link()).toBeNull();
});

test('unrelated updates keep the typed link, the character page and its scroll position', () => {
  h.control('Recent').click();
  openLink('half typed');
  const input = link();
  h.cards()[0]!.click();
  const page = detail()!;
  const scroller = page.querySelector('[role=region]')!;
  scroller.scrollTop = 120;
  h.reply([CARD]);
  startTask({ id: 'other', kind: 'import', label: 'Other' });
  finishTask('other');
  expect(detail()).toBe(page);
  expect(scroller.isConnected && scroller.scrollTop).toBe(120);
  expect(link()).toBe(input);
  expect(link()!.value).toBe('half typed');
});

test('Escape closes one layer at a time and then leaves the event alone', () => {
  let reached = 0;
  document.addEventListener('keydown', () => { reached++; });
  openLink('text');
  h.cards()[0]!.click();
  expect(h.key(document.body, 'Escape')).toBe(false);
  expect(detail()).toBeNull();
  expect(link()).not.toBeNull();
  expect(h.key(document.body, 'Escape')).toBe(false);
  expect(link()).toBeNull();
  expect(reached).toBe(0);
  expect(h.key(document.body, 'Escape')).toBe(true);
  expect(reached).toBe(1);
  expect(h.realm.isOpen()).toBe(true);
});

test('the character page takes focus and Back returns it to the card', () => {
  h.cards()[0]!.focus();
  h.cards()[0]!.click();
  expect(document.activeElement).toBe(h.control('Back'));
  h.control('Back').click();
  expect(document.activeElement).toBe(h.cards()[0]!);
});

test('the share link is shown when it cannot be copied', () => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined });
  try {
    h.cards()[0]!.click();
    h.control('Copy share link').click();
    expect(h.text()).toContain('https://realm.risuai.net/character/card-1');
    expect(detail()).not.toBeNull();
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

test('a lookup reply opens the browser on that card, and failures need an open browser', () => {
  h.realm.close();
  h.realm.handleBackendMessage({ type: 'realm_info_result', requestId: 'any', ok: false, error: 'Gone' });
  expect(h.text()).not.toContain('Gone');
  h.realm.handleBackendMessage({ type: 'realm_info_result', requestId: 'any', ok: true, info: CARD });
  expect(h.realm.isOpen()).toBe(true);
  expect(detail()).not.toBeNull();
});

test('a full host is reported when the browser cannot open', () => {
  h.realm.close();
  h.host.full = true;
  h.realm.open();
  expect(h.realm.isOpen()).toBe(false);
  expect(h.errors).toHaveLength(1);
  expect(document.querySelector('[role=status]')!.textContent).toContain('RisuRealm could not open.');
});

test('destroy closes the browser and ignores later replies', () => {
  h.realm.destroy();
  expect(h.realm.isOpen()).toBe(false);
  h.realm.handleBackendMessage({ type: 'realm_info_result', requestId: 'any', ok: true, info: CARD });
  h.realm.open();
  expect(h.realm.isOpen()).toBe(false);
});

test('focus returns to the card after a download and to Import after a failure', () => {
  // Browsers move focus to the body when the focused button is disabled, which happy-dom does not.
  const drop = () => (document.activeElement as HTMLElement).blur();
  h.cards()[0]!.click();
  const importButton = h.control('Import to Lumiverse');
  importButton.focus();
  importButton.click();
  drop();
  startTask({ id: 'other', kind: 'import', label: 'Example' });
  downloadReply(false);
  expect(document.activeElement).toBe(document.body);
  finishTask('other');
  expect(document.activeElement).toBe(importButton);
  importButton.click();
  drop();
  downloadReply(true);
  expect(document.activeElement).toBe(h.cards()[0]!);
});

test('Escape works from the host title bar but not from another dialog', () => {
  const root = h.results().closest('[role=dialog]')!.parentElement!;
  const layer = document.body.appendChild(document.createElement('div'));
  const close = layer.appendChild(document.createElement('button'));
  layer.append(root);
  const other = document.body.appendChild(document.createElement('div'));
  const otherClose = other.appendChild(document.createElement('button'));
  other.appendChild(document.createElement('div')).dataset['spindleModal'] = 'other';
  h.cards()[0]!.click();
  expect(h.key(otherClose, 'Escape')).toBe(true);
  expect(detail()).not.toBeNull();
  expect(h.key(close, 'Escape')).toBe(false);
  expect(detail()).toBeNull();
});

test('giving up on a download in the progress window frees the browser', () => {
  accept = undefined;
  h.cards()[0]!.click();
  h.control('Import to Lumiverse').click();
  startTask({ id: 'other', kind: 'import', label: 'Example' });
  expect(h.control('Downloading…').disabled).toBe(true);
  finishTask('other');
  h.control('Import to Lumiverse').click();
  expect(downloads()).toHaveLength(2);
});
