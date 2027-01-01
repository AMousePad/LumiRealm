import { describe, expect, test } from 'bun:test';
import { createSettingsService, type SettingsServiceDeps } from '../../../src/state/settings/settings-service.js';

function service(listConnections: SettingsServiceDeps['listConnections']) {
  const warns: string[] = [];
  return {
    warns,
    value: createSettingsService({
      userStorage: () => ({}) as never,
      listConnections,
      send: () => {},
      log: { info: () => {}, warn: (message) => { warns.push(message); } },
      errMsg: (error) => error instanceof Error ? error.message : String(error),
    }),
  };
}

describe('SettingsService.listConnectionsForUser', () => {
  test('preserves the connection fields and user scope', async () => {
    const users: string[] = [];
    const { value } = service(async (userId) => {
      users.push(userId);
      return [{ id: 'id', name: 'name', provider: 'provider', model: 'model', is_default: true }];
    });

    await expect(value.listConnectionsForUser('user-1')).resolves.toEqual([
      { id: 'id', name: 'name', provider: 'provider', model: 'model', is_default: true },
    ]);
    expect(users).toEqual(['user-1']);
  });

  test('keeps call failures non-fatal', async () => {
    const { value, warns } = service(async () => { throw new Error('failed'); });

    await expect(value.listConnectionsForUser('user-1')).resolves.toEqual([]);
    expect(warns).toEqual(['listConnectionsForUser: list threw: failed']);
  });
});

test('patches sent together are all kept, and a failed write does not block the next one', async () => {
  const stored = new Map<string, unknown>();
  let fail = false;
  const slow = async <T>(run: () => T): Promise<T> => { await new Promise(resolve => setTimeout(resolve, 5)); return run(); };
  const storage = {
    getJson: (path: string, options?: { fallback?: unknown }) => slow(() => stored.get(path) ?? options?.fallback ?? null),
    setJson: (path: string, value: unknown) => slow(() => { if (fail) throw new Error('disk full'); stored.set(path, value); }),
  };
  const settings = createSettingsService({
    userStorage: () => storage as never, listConnections: async () => [], send: () => {},
    log: { info() {}, warn() {} }, errMsg: String,
  });
  await Promise.all([
    settings.applySettingsPatch('u', { auxModelOverride: 'typed' }),
    settings.applySettingsPatch('u', { auxPrefillCompat: true }),
  ]);
  expect(settings.getCachedSettingsSync('u')).toMatchObject({ auxModelOverride: 'typed', auxPrefillCompat: true });
  fail = true;
  await expect(settings.applySettingsPatch('u', { auxPrefillCompat: false })).rejects.toThrow('disk full');
  fail = false;
  await settings.applySettingsPatch('u', { legacyMediaFindings: true });
  expect(settings.getCachedSettingsSync('u')).toMatchObject({ auxPrefillCompat: true, legacyMediaFindings: true });
});
