import { afterEach, expect, test } from 'bun:test';
import { createWorldBookOps } from '../../../src/state/lorebook/world-book-ops.js';
import type { ModuleEnvelope } from '../../../src/state/modules/modules-store.js';

afterEach(() => { delete (globalThis as { spindle?: unknown }).spindle; });

function setup(remove: () => Promise<void> = async () => {}) {
  const deleted: string[] = [];
  const warnings: string[] = [];
  let created = 0;
  (globalThis as { spindle?: unknown }).spindle = { world_books: {
    create: async () => ({ id: 'book' }),
    delete: async (id: string) => { deleted.push(id); await remove(); },
    entries: { create: async () => { if (++created === 2) throw new Error('entry refused'); return {}; } },
  } };
  const ops = createWorldBookOps({ charactersAttachedTo: async () => [], send() {},
    log: { info() {}, warn(message: string) { warnings.push(message); } }, errMsg: String });
  const lore = (content: string) => ({ key: 'k', secondkey: '', insertorder: 1, comment: content, content, mode: 'normal', alwaysActive: false, selective: false });
  const env = { id: 'module', module: { name: 'M', lorebook: [lore('one'), lore('two')] }, asset_index: {} } as unknown as ModuleEnvelope;
  return { sync: () => ops.syncModuleWorldBook(env, 'user'), deleted, warnings };
}

test('a module world book with a refused entry is removed and reported', async () => {
  const { sync, deleted } = setup();
  await expect(sync()).rejects.toThrow('entry refused');
  expect(deleted).toEqual(['book']);
});

test('a failed removal does not hide why the world book failed', async () => {
  const { sync, warnings } = setup(async () => { throw new Error('delete refused'); });
  await expect(sync()).rejects.toThrow('entry refused');
  expect(warnings.some(message => message.includes('delete refused'))).toBe(true);
});
