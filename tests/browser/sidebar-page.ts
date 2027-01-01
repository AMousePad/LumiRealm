import type { Browser, Page } from 'playwright';

const THEMES = {
  dark: '--lumiverse-primary:rgba(147,112,219,.9);--lumiverse-primary-text:rgba(186,135,255,.95);--lumiverse-primary-contrast:#fff;--lumiverse-bg:rgba(28,24,38,.95);--lumiverse-bg-opaque:rgb(28,24,38);--lumiverse-bg-elevated:rgba(35,30,48,.9);--lumiverse-border:rgba(147,112,219,.12);--lumiverse-text:rgba(255,255,255,.9);--lumiverse-text-muted:rgba(255,255,255,.65);--lumiverse-danger:#ef4444;--lumiverse-success:#22c55e;--lumiverse-warning:#f59e0b;color-scheme:dark',
  light: '--lumiverse-primary:rgba(120,84,200,.95);--lumiverse-primary-text:rgb(98,62,180);--lumiverse-primary-contrast:#fff;--lumiverse-bg:rgb(250,248,253);--lumiverse-bg-opaque:rgb(250,248,253);--lumiverse-bg-elevated:rgb(255,255,255);--lumiverse-border:rgba(90,70,140,.2);--lumiverse-text:rgba(25,20,35,.94);--lumiverse-text-muted:rgba(25,20,35,.66);--lumiverse-danger:#dc2626;--lumiverse-success:#15803d;--lumiverse-warning:#b45309;color-scheme:light',
};

let script: string | undefined;

export async function buildFixture(): Promise<void> {
  const built = await Bun.build({ entrypoints: ['tests/browser/sidebar-fixture.ts'], target: 'browser' });
  if (!built.success) throw new Error(built.logs.join('\n'));
  script = await built.outputs[0]!.text();
}

/** Opens the sidebar in a host-like drawer. `errors` collects page errors and console errors. */
export async function openSidebar(browser: Browser, width: number, options: { height?: number; theme?: keyof typeof THEMES } = {}): Promise<{ page: Page; errors: string[] }> {
  const height = options.height ?? 860;
  const page = await browser.newPage({ viewport: { width, height } });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && !message.text().includes('404')) errors.push(message.text()); });
  await page.route('http://sidebar.test/**', route => {
    const url = route.request().url();
    if (url.endsWith('/fixture.js')) return route.fulfill({ contentType: 'text/javascript', body: script! });
    if (url.includes('/api/')) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html style="${THEMES[options.theme ?? 'dark']}"><head><style>*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}body{font-size:14px;line-height:1.5;background:#0d0b12;font-family:system-ui,sans-serif}input,button,textarea,select{font:inherit}ul{list-style:none}</style></head><body><div style="height:100vh;display:flex;flex-direction:column"><div style="flex:1;min-height:0;overflow-y:auto;padding:12px 12px 0"><div data-spindle-drawer-tab="t" id="drawer"></div></div></div></body></html>` });
  });
  await page.goto('http://sidebar.test/');
  await page.addScriptTag({ type: 'module', url: '/fixture.js' });
  await page.waitForFunction(() => 'fixture' in window);
  return { page, errors };
}
