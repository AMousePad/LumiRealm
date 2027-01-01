// Set SIDEBAR_SHOTS to a directory to keep a screenshot of each section.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, firefox } from 'playwright';
import { buildFixture, openSidebar } from './sidebar-page.js';

const SECTIONS = {
  library: ['Characters', 'Modules', 'Import'],
  inspect: ['Notes', 'Assets', 'Lore', 'Triggers', 'Defaults', 'HTML'],
  chat: ['Toggles', 'Variables'],
  settings: ['Models', 'Behavior', 'Maintenance', 'Diagnostics'],
};
const shots = process.env['SIDEBAR_SHOTS'];
if (shots) mkdirSync(shots, { recursive: true });
await buildFixture();

await Promise.all([chromium, firefox].map(async engine => {
  const browser = await engine.launch({ headless: true });
  try {
    await Promise.all(([[320, 'dark'], [420, 'light'], [1000, 'dark']] as const).map(async ([width, theme]) => {
      const { page, errors } = await openSidebar(browser, width, { theme });
      await page.evaluate(() => (window as any).fixture.openChat('chat-1'));
      for (const [view, sections] of Object.entries(SECTIONS)) {
        await page.evaluate(id => (window as any).fixture.show(id), view);
        for (const section of sections) {
          const where = `${engine.name()} ${width} ${view} ${section}`;
          await page.locator('.lr-view:not([hidden]) [role=tab]', { hasText: section }).first().click();
          // Opening every row shows the widest content a section can hold.
          await page.evaluate(() => { for (const row of document.querySelectorAll('.lr-view:not([hidden]) details')) (row as HTMLDetailsElement).open = true; });
          await page.waitForTimeout(150);
          const state = await page.evaluate(() => {
            const node = document.querySelector('.lr-view:not([hidden])')!;
            const unnamed = [...node.querySelectorAll('button,input,select,textarea')].filter(control => (control as HTMLElement).offsetParent
              && !control.getAttribute('aria-label') && !control.getAttribute('aria-labelledby') && !control.textContent?.trim()
              && !(control as HTMLInputElement).labels?.length);
            return { overflow: node.scrollWidth - node.clientWidth, page: document.documentElement.scrollWidth - innerWidth, text: node.textContent!.trim().length, unnamed: unnamed.map(control => control.outerHTML.slice(0, 120)) };
          });
          if (shots) await page.screenshot({ path: join(shots, `${view}-${section}-${engine.name()}-${width}.png`) });
          assert(state.overflow <= 0 && state.page <= 0, `${where}: scrolls sideways`);
          assert(state.text > 0, `${where}: is empty`);
          assert.deepEqual(state.unnamed, [], `${where}: controls without a name`);
        }
      }
      await page.evaluate(() => (window as any).fixture.show('chat'));
      await page.getByRole('tab', { name: 'Toggles' }).click();
      const weather = page.getByRole('switch', { name: 'Show weather', exact: true });
      const pins = page.getByRole('button', { name: /^Pinned to this chat/ });
      const pinned = await pins.count();
      assert(pinned > 0 && await weather.isChecked(), `${engine.name()} ${width}: pinned toggles`);
      await pins.first().click();
      assert.deepEqual([await pins.count(), await weather.isChecked()], [pinned - 1, true], `${engine.name()} ${width}: unpinning must not flip the switch`);
      await page.getByRole('switch', { name: 'Local Toggles' }).click();
      await page.getByText('Changes apply in every chat.').waitFor();
      assert.deepEqual(errors, [], `${engine.name()} ${width}: page errors`);
      await page.close();
    }));
    console.log(`${engine.name()}: every section fits from 320 to 1000 px`);
  } finally {
    await browser.close();
  }
}));
