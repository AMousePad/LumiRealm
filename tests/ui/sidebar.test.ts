import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { createSidebar, type CreateSidebarOptions, type SidebarHandle, type SidebarViewId } from '../../src/ui/sidebar.js';
import type { BackendToFrontend, FrontendToBackend } from '../../src/types/messages.js';
import { LOG } from './chat-harness.js';

const GLOBALS = ['document', 'window', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Node', 'Event', 'getComputedStyle', 'MutationObserver', 'requestAnimationFrame', 'cancelAnimationFrame'] as const;
let restore: () => void;

beforeEach(() => {
  const page = new Window();
  const scope = globalThis as unknown as Record<string, unknown>;
  const before = GLOBALS.map(name => [name, scope[name]] as const);
  for (const name of GLOBALS) scope[name] = name === 'window' ? page : (page as unknown as Record<string, unknown>)[name];
  scope['getComputedStyle'] = page.getComputedStyle.bind(page);
  scope['requestAnimationFrame'] = (run: () => void) => { run(); return 0; };
  restore = () => {
    for (const [name, value] of before) if (value === undefined) delete scope[name]; else scope[name] = value;
    void page.happyDOM.abort();
  };
});
afterEach(() => { restore(); });

interface Built {
  readonly sidebar: SidebarHandle;
  readonly root: HTMLElement;
  readonly tabs: { id: string; destroyed: boolean; activated: number }[];
  readonly sent: FrontendToBackend[];
  view(id: SidebarViewId): HTMLElement;
  readonly handlers: ReadonlyMap<string, () => void>;
  visible(): string[];
  button(name: string): HTMLButtonElement;
  count(type: FrontendToBackend['type']): number;
}

function build(options: Partial<CreateSidebarOptions> = {}): Built {
  const root = document.createElement('div');
  document.body.append(root);
  const tabs: Built['tabs'] = [];
  const sent: FrontendToBackend[] = [];
  const handlers = new Map<string, () => void>();
  const ctx = {
    events: { on(name: string, handler: () => void) { handlers.set(name, handler); return () => handlers.delete(name); } },
    ui: {
      registerDrawerTab({ id }: { id: string }) {
        const tab = { id, destroyed: false, activated: 0 };
        tabs.push(tab);
        return { root, activate() { tab.activated++; }, destroy() { tab.destroyed = true; } };
      },
    },
  };
  const sidebar = createSidebar({ ctx: ctx as never, sendToBackend: msg => { sent.push(msg); }, log: LOG, onBrowseRealm() {}, ...options });
  const views = () => [...root.querySelectorAll<HTMLElement>('[data-view]')];
  return {
    sidebar, root, tabs, sent, handlers,
    view: id => views().find(node => node.dataset['view'] === id)!,
    visible: () => views().filter(node => !node.hidden).map(node => node.dataset['view']!),
    button: name => [...root.querySelectorAll<HTMLButtonElement>('header button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === name)!,
    count: type => sent.filter(msg => msg.type === type).length,
  };
}

const variables = (chatId: string, local: Record<string, string>): BackendToFrontend => ({
  type: 'set_variables', chatId, seq: 1, ts: 1, defaults: {}, scopes: { local, global: {}, chat: {} },
});

describe('navigation', () => {
  test('registers one drawer tab and starts in the library', () => {
    const { tabs, sidebar, visible } = build();
    expect(tabs.map(tab => tab.id)).toEqual(['lumirealm']);
    expect(sidebar.current()).toBe('library');
    expect(visible()).toEqual(['library']);
  });

  test('three tabs, with settings behind the gear', () => {
    const { root, button, sidebar, visible } = build();
    const tablist = root.querySelector('[role=tablist][aria-label=LumiRealm]')!;
    expect([...tablist.querySelectorAll('[role=tab]')].map(node => node.textContent)).toEqual(['Library', 'Inspect', 'Chat']);
    button('Chat').click();
    expect([button('Library').getAttribute('aria-selected'), button('Chat').getAttribute('aria-selected')]).toEqual(['false', 'true']);
    button('LumiRealm settings').click();
    expect(visible()).toEqual(['settings']);
    expect(button('LumiRealm settings').getAttribute('aria-pressed')).toBe('true');
    expect(tablist.querySelector('[aria-selected=true]')).toBeNull();
    button('LumiRealm settings').click();
    expect(sidebar.current()).toBe('chat');
  });

  test('each tab is tied to the view it shows', () => {
    const { button, view } = build();
    for (const [name, id] of [['Library', 'library'], ['Inspect', 'inspect'], ['Chat', 'chat']] as const) {
      expect(button(name).getAttribute('aria-controls')).toBe(view(id).id);
      expect(view(id).getAttribute('aria-labelledby')).toBe(button(name).id);
    }
  });

  test('can start in another view', () => {
    expect(build({ initialView: 'settings' }).visible()).toEqual(['settings']);
  });
});

describe('mounting', () => {
  test('the library mounts at once, even when another view is first', () => {
    const { count, view } = build({ initialView: 'chat' });
    expect([count('get_cards'), count('request_modules')]).toEqual([1, 1]);
    expect(view('library').children.length).toBeGreaterThan(0);
  });

  test('other views mount on first use, and only once', () => {
    const { sidebar, view, count } = build();
    expect([view('settings').children.length, count('request_settings')]).toEqual([0, 0]);
    sidebar.show('settings');
    const asked = count('request_settings');
    expect(asked).toBeGreaterThan(0);
    sidebar.show('library');
    sidebar.show('settings');
    expect(count('request_settings')).toBe(asked);
  });
});

describe('messages', () => {
  test('hidden views keep receiving them', () => {
    const { sidebar, view } = build();
    sidebar.show('chat');
    sidebar.setActiveChatId('chat-x');
    sidebar.show('library');
    sidebar.handleBackendMessage(variables('chat-x', { hidden_key: '1' }));
    expect(view('chat').querySelector('[data-key=hidden_key]')).not.toBeNull();
  });

  test('a chat change reaches a mounted view, and a view mounted later', () => {
    const early = build();
    early.sidebar.show('chat');
    early.sidebar.setActiveChatId('chat-1');
    expect(early.sent).toContainEqual({ type: 'request_variables_snapshot', chatId: 'chat-1' });
    const late = build();
    late.sidebar.setActiveChatId('chat-2');
    expect(late.count('request_variables_snapshot')).toBe(0);
    late.sidebar.show('chat');
    expect(late.sent).toContainEqual({ type: 'request_variables_snapshot', chatId: 'chat-2' });
    late.sidebar.setActiveChatId(null);
    expect(late.view('chat').textContent).toContain('No LumiRealm chat open');
  });

  test('a cleanup request opens the drawer on settings and starts the scan', () => {
    const { sidebar, tabs, visible, count } = build();
    sidebar.handleBackendMessage({ type: 'open_settings_cleanup' });
    expect(tabs[0]!.activated).toBe(1);
    expect(visible()).toEqual(['settings']);
    expect(count('request_orphan_scan')).toBe(1);
  });
});

test('destroy removes the tab, the content and everything attached to the page', () => {
  const built = build();
  const { sidebar, tabs, root } = built;
  for (const id of ['inspect', 'chat', 'settings'] as const) sidebar.show(id);
  sidebar.destroy();
  expect(tabs[0]!.destroyed).toBe(true);
  expect(root.children.length).toBe(0);
  expect(document.body.children.length).toBe(1);
  expect(built.handlers.size).toBe(0);
});
