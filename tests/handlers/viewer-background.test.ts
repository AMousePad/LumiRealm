import { expect, test } from 'bun:test';
import { createViewerHandlers, type ViewerHandlerDeps } from '../../src/handlers/viewer.js';

const payload = { triggers: [], lua_scripts: [], background_html: '<b>mine</b>', background_html_source: '<b>mine</b>' };
const card = (backgroundHTML?: string) => ({ card: { data: { extensions: { risuai: { backgroundHTML } } } } });

async function save(data: object, html: string | null) {
  let stored = { regex_scripts: [], payload, ...data } as Record<string, any>;
  const handlers = createViewerHandlers({
    blockedByRepair: () => false,
    charactersApi: () => ({}),
    updateLumirealm: async (_api: unknown, _id: string, _user: string, mutate: (cur: any) => any) => stored = mutate(stored),
    invalidateActiveForCharacter() {},
    viewerPushDeps: { assembleCharacter: async () => null },
    log: { info() {}, warn() {} },
  } as unknown as ViewerHandlerDeps);
  await handlers.set_background_html({ type: 'set_background_html', characterId: 'c', html }, { userId: 'u', send() {} } as never);
  return stored['payload'];
}

test('an empty background is stored as the user edit', async () => {
  expect(await save({ source: card('<i>card</i>') }, '')).toMatchObject({ background_html: null, background_html_source: '' });
});

test('a reset restores the background of the card, or none when it has none', async () => {
  const restored = await save({ source: card('<i>card</i>') }, null);
  expect(restored.background_html).toBe('<i>card</i>');
  expect('background_html_source' in restored).toBe(false);
  expect((await save({ source: card() }, null)).background_html).toBeNull();
});

test('a reset without the stored card is refused instead of keeping the edit silently', async () => {
  await expect(save({}, null)).rejects.toThrow('Import it again');
});
