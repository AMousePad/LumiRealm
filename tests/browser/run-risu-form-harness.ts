import assert from 'node:assert/strict';
import { chromium, firefox } from 'playwright';

const built = await Bun.build({ entrypoints: ['src/display/risu-button-click.ts'], target: 'browser' });
const transform = await Bun.build({ entrypoints: ['src/display/risu-form.ts'], target: 'browser' });
const html = `<form risu-form="setup" action="/forbidden">
  <input type="radio" name="mode" value="one" checked required><input name=mode type=radio value="two">
  <input required name="panel_label"><input type="checkbox" name="option" value="a" checked>
  <input type="checkbox" name="option" value="b"><input type="checkbox" name="option" value="c">
  <select name="choice"><option>first</option><option>second</option></select>
  <textarea name="notes"></textarea><input name="omit" disabled>
  <button type="button">Ignore</button><button name="intent" value="apply"><span>Apply</span></button>
  <button name="intent" value="cancel">Cancel</button></form>
  <form risu-form="other"><input type="radio" name="mode" value="three" checked><input type="radio" name="action" value="unsafe"></form>`;
for (const engine of [chromium, firefox]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent('<div data-message-id="row"><div data-component="MessageContent"><div data-lumiverse-html-island></div></div></div>');
    await page.evaluate(`(() => {
      ${(await transform.outputs[0]!.text()).replace(/export\s*\{[^}]*\};?/, '')}
      document.querySelector('[data-lumiverse-html-island]').attachShadow({ mode: 'open' }).innerHTML =
        preserveRisuForms(${JSON.stringify(html)}, 'row');
    })()`);
    await page.evaluate(`(() => {
      ${(await built.outputs[0]!.text()).replace(/export\s*\{[^}]*\};?/, '')}
      window.actions = [];
      const handle = createRisuButtonClickHandler({
        getChatId: () => 'chat', willRun: () => true,
        run: async action => {
          window.actions.push(action);
          if (action.type === 'manual_button_click') await new Promise(resolve => { window.finishClick = resolve; });
          return true;
        },
        invalidateMessage: id => window.actions.push(id), log: console
      });
      document.addEventListener('click', handle, true);
      document.addEventListener('keydown', handle, true);
    })()`);
    assert.equal(await page.locator('form').count(), 0);
    assert.deepEqual(await page.locator('input[type=radio]').evaluateAll(radios =>
      radios.map(radio => (radio as HTMLInputElement).checked)), [true, false, true, false]);
    assert.equal(await page.locator('input[value=unsafe]').getAttribute('name'), 'action');
    await page.locator('input[value=two]').check();
    assert.equal(await page.locator('input[value=three]').isChecked(), true);
    await page.getByText('Ignore').click();
    await page.getByText('Apply').click();
    await page.locator('input[name=panel_label]').fill('edited');
    await page.locator('textarea').fill('text');
    await page.locator('input[value=b]').check();
    await page.locator('select').selectOption('second');
    await page.getByText('Apply').click();
    const actions = await page.evaluate(() => (window as any).actions);
    assert.deepEqual(actions, [{ type: 'form', chatId: 'chat', value: 'setup', meta: JSON.stringify({
      data: { mode: 'two', panel_label: 'edited', option: ['a', 'b'], choice: 'second', notes: 'text', intent: 'apply' },
    }) }, 'row']);
    assert.equal(await page.locator('input[name=panel_label]').inputValue(), '');
    await page.locator('input[name=panel_label]').fill('keyboard');
    await page.locator('input[name=panel_label]').press('Enter');
    const keyboard = await page.evaluate(() => (window as any).actions[2]);
    assert.equal(JSON.parse(keyboard.meta).data.panel_label, 'keyboard');
    assert.equal(JSON.parse(keyboard.meta).data.intent, 'apply');
    for (const implicit of [false, true]) {
      await page.evaluate(() => {
        (window as any).actions = [];
        document.querySelector('[data-lumiverse-html-island]')!.shadowRoot!.querySelector('button[value=apply]')!.setAttribute('risu-btn', 'also');
      });
      await page.locator('input[name=panel_label]').fill('both');
      if (implicit) await page.locator('input[name=panel_label]').press('Enter');
      else await page.getByText('Apply').click();
      const combined = await page.evaluate(() => (window as any).actions);
      assert.equal(combined[0].btn, 'also');
      assert.equal(JSON.parse(combined[1].meta).data.panel_label, 'both');
      assert.equal(combined[2], 'row');
      await page.evaluate(() => (window as any).finishClick());
    }
    assert.deepEqual(errors, []);
    console.log(engine.name(), 'form submission passed');
  } finally { await browser.close(); }
}
