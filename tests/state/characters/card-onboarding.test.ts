import { expect, test } from 'bun:test';
import { buildSyntheticStoredCard } from '../../../src/state/characters/lumirealm-character.js';
import { assembleRuntimeConfig } from '../../../src/state/display/display-snapshot-assembly.js';
import type { LumirealmCharacterData } from '../../../src/core/payload/types.js';
import type { ActiveCard } from '../../../src/interpreter/dispatch.js';

const onboarding = (title: string) => ({ enabled: true, mode: 'html', html: '<p></p>', title });

function load(source: unknown, live: Record<string, unknown> = {}) {
  const data = {
    schema_version: 1, imported_at: 0, extension_version: '', translator_version: '',
    ...(source === undefined ? {} : { source: { card: source } }),
    payload: { triggers: [], lua_scripts: [], at_actions: [], additional_assets: [], emotion_images: [], background_html: null,
      utility_bot: false, scriptstate_defaults: {}, requires: { lowLevelAccess: false, hostFeatures: [], lua: false } },
    asset_index: {}, emotion_index: {}, regex_scripts: [], user_overrides: {},
  } as unknown as LumirealmCharacterData;
  const card = buildSyntheticStoredCard('character', data, live);
  const config = assembleRuntimeConfig({ modulesByNamespaceFromCard: () => null, legacyMediaFindings: () => false, getCompiledLibraries: () => [] },
    { card, lumirealm: data } as unknown as ActiveCard, 'chat', 'user');
  return config.onboarding;
}

test('an already imported card supplies its onboarding without a re-import', () => {
  expect(load({ data: { extensions: { risuai: { onboarding: onboarding('source') } } } }, { onboarding: onboarding('live') })?.title).toBe('source');
  expect(load({ extensions: { risuai: { onboarding: onboarding('v1') } } })?.title).toBe('v1');
  expect(load(undefined, { onboarding: onboarding('live') })?.title).toBe('live');
});

test('cards without active onboarding add nothing to the runtime configuration', () => {
  expect(load({ data: { extensions: { risuai: {} } } })).toBeUndefined();
  expect(load({ data: { extensions: { risuai: { onboarding: { ...onboarding('off'), enabled: false } } } } }, { onboarding: onboarding('live') })).toBeUndefined();
  expect(load(undefined)).toBeUndefined();
});
