import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import type { RealmSort } from '../../src/realm/messages.js';
import { CARD, createRealmHarness, type RealmHarness } from './realm-harness.js';

let h: RealmHarness;
beforeEach(() => {
  h = createRealmHarness();
  h.realm.open();
  h.reply([CARD]);
});
afterEach(() => h.dispose());

const scroller = () => h.results().parentElement!;
const search = () => h.control<HTMLInputElement>('Search RisuRealm');
const pageInput = () => h.control<HTMLInputElement>('Page number');
const searches = () => h.sent.filter(msg => msg.type === 'realm_search');

test('the first search is sent in full and shows loading, not an empty state', async () => {
  await h.dispose();
  h = createRealmHarness();
  h.realm.open();
  const { requestId, ...rest } = h.sent[0]!;
  expect(requestId).toMatch(/^search-/);
  expect(rest as unknown).toEqual({ type: 'realm_search', search: '', page: 0, nsfw: false, sort: 'recommended' });
  expect(h.text()).toContain('Loading…');
  expect(h.text()).not.toContain('No characters found.');
  h.realm.open();
  expect(h.host.modals).toBe(1);
  h.reply([]);
  expect(h.text()).toContain('No characters found.');
});

test('keeps existing cards and scroll until successful results arrive', () => {
  const previous = h.cards()[0];
  scroller().scrollTop = 300;
  h.control('Recent').click();
  expect(h.cards()[0]).toBe(previous!);
  expect(scroller().scrollTop).toBe(300);
  expect(h.results().getAttribute('aria-busy')).toBe('true');
  expect(h.results().hasAttribute('inert')).toBe(true);
  expect(h.control('Next page').disabled).toBe(false);
  h.reply([{ ...CARD, id: 'card-2', name: 'Replacement' }]);
  expect(scroller().scrollTop).toBe(0);
  expect(h.results().getAttribute('aria-busy')).toBe('false');
  const replacement = h.cards()[0]!;
  expect(replacement.textContent).toContain('Replacement');
  replacement.click();
  expect(h.cards()[0]).toBe(replacement);
});

test('ignores stale results even after the latest search has completed', () => {
  h.control('Recent').click();
  const stale = h.sent.at(-1)!.requestId;
  h.control('Trending').click();
  h.reply([{ ...CARD, name: 'Newest' }]);
  h.reply([{ ...CARD, name: 'Stale' }], { requestId: stale });
  expect(h.cards()[0]!.textContent).toContain('Newest');
});

test('a failed search keeps the cards and can be retried directly', () => {
  h.control('Recent').click();
  h.reply([CARD]);
  const previous = h.cards()[0];
  h.control('Next page').click();
  h.reply([], { error: 'Connection failed' });
  expect(h.cards()[0]).toBe(previous!);
  expect(h.text()).toContain('Connection failed. Previous results are still shown.');
  h.control('Try again').click();
  expect(h.sent.at(-1)).toMatchObject({ sort: '', page: 1 });
  h.reply([], { error: 'Connection failed' });
  const count = h.sent.length;
  h.key(pageInput(), 'Enter');
  expect(h.sent).toHaveLength(count + 1);
  expect(h.sent.at(-1)).toMatchObject({ page: 1 });
  h.reply([]);
  expect(h.control('Previous page').disabled).toBe(false);
  expect(h.control('Next page').disabled).toBe(true);
  h.control('Previous page').click();
  expect(h.sent.at(-1)).toMatchObject({ page: 0 });
});

test('sort and NSFW choices reset the page and never combine Recommended with NSFW', () => {
  const nsfw = h.control<HTMLInputElement>('NSFW');
  const selected = () => document.querySelector('[role=tab][aria-selected=true]')!.textContent;
  nsfw.click();
  expect(h.sent.at(-1)).toMatchObject({ sort: 'trending', nsfw: true, page: 0 });
  expect(selected()).toBe('Trending');
  h.control('Recommended').click();
  expect(h.sent.at(-1)).toMatchObject({ sort: 'recommended', nsfw: false });
  expect(nsfw.checked).toBe(false);
  h.control('Downloads').click();
  h.control('Downloads').click();
  expect(h.sent.at(-1)).toMatchObject({ sort: 'recommended' });
});

test('choosing Random again asks for another random set', () => {
  h.control('Random').click();
  h.reply([CARD]);
  const count = h.sent.length;
  h.control('Random').click();
  expect(h.sent).toHaveLength(count + 1);
  expect(h.sent.at(-1)).toMatchObject({ sort: 'random', page: 0 });
});

test('changing filters cancels an earlier search debounce', async () => {
  h.type(search(), 'query');
  h.control('Trending').click();
  const count = h.sent.length;
  await Bun.sleep(400);
  expect(h.sent).toHaveLength(count);
  expect(h.sent.at(-1)).toMatchObject({ search: 'query', sort: 'trending' });
});

test('paging waits for a typed query to start on its first page', async () => {
  h.control('Recent').click();
  h.reply([CARD]);
  h.control('Next page').click();
  h.reply([CARD]);
  h.type(search(), ' new query');
  expect(h.control('Previous page').disabled).toBe(true);
  expect(h.control('Next page').disabled).toBe(true);
  expect(pageInput().disabled).toBe(true);
  await Bun.sleep(400);
  expect(h.sent.at(-1)).toMatchObject({ search: ' new query', page: 0 });
});

test('Enter and the search button search at once, but confirming composed text does not', () => {
  h.type(search(), '한국');
  const count = h.sent.length;
  h.key(search(), 'Enter', { isComposing: true });
  h.key(search(), 'Enter', { keyCode: 229 });
  expect(h.sent).toHaveLength(count);
  h.key(search(), 'Enter');
  expect(h.sent.at(-1)).toMatchObject({ search: '한국', sort: '' });
  h.control('Search').click();
  expect(h.sent).toHaveLength(count + 2);
});

test('closing cancels a pending search and reopening runs it', async () => {
  const count = h.sent.length;
  h.type(search(), 'later');
  h.realm.close();
  await Bun.sleep(400);
  expect(h.sent).toHaveLength(count);
  h.realm.open();
  expect(search().value).toBe('later');
  expect(h.sent).toHaveLength(count + 1);
  expect(h.sent.at(-1)).toMatchObject({ search: 'later', sort: '' });
});

test('reopening shows the results in memory without another search', () => {
  h.realm.close();
  expect(h.realm.isOpen()).toBe(false);
  const count = h.sent.length;
  h.realm.open();
  expect(h.cards()).toHaveLength(1);
  expect(h.sent).toHaveLength(count);
});

test('grid preference keeps cards mounted, saves the choice and survives reopening', async () => {
  const previous = h.cards()[0];
  const count = h.sent.length;
  const toggle = h.control('Switch to grid view');
  const before = toggle.innerHTML;
  toggle.click();
  expect(toggle.disabled).toBe(true);
  await Bun.sleep(0);
  expect(toggle.disabled).toBe(false);
  expect(toggle.title).toBe('Switch to default view');
  expect(toggle.getAttribute('aria-label')).toBe(toggle.title);
  expect(toggle.innerHTML).not.toBe(before);
  expect(h.results().dataset['view']).toBe('grid');
  expect(h.cards()[0]).toBe(previous!);
  expect(h.host.saved).toBe('grid');
  h.realm.close();
  h.realm.open();
  h.control('Switch to default view').click();
  await Bun.sleep(0);
  expect(h.host.saved).toBe('default');
  expect(h.sent).toHaveLength(count);
});

test('loads the saved view without sending another search', async () => {
  const count = h.sent.length;
  h.viewRead.resolve('grid');
  await Bun.sleep(0);
  expect(h.control('Switch to default view')).toBeDefined();
  expect(h.sent).toHaveLength(count);
});

test('a late preference read cannot override or complain about a newer choice', async () => {
  h.control('Switch to grid view').click();
  await Bun.sleep(0);
  h.viewRead.reject(new Error('Unavailable'));
  await Bun.sleep(0);
  expect(h.control('Switch to default view')).toBeDefined();
  expect(h.text()).not.toContain('Could not load the saved view');
});

test('a preference save failure is visible, also without results, and can be dismissed', async () => {
  h.control('Recent').click();
  h.reply([]);
  h.host.saveError = new Error('Unavailable');
  const toggle = h.control('Switch to grid view');
  toggle.click();
  await Bun.sleep(0);
  expect(toggle.disabled).toBe(false);
  expect(h.text()).toContain('Could not save the view preference.');
  h.control('Dismiss').click();
  expect(h.text()).not.toContain('Could not save');
});

test('a preference read failure is logged once and shown', async () => {
  h.viewRead.reject(new Error('Settings unavailable'));
  await Bun.sleep(0);
  expect(h.errors).toHaveLength(1);
  expect(h.text()).toContain('Could not load the saved view preference.');
});

test.each(['read', 'save'])('ignores a preference %s rejected after destroy', async kind => {
  h.host.saveError = new Error('SETTINGS_BRIDGE_DISPOSED');
  if (kind === 'save') h.control('Switch to grid view').click();
  h.realm.destroy();
  if (kind === 'read') h.viewRead.reject(h.host.saveError);
  await Bun.sleep(0);
  expect(h.errors).toHaveLength(0);
});

test('page entry is one-based and resets scroll only on success', () => {
  h.control('Recent').click();
  h.reply([CARD]);
  scroller().scrollTop = 200;
  pageInput().value = '7';
  expect(h.key(pageInput(), 'Enter')).toBe(false);
  expect(h.sent.at(-1)).toMatchObject({ page: 6 });
  expect(pageInput().disabled).toBe(false);
  expect(scroller().scrollTop).toBe(200);
  h.reply([CARD]);
  expect(pageInput().value).toBe('7');
  expect(scroller().scrollTop).toBe(0);
  const count = h.sent.length;
  h.key(pageInput(), 'Enter');
  expect(h.sent).toHaveLength(count);
});

test.each(['', '0', '-1', '1.5', '9007199254740992'])('rejects invalid page input %s', value => {
  h.control('Recent').click();
  h.reply([CARD]);
  pageInput().value = value;
  const count = h.sent.length;
  h.key(pageInput(), 'Enter');
  expect(h.sent).toHaveLength(count);
  expect(pageInput().validationMessage).not.toBe('');
  h.type(pageInput(), '2');
  expect(pageInput().validationMessage).toBe('');
});

test('toolbar and paging sit outside the results scroller', () => {
  expect(scroller().contains(search())).toBe(false);
  expect(scroller().contains(pageInput())).toBe(false);
});

test.each(['Recommended', 'Random'])('paging stays visible but inactive for %s', sort => {
  h.control(sort).click();
  h.reply([CARD]);
  for (const name of ['Previous page', 'Next page', 'Page number']) expect(h.control(name).disabled).toBe(true);
  expect(pageInput().closest('[hidden]')).toBeNull();
  h.control('Recent').click();
  h.reply([CARD]);
  expect(h.control('Next page').disabled).toBe(false);
});

test('rapid paging accepts only the latest response', () => {
  h.control('Recent').click();
  h.reply([CARD]);
  scroller().scrollTop = 300;
  h.control('Next page').click();
  const stale = h.sent.at(-1)!.requestId;
  h.control('Next page').click();
  expect(h.sent.at(-1)).toMatchObject({ page: 2 });
  h.reply([{ ...CARD, name: 'Stale' }], { requestId: stale });
  expect(scroller().scrollTop).toBe(300);
  expect(h.cards()[0]!.textContent).toContain('Example');
});

test('cards list every fact and tag in order, and the character page repeats the tags without scrolling them', () => {
  h.control('Recent').click();
  const tags = Array.from({ length: 8 }, (_, i) => `Tag ${i}`);
  h.reply([{ ...CARD, tags, hasLore: true, hasEmotion: true, hasAsset: true, name: '', desc: '{"en":"**English**","ko":"Korean"}' }]);
  const card = h.cards()[0]!;
  expect(card.textContent).toBe(`(unnamed)**English**↓ 1 · Lorebook · Emotion · Assets${tags.join('')}`);
  card.click();
  const page = document.querySelector('section[aria-label="(unnamed)"]')!;
  expect(page.textContent).toContain(tags.join(''));
  expect(page.querySelector('strong')!.textContent).toBe('English');
});

test('tolerates cards with missing remote fields', () => {
  h.control('Recent').click();
  h.reply([{ id: 'bare-1' } as typeof CARD]);
  h.cards()[0]!.click();
  expect(h.text()).toContain('↓ 0');
});

test('every sort sends its own value', () => {
  const expected: [string, RealmSort][] = [['Recent', ''], ['Trending', 'trending'], ['Downloads', 'downloads'], ['Random', 'random'], ['Recommended', 'recommended']];
  for (const [label, sort] of expected) {
    h.control(label).click();
    expect(searches().at(-1)).toMatchObject({ sort, page: 0 });
  }
});

test('focus stays in the browser when its control goes away', () => {
  const root = h.results().closest<HTMLElement>('[role=dialog]')!;
  h.control('Recent').click();
  h.reply([], { error: 'Connection failed' });
  h.control('Try again').focus();
  h.control('Try again').click();
  expect(document.activeElement).toBe(root);
  h.reply([CARD]);
  h.control('Next page').focus();
  h.control('Next page').click();
  h.reply([]);
  expect(h.control('Next page').disabled).toBe(true);
  expect(document.activeElement).toBe(root);
});

test('a search without an answer ends with a retry, and a late answer is still shown', () => {
  jest.useFakeTimers();
  try {
    h.control('Recent').click();
    jest.advanceTimersByTime(31_000);
    expect(h.text()).toContain('The server did not answer.');
    expect(h.results().getAttribute('aria-busy')).toBe('false');
    h.reply([{ ...CARD, name: 'Late' }]);
    expect(h.text()).not.toContain('The server did not answer.');
    expect(h.cards()[0]!.textContent).toContain('Late');
  } finally { jest.useRealTimers(); }
});

test('a reconnect repeats only an unanswered search', () => {
  const count = searches().length;
  h.host.reconnect();
  expect(searches()).toHaveLength(count);
  h.control('Recent').click();
  h.host.reconnect();
  expect(searches()).toHaveLength(count + 2);
  h.reply([{ ...CARD, name: 'After' }]);
  expect(h.cards()[0]!.textContent).toContain('After');
});

test('a reconnect with typed text searches it from the first page', () => {
  h.control('Recent').click();
  h.reply([CARD]);
  h.control('Next page').click();
  h.type(search(), 'fox');
  h.host.reconnect();
  expect(h.sent.at(-1)).toMatchObject({ search: 'fox', page: 0 });
});

test('the announcement of the hub is shown sanitised and stays until another one comes', () => {
  h.reply([CARD]);
  h.control('Recent').click();
  h.reply([CARD], { additionalHTML: '<a href="https://example.test/event" onclick="x()"><img src="https://example.test/b.png"></a><script>bad()</script>' });
  const image = scroller().querySelector('img[src="https://example.test/b.png"]')!;
  expect(image.closest('a')!.getAttribute('onclick')).toBeNull();
  expect(scroller().querySelector('script')).toBeNull();
  h.control('Trending').click();
  h.reply([CARD]);
  expect(image.isConnected).toBe(true);
});
