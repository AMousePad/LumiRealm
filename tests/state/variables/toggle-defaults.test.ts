import { expect, test } from 'bun:test';
import { toggleDefaults } from '../../../src/core/toggle-syntax.js';
import { buildSyntheticStoredCard, type AttachedModuleForRuntime } from '../../../src/state/characters/lumirealm-character.js';
import type { LumirealmCharacterData } from '../../../src/core/payload/types.js';

test('defaults follow the toggle type and skip layout rows', () => {
  expect(toggleDefaults('a=A\nb=B=select=x,y\nc=C=text\nd=D=textarea\ng=Group=group\n==groupEnd\n=Line=divider\nh=Note=caption\ne=E=unknown\nbroken\nf=')).toEqual({
    toggle_a: '0', toggle_b: '0', toggle_c: '', toggle_d: '', toggle_e: '0',
  });
  expect(toggleDefaults('a=A=text\na=A')).toEqual({ toggle_a: '0' });
  expect(toggleDefaults('')).toEqual({});
});

test('a stored card carries the defaults of its modules, then its own', () => {
  const data = (toggles?: string) => ({
    schema_version: 1, imported_at: 0, extension_version: '', translator_version: '',
    source: { card: { data: { extensions: { risuai: { toggles } } } } },
    payload: { triggers: [], lua_scripts: [], at_actions: [], additional_assets: [], emotion_images: [], background_html: null,
      utility_bot: false, scriptstate_defaults: {}, requires: { lowLevelAccess: false, hostFeatures: [], lua: false } },
    asset_index: {}, emotion_index: {}, regex_scripts: [], user_overrides: {},
  }) as unknown as LumirealmCharacterData;
  const module = (id: string, custom_module_toggle?: string): AttachedModuleForRuntime => ({
    id, triggers: [], lua_scripts: [], lorebook: [], asset_index: {}, low_level_access: false, custom_module_toggle,
  });
  expect(buildSyntheticStoredCard('c', data('own=Own\nshared=S'), {}, [module('m', 'shared=S=text'), module('n'), module('o', 'sel=Sel=select=a,b')]).toggle_defaults)
    .toEqual({ toggle_shared: '0', toggle_sel: '0', toggle_own: '0' });
  expect('toggle_defaults' in buildSyntheticStoredCard('c', data(), {})).toBe(false);
});
