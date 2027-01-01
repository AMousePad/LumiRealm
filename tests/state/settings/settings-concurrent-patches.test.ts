import { expect, test } from 'bun:test';
import { createSettingsService } from '../../../src/state/settings/settings-service.js';
import { SETTINGS_PATH, type RisuCompatSettings } from '../../../src/state/settings/settings-store.js';

test('two settings changed at the same time are both saved', async () => {
  const files = new Map<string, unknown>();
  const service = createSettingsService({
    userStorage: () => ({
      getJson: async (path: string, options?: { fallback?: unknown }) => { await Bun.sleep(0); return files.get(path) ?? options?.fallback; },
      setJson: async (path: string, value: unknown) => { await Bun.sleep(0); files.set(path, value); },
    }) as never,
    listConnections: async () => [], send: () => {}, log: { info: () => {}, warn: () => {} }, errMsg: String,
  });

  await Promise.all([
    service.applySettingsPatch('u1', { auxConnectionId: 'connection-1' }),
    service.applySettingsPatch('u1', { auxModelOverride: 'model-1' }),
  ]);

  expect(files.get(SETTINGS_PATH) as RisuCompatSettings).toMatchObject({ auxConnectionId: 'connection-1', auxModelOverride: 'model-1' });
  expect(service.getCachedSettingsSync('u1')).toMatchObject({ auxConnectionId: 'connection-1', auxModelOverride: 'model-1' });
});
