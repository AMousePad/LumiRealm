import assert from 'node:assert/strict';
import { chromium, firefox, type Page } from 'playwright';
import type { BackendToFrontend } from '../../src/types/messages.js';

const built = await Bun.build({ entrypoints: ['tests/browser/progress-fixture.ts'], target: 'browser' });
assert(built.success, built.logs.join('\n'));
const script = await built.outputs[0]!.text();
const styles = (await Promise.all(['base', 'library', 'progress'].map(name => Bun.file(`src/ui/styles/${name}.css`).text()))).join('\n');
const THEME = ':root { --lumiverse-bg-opaque: rgb(28, 24, 38); --lumiverse-text: #eee; } body { background: repeating-linear-gradient(45deg, #888 0 12px, #ddd 12px 24px); } #root { height: 560px; }';
const HTML = '<!doctype html><html><body><button id="outside">Continue browsing</button><div id="root" class="lr-root"><div id="library" class="lr-view"></div></div></body></html>';

const push = (page: Page, msg: BackendToFrontend): Promise<void> => page.evaluate(value => (window as any).fixture.push(value), msg);
const sentCount = (page: Page, type: string): Promise<number> => page.evaluate(name => (window as any).fixture.sent.filter((msg: any) => msg.type === name).length, type);
const waitForSent = async (page: Page, type: string, count = 1): Promise<void> => {
  await page.waitForFunction(([name, n]) => (window as any).fixture.sent.filter((msg: any) => msg.type === name).length >= (n as number), [type, count]);
};

for (const engine of [chromium, firefox]) {
  const browser = await engine.launch({ headless: true });
  try {
    for (const width of [1280, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('http://progress.test/**', route => route.fulfill({
        contentType: route.request().url().endsWith('.js') ? 'text/javascript' : 'text/html',
        body: route.request().url().endsWith('.js') ? script : HTML,
      }));
      let holdPatch = false;
      let patchStarted = false;
      let failPatchOnce = false;
      let resumeHeads = 0;
      let releasePatch = (): void => {};
      await page.route('http://progress.test/api/v1/spindle-uploads**', async route => {
        const method = route.request().method();
        assert.notEqual(method, 'DELETE', 'the host does not support TUS termination');
        if (method === 'HEAD') { resumeHeads++; await route.fulfill({ status: 200 }); return; }
        if (method === 'PATCH' && failPatchOnce) { failPatchOnce = false; await route.fulfill({ status: 503 }); return; }
        if (method === 'PATCH' && holdPatch) {
          patchStarted = true;
          await new Promise<void>(resolve => { releasePatch = resolve; });
        }
        await route.fulfill({
          status: method === 'POST' ? 201 : 204,
          headers: { 'Tus-Resumable': '1.0.0', Location: '/api/v1/spindle-uploads/upload-1', 'Upload-Offset': '4' },
        });
      });
      await page.goto('http://progress.test/');
      await page.addStyleTag({ content: THEME + styles });
      await page.addScriptTag({ type: 'module', url: '/fixture.js' });
      await page.waitForFunction(() => 'fixture' in window);

      const dialog = page.getByRole('dialog', { name: 'Operation progress' });
      const inDialog = (name: string) => dialog.getByRole('button', { name, exact: true });
      const bar = dialog.getByRole('progressbar');
      const importModule = page.getByRole('button', { name: 'Import module', exact: true });
      const busyModule = page.getByRole('button', { name: 'Importing module…', exact: true });
      const moduleStatus = page.getByRole('region', { name: 'Module', exact: true }).getByRole('status');
      const pick = async (name: string): Promise<void> => {
        const chooser = page.waitForEvent('filechooser');
        await importModule.click();
        await (await chooser).setFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from('test') });
      };

      await page.evaluate(() => {
        document.getElementById('outside')!.onclick = () => { document.body.dataset['clicked'] = 'yes'; };
        const { overlay } = (window as any).fixture;
        overlay.notifyImportStart(`Example ${'long card name '.repeat(12)}`, 'drawer', () => {});
        overlay.setUploadProgress(40, 100);
      });
      await dialog.waitFor();
      assert.equal(await dialog.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(28, 24, 38)', 'the window needs an opaque theme surface');
      await page.getByRole('button', { name: 'Continue browsing' }).click({ timeout: 2000 });
      assert.equal(await page.locator('body').getAttribute('data-clicked'), 'yes');
      assert.equal(await bar.getAttribute('aria-valuenow'), '40');

      await page.getByRole('button', { name: 'Import file' }).click();
      assert.equal(await importModule.isDisabled(), true);
      assert.match(await importModule.getAttribute('title') ?? '', /^Wait for the import of "Example/);

      await inDialog('Minimize').click();
      assert.equal(await bar.isVisible(), true);
      assert.equal(await dialog.getByText('Sent 40 B of 100 B…').isVisible(), false);
      const title = dialog.locator('strong').first();
      const [titleBox, expandBox] = [await title.boundingBox(), await inDialog('Expand').boundingBox()];
      assert(titleBox && expandBox && titleBox.x + titleBox.width <= expandBox.x, 'a long title must not push the toggle out');
      assert(Math.abs(titleBox.y + titleBox.height / 2 - expandBox.y - expandBox.height / 2) < 2, 'the toggle must align with the title');
      assert.equal(await title.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'), true);
      await inDialog('Expand').click();
      assert.equal(await dialog.getByText('Sent 40 B of 100 B…').isVisible(), true);
      const bounds = await dialog.boundingBox();
      assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y + bounds.height <= 800);
      const spinner = dialog.locator('.lr-busy');
      assert.notEqual(await spinner.evaluate(el => getComputedStyle(el, '::before').animationName), 'none');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await spinner.evaluate(el => getComputedStyle(el, '::before').animationName), 'none');
      await inDialog('Cancel').click();
      assert.equal(await dialog.isVisible(), false);
      assert.equal(await importModule.isDisabled(), false);

      holdPatch = true;
      await pick('cancelled.risum');
      await moduleStatus.filter({ hasText: 'Uploading cancelled.risum' }).waitFor();
      while (!patchStarted) await page.waitForTimeout(10);
      await dialog.getByText(/Sent .* of 4 B/).waitFor();
      await inDialog('Cancel').click();
      releasePatch();
      holdPatch = false;
      await waitForSent(page, 'cancel_module_import');
      await dialog.getByText('Cancelling', { exact: true }).waitFor();
      await push(page, { type: 'import_progress', phase: 'done', message: 'Module import cancelled', fraction: null, cancelled: true });
      assert.equal(await moduleStatus.textContent(), 'Import cancelled.');
      await dialog.waitFor({ state: 'hidden' });
      assert.equal(await sentCount(page, 'process_module_from_upload'), 0);

      await pick('example.risum');
      await waitForSent(page, 'process_module_from_upload');
      assert.equal(await inDialog('Cancel').isVisible(), false, 'the server owns the import now');
      await push(page, { type: 'modules_pushed', modules: [], attached_by_character: {} });
      assert.equal(await busyModule.isDisabled(), true);
      await push(page, { type: 'import_progress', phase: 'uploading_assets', message: 'Uploading module assets (64/128)…', fraction: 0.6, cancellable: true });
      await dialog.getByText('64/128').waitFor();
      await inDialog('Cancel').click();
      assert.equal(await dialog.isVisible(), true, 'stays open until the cleanup has finished');
      assert.equal(await busyModule.isDisabled(), true);
      assert.deepEqual(await page.evaluate(() => (window as any).fixture.sent.filter((msg: any) => msg.type === 'cancel_module_import').at(-1)), { type: 'cancel_module_import', uploadId: 'upload-1' });
      await push(page, { type: 'import_progress', phase: 'done', message: 'Module import cancelled', fraction: null, cancelled: true });
      assert.equal(await importModule.isDisabled(), false);
      await dialog.getByText('Cancelled', { exact: true }).waitFor();
      assert.equal(await bar.getAttribute('aria-valuenow'), '0');

      failPatchOnce = true;
      await pick('resume.risum');
      await dialog.getByText('The server cannot resume this upload.').waitFor({ timeout: 5000 });
      assert.equal(resumeHeads, 1, 'do not repeatedly retry a malformed HEAD response');
      assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => localStorage.getItem(key)?.includes('upload-1'))), false, 'remove the unusable resume record');
      await inDialog('Dismiss').click();
      await pick('resume.risum');
      await waitForSent(page, 'process_module_from_upload', 2);
      assert.equal(resumeHeads, 1);
      await push(page, { type: 'import_progress', phase: 'done', message: 'Imported', fraction: 1 });
      assert.equal(await importModule.isDisabled(), false);
      assert.equal(await bar.getAttribute('aria-valuenow'), '100');

      await page.evaluate(() => (window as any).fixture.destroy());
      assert.equal(await dialog.count(), 0);
      assert.deepEqual(errors, []);
      console.log(`${engine.name()} ${width}px: progress window, minimize, cancel, upload, resume recovery and shared lock pass`);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
