// Set REALM_SHOTS to a directory to keep a screenshot of each view.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium, firefox, type Page } from 'playwright';

const built = await Bun.build({ entrypoints: ['src/realm/frontend.ts', 'src/ui/styles.ts'], target: 'browser', naming: '[name].js' });
assert(built.success, built.logs.join('\n'));
const modules = new Map(await Promise.all(built.outputs.map(async output => [output.path.replace(/^.*[\\/]/, ''), await output.text()] as const)));
const shots = process.env['REALM_SHOTS'];

const THEME = '--lumiverse-primary:rgba(147,112,219,.9);--lumiverse-primary-text:rgba(186,135,255,.95);--lumiverse-primary-contrast:#fff;--lumiverse-bg:rgba(28,24,38,.95);--lumiverse-bg-opaque:rgb(28,24,38);--lumiverse-bg-elevated:rgba(35,30,48,.9);--lumiverse-border:rgba(147,112,219,.12);--lumiverse-text:rgba(255,255,255,.9);--lumiverse-text-muted:rgba(255,255,255,.65);--lumiverse-danger:#ef4444;--lumiverse-warning:#f59e0b;color-scheme:dark';
const PAGE = `<!doctype html><html style="${THEME}"><head><style>*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}body{font-size:14px;line-height:1.5;background:#171717;color:#eee;font-family:system-ui,sans-serif}input,button,textarea,select{font:inherit}ul{list-style:none}@media(max-width:600px){input,textarea,select{font-size:max(16px,1em)!important}}</style></head><body></body></html>`;
const COVER = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#557bc5"/><stop offset="1" stop-color="#c89d65"/></linearGradient></defs><rect width="400" height="600" fill="url(#g)"/><circle cx="200" cy="220" r="110" fill="#d9dfed"/></svg>';

// Same boxes, sizing and modal limit as the host's showModal.
const FIXTURE = `
  import { setupRealmModal } from '/frontend.js';
  import { STYLES } from '/styles.js';
  const addStyle = css => { const style = document.createElement('style'); style.textContent = css; document.head.append(style); return () => style.remove(); };
  addStyle(STYLES);
  const sent = window.sent = [];
  window.starts = [];
  const ctx = {
    settings: { get: async () => localStorage.getItem('realm:view'), set: async (key, value) => { localStorage.setItem(key, value); } },
    dom: { addStyle },
    events: { on: () => () => {} },
    ui: { showModal(options) {
      const backdrop = document.createElement('div');
      backdrop.style.cssText = 'position:fixed;inset:0;z-index:10003;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center';
      const box = document.createElement('div');
      box.id = 'host-modal';
      box.style.cssText = 'display:flex;flex-direction:column;overflow:hidden;background:var(--lumiverse-bg);border:1px solid var(--lumiverse-border);border-radius:12px';
      box.style.width = Math.min(options.width, innerWidth - 40) + 'px'; box.style.maxHeight = Math.min(options.maxHeight, innerHeight - 40) + 'px';
      const header = document.createElement('div'); header.textContent = options.title; header.style.cssText = 'padding:12px 16px;border-bottom:1px solid var(--lumiverse-border)';
      const body = document.createElement('div'); body.id = 'host-scroll'; body.style.cssText = 'padding:16px;overflow-y:auto;flex:1';
      const root = document.createElement('div'); body.append(root); box.append(header, body); backdrop.append(box); document.body.append(backdrop);
      const handlers = []; let open = true;
      const handle = { root, onDismiss(fn) { handlers.push(fn); }, dismiss() { if (!open) return; open = false; backdrop.remove(); handlers.forEach(fn => fn()); } };
      backdrop.addEventListener('click', event => { if (event.target === backdrop) handle.dismiss(); });
      return handle;
    } },
  };
  const realm = window.realm = setupRealmModal({ ctx, sendToBackend: msg => sent.push(msg), onImportStart: label => { window.starts.push(label); }, log: { info() {}, warn() {}, error() {} } });
  window.reply = (prefix, count = 60) => realm.handleBackendMessage({ type: 'realm_search_result', requestId: sent.at(-1).requestId, ok: true,
    cards: Array.from({ length: count }, (_, i) => ({ id: prefix + i, name: prefix + ' character ' + i, desc: 'A longer description for this example card that wraps across multiple lines and should stay close to the tags.\\n\\n## Notes\\n\\n- One item\\n- Another item\\n\\n' + 'More text for a long page. '.repeat(600), img: i === 1 ? '' : 'example.svg', tags: ['First tag', 'Another tag', 'Longer tag name', 'Fourth tag', 'Fifth tag', 'Sixth tag', 'Last tag'], download: 1, hot: 0, hasLore: i % 2 === 0, hasEmotion: false, hasAsset: i % 3 === 0, authorname: 'Example author', type: 'character', viewScreen: 'none', license: 'CC BY 4.0' })) });
  window.info = desc => realm.handleBackendMessage({ type: 'realm_info_result', requestId: 'info', ok: true, info: { id: 'info-1', name: 'Info', desc, img: '', tags: [], download: 1, license: '' } });
  window.download = ok => realm.handleBackendMessage({ type: 'realm_download_started', requestId: sent.at(-1).requestId, ok, id: 'info-1' });
  realm.open();
`;

interface PageWindow { sent: { type: string; page: number; id: string }[]; reply(prefix: string, count?: number): void; savedGrid: Element; savedCard: Element; starts: string[] }

async function openRealm(page: Page): Promise<void> {
  await page.route('http://realm-browser.test/**', route => {
    const source = modules.get(new URL(route.request().url()).pathname.slice(1));
    return route.fulfill(source === undefined ? { contentType: 'text/html', body: PAGE } : { contentType: 'text/javascript', body: source });
  });
  await page.route('https://sv.risuai.xyz/resource/**', route => route.fulfill({ contentType: 'image/svg+xml', body: COVER }));
  await page.goto('http://realm-browser.test/');
  await page.addScriptTag({ type: 'module', content: FIXTURE });
  await page.waitForFunction(() => 'realm' in window);
}

for (const engine of [chromium, firefox]) {
  const browser = await engine.launch({ headless: true });
  try {
    for (const [width, height] of [[1920, 1440], [1280, 800], [390, 800], [844, 390]] as const) {
      const page = await browser.newPage({ viewport: { width, height } });
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const shot = async (name: string): Promise<void> => {
        if (shots) await page.screenshot({ path: join(shots, `${name}-${engine.name()}-${width}.png`) });
      };
      const reply = (prefix: string, count?: number) => page.evaluate(([p, c]) => (window as unknown as PageWindow).reply(p as string, c as number | undefined), [prefix, count] as const);
      const toolbar = page.locator('.lr-realm-toolbar');
      const results = page.locator('.lr-realm-results');
      const grid = page.locator('.lr-realm-grid');
      const cards = page.locator('.lr-realm-card');
      const pager = page.getByRole('navigation', { name: 'Result pages' });
      const status = page.locator('.lr-realm-status');
      const next = page.getByTitle('Next page', { exact: true });
      const pageNumber = page.getByRole('spinbutton', { name: 'Page number', exact: true });
      const scrollTop = () => results.evaluate(el => el.scrollTop);

      await openRealm(page);
      assert(await status.getByText('Loading…').isVisible(), 'the first search must show that it is loading');
      await shot('loading');
      await reply('Initial');
      assert(await pager.isVisible(), 'paging must be visible on Recommended');
      assert(await next.isDisabled());
      await page.getByRole('tab', { name: 'Random', exact: true }).click();
      await reply('Random');
      assert(await pager.isVisible(), 'paging must remain visible on Random');
      assert(await next.isDisabled());
      await page.getByRole('tab', { name: 'Recent', exact: true }).click();
      await reply('Recent');
      await shot('list');

      const tagLayout = await cards.first().evaluate(el => {
        const tags = el.querySelector('.lr-realm-tags')!;
        const foot = tags.parentElement!;
        const stats = el.querySelector('.lr-realm-stats')!.getBoundingClientRect();
        const box = tags.getBoundingClientRect();
        const before = el.getBoundingClientRect().height;
        tags.remove();
        const withoutTags = el.getBoundingClientRect().height;
        foot.append(tags);
        return { before, withoutTags, beside: box.left >= stats.right, aligned: Math.abs((box.top + box.bottom) / 2 - (stats.top + stats.bottom) / 2) < 1.5 };
      });
      assert.equal(tagLayout.before, tagLayout.withoutTags, 'tags must not increase list card height');
      assert(tagLayout.beside && tagLayout.aligned, `tags must sit beside the download count: ${JSON.stringify(tagLayout)}`);
      const tags = cards.first().locator('.lr-realm-tags');
      const track = cards.first().locator('.lr-realm-tags-track');
      await tags.hover();
      await page.waitForFunction(() => new DOMMatrix(getComputedStyle(document.querySelector('.lr-realm-tags-track')!).transform).m41 < -1);
      await page.mouse.move(0, 0);
      assert.equal(await track.evaluate(el => getComputedStyle(el).transform), 'none');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await tags.hover();
      assert.equal(await track.evaluate(el => getComputedStyle(el).animationName), 'none');
      assert(await tags.evaluate(el => { el.scrollLeft = 30; return el.scrollLeft; }) > 0, 'tags must scroll by hand');
      await tags.evaluate(el => { el.scrollLeft = 0; });
      await page.mouse.move(0, 0);
      await page.emulateMedia({ reducedMotion: 'no-preference' });

      await grid.evaluate(el => { const w = window as unknown as PageWindow; w.savedGrid = el; w.savedCard = el.firstElementChild!; });
      const toolbarBefore = await toolbar.boundingBox();
      const pagerBefore = await pager.boundingBox();
      const resultsBefore = await results.boundingBox();
      assert(toolbarBefore && pagerBefore && resultsBefore);
      const scrollbar = await results.evaluate(el => {
        const surface = el.closest('.lr-realm') as HTMLElement;
        surface.style.setProperty('--lumiverse-primary', '#ad46e5');
        const style = getComputedStyle(el);
        const value = { color: style.scrollbarColor, gutter: style.scrollbarGutter, gap: style.paddingRight };
        surface.style.removeProperty('--lumiverse-primary');
        return value;
      });
      assert(scrollbar.color.startsWith('rgb(173, 70, 229)'), 'scrollbar must use the theme primary color');
      assert.equal(scrollbar.gutter, 'stable');
      assert.equal(scrollbar.gap, '6px');
      assert(resultsBefore.y - toolbarBefore.y - toolbarBefore.height <= 8, 'empty status must not reserve space below the toolbar');
      const fade = await toolbar.evaluate(el => getComputedStyle(el, '::after').backgroundImage);
      assert(fade.includes('linear-gradient') && /rgba\(0, 0, 0, 0\)|transparent/.test(fade), 'toolbar edge must fade to transparent');
      assert(pagerBefore.width < 150 && pagerBefore.height <= 42, `paging must be compact: ${pagerBefore.width}x${pagerBefore.height}`);
      assert(pagerBefore.y < resultsBefore.y + resultsBefore.height, 'paging must float over the results');
      assert(pagerBefore.y + pagerBefore.height <= height);
      assert.equal(await pageNumber.evaluate(el => getComputedStyle(el).appearance), 'textfield');

      await results.evaluate(el => { el.scrollTop = 500; });
      const before = await scrollTop();
      assert(before > 100, 'fixture must exercise a scrolled modal');
      assert.deepEqual(await toolbar.boundingBox(), toolbarBefore);
      assert.deepEqual(await pager.boundingBox(), pagerBefore);
      assert.equal(await page.locator('#host-scroll').evaluate(el => el.scrollTop), 0);
      await next.click();
      await page.waitForTimeout(150);
      assert(await status.getByText('Loading…').isVisible(), 'loading status must remain visible while scrolled');
      const blur = await grid.evaluate(el => parseFloat(getComputedStyle(el).filter.slice(5)));
      assert(blur > 0 && blur < 4, `blur should ease in over 0.3 seconds: ${blur}`);
      assert.equal(await scrollTop(), before);
      assert(await grid.evaluate(el => el.firstElementChild === (window as unknown as PageWindow).savedCard));
      await reply('Next');
      assert.equal(await scrollTop(), 0);
      assert(await grid.evaluate(el => el === (window as unknown as PageWindow).savedGrid));
      assert.equal(await pageNumber.inputValue(), '2');
      await page.getByTitle('Previous page', { exact: true }).click();
      await reply('Previous');
      await pageNumber.fill('7');
      await pageNumber.press('Enter');
      assert.equal(await page.evaluate(() => (window as unknown as PageWindow).sent.at(-1)!.page), 6);
      await reply('Page7');
      assert.equal(await scrollTop(), 0);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await grid.evaluate(el => getComputedStyle(el).transitionDuration), '0s');

      // The character page covers the results and keeps their scroll position.
      await results.evaluate(el => { el.scrollTop = 200; });
      const opened = cards.nth(width === 1920 ? 20 : 4);
      const openedName = await opened.locator('.lr-realm-name').textContent();
      await opened.click();
      const back = page.getByRole('button', { name: 'Back', exact: true });
      const importButton = page.getByRole('button', { name: 'Import to Lumiverse', exact: true });
      const listScroll = await scrollTop();
      assert(await back.evaluate(el => el === document.activeElement), 'the character page must take focus');
      assert(await page.getByRole('heading', { name: openedName!, exact: true }).isVisible());
      await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.lr-realm-detail-cover img')?.complete);
      await shot('detail');
      const importBox = await importButton.boundingBox();
      const scroller = page.getByRole('region', { name: 'Character details' });
      assert(await scroller.evaluate(el => { el.scrollTop = 300; return el.scrollTop; }) > 100, 'long descriptions must scroll');
      assert.deepEqual(await importButton.boundingBox(), importBox, 'the import button must stay put');
      assert(importBox && importBox.y + importBox.height <= height);
      if (width <= 600) assert(importBox.height >= 44);
      assert.equal(await scroller.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      assert.equal(await page.locator('#host-scroll').evaluate(el => el.scrollHeight > el.clientHeight + 1), false);
      await page.keyboard.press('Escape');
      assert.equal(await back.count(), 0);
      assert(await opened.evaluate(el => el === document.activeElement), 'focus must return to the card');
      assert.equal(await scrollTop(), listScroll);

      // Real clobbering, focus loss on disabled buttons and summary markers, which the unit tests can only imitate.
      await page.evaluate(() => (window as unknown as { info(desc: string): void }).info(
        '<details><summary>Changes</summary>text</details><form><input name=tagName><input name=attributes><input name=childNodes><input name=parentNode><b onclick="x">kept</b></form><img name=body><p>after</p>'));
      const prose = page.locator('.lr-prose');
      assert.equal(await prose.textContent(), 'Changestextkeptafter');
      assert.equal(await prose.locator('form, input, [onclick], [name]').count(), 0);
      const summary = prose.locator('summary');
      const marker = () => summary.evaluate(el => { const style = getComputedStyle(el); return `${style.display} ${style.listStyleType}`; });
      assert.equal(await marker(), 'list-item disclosure-closed');
      await summary.click();
      assert.equal(await marker(), 'list-item disclosure-open');
      await shot('prose');
      await importButton.focus();
      await page.keyboard.press('Enter');
      await page.getByText('Downloading…').waitFor();
      await page.waitForTimeout(50);
      await page.evaluate(() => (window as unknown as { download(ok: boolean): void }).download(false));
      assert(await importButton.evaluate(el => el === document.activeElement), 'a failed download must return focus to Import');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(50);
      await page.evaluate(() => (window as unknown as { download(ok: boolean): void }).download(true));
      assert.equal(await back.count(), 0);
      assert(await page.evaluate(() => document.activeElement !== document.body), 'focus must stay in the browser after a download');

      const linkButton = page.getByRole('button', { name: 'Import by link', exact: true });
      await linkButton.click();
      const link = page.getByRole('textbox', { name: 'RisuRealm link or character ID' });
      assert(await link.evaluate(el => el === document.activeElement));
      await link.fill('nonsense');
      await link.press('Enter');
      assert(await page.getByText('That is not a RisuRealm link').isVisible());
      await shot('link');
      if (width <= 600) assert((await link.boundingBox())!.height >= 44);
      assert.equal(await page.locator('.lr-realm').evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      await page.keyboard.press('Escape');
      assert.equal(await link.count(), 0);
      assert(await linkButton.evaluate(el => el === document.activeElement));

      const count = await page.evaluate(() => (window as unknown as PageWindow).sent.length);
      await page.getByRole('button', { name: 'Switch to grid view', exact: true }).focus();
      await page.keyboard.press('Enter');
      const toList = page.getByRole('button', { name: 'Switch to default view', exact: true });
      await toList.waitFor();
      await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Switch to default view');
      assert.equal(await page.evaluate(() => (window as unknown as PageWindow).sent.length), count);
      await results.evaluate(el => { el.scrollTop = 0; });
      const layout = await cards.first().evaluate(el => {
        const rect = el.getBoundingClientRect();
        const box = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
        const text = box('.lr-realm-copy');
        const row = el.querySelector('.lr-realm-tags')!;
        return {
          squareRatio: rect.width / rect.height, tagGap: row.getBoundingClientRect().top - box('.lr-realm-desc').bottom,
          gradient: getComputedStyle(el, '::after').backgroundImage, statsBottom: box('.lr-realm-stats').bottom, textTop: text.top - rect.top, textBottom: text.bottom,
          imageRatio: box('img').height / rect.height, bottom: Math.abs(text.bottom - rect.bottom),
          tagRows: new Set(Array.from(row.querySelectorAll('.lr-realm-tag'), tag => tag.getBoundingClientRect().top)).size, overflow: getComputedStyle(row).overflowX,
        };
      });
      assert(Math.abs(layout.squareRatio - 1) < 0.01, 'grid cards must stay square');
      assert(layout.bottom < 2 && layout.textTop >= 0, 'text must overlay the lower part of the card');
      assert(layout.tagGap >= 0 && layout.tagGap <= 6, `tags must sit directly under the description: ${layout.tagGap}`);
      assert(layout.gradient.startsWith('linear-gradient'), 'text must sit on a darkening gradient');
      assert(layout.imageRatio > 0.98);
      assert.equal(layout.tagRows, 1);
      assert.equal(layout.overflow, 'auto');
      assert(layout.statsBottom <= layout.textBottom, 'card statistics must fit inside the overlay');
      assert.equal(await cards.nth(1).locator('[data-cover=empty]').count(), 1);
      const columns = await cards.evaluateAll(all => all.filter(card => Math.abs(card.getBoundingClientRect().top - all[0]!.getBoundingClientRect().top) < 1).length);
      assert(columns <= 5);
      if (width === 1920) {
        assert.equal(Math.round((await page.locator('#host-modal').boundingBox())!.width), 1696);
        assert.equal(columns, 5);
      }
      assert.equal(await page.locator('#host-scroll').evaluate(el => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1), false);
      assert.equal(await results.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
      await page.waitForFunction(() => document.querySelector<HTMLImageElement>('.lr-realm-card img')?.complete);
      await shot('grid');
      await results.evaluate(el => { el.scrollTop = el.scrollHeight; });
      const lastCard = await cards.last().boundingBox();
      const floating = await pager.boundingBox();
      assert(lastCard && floating && lastCard.y + lastCard.height < floating.y, 'last result must scroll clear of the paging control');

      // A short result list keeps the modal at full height.
      const fullHeight = (await page.locator('#host-modal').boundingBox())!.height;
      await page.getByRole('tab', { name: 'Downloads', exact: true }).click();
      await reply('Few', 0);
      assert(await status.getByText('No characters found.').isVisible());
      assert.equal((await page.locator('#host-modal').boundingBox())!.height, fullHeight);
      await shot('empty');

      await page.reload();
      await page.addScriptTag({ type: 'module', content: FIXTURE });
      await toList.waitFor();
      assert.deepEqual(errors, []);
      console.log(`${engine.name()} ${width}x${height}: pinned controls, paging, blur, character page, link form, grid and saved view pass`);
      await page.close();
    }
  } finally { await browser.close(); }
}
process.exit(0);
