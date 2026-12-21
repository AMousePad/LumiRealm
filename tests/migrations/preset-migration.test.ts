import { describe, expect, test } from 'bun:test';
import type { UserPresetDTO, UserPresetUpdateDTO } from 'lumiverse-spindle-types';
import { translateRisuPreset } from '../../src/core/preset/risup-translator.js';
import {
  isLegacyRisuPreset,
  isOwnedVerbatimPreset,
  readLumirealmPresetMeta,
} from '../../src/core/preset/owned-metadata.js';
import {
  autoMigrateSourceCapturedPresets,
  mergePresetInPlace,
  upgradePresetFromBytes,
  type PresetMigrationApi,
} from '../../src/migrations/preset.js';
import {
  PRESET_SOURCE_SCHEMA_VERSION,
  readPresetSource,
  writePresetSource,
  type PresetSourceStorageLike,
} from '../../src/state/preset-source-store.js';
import {
  markLegacyPresetWarned,
  readLegacyPresetWarned,
} from '../../src/state/legacy-preset-warnings.js';

function makeStorage(): PresetSourceStorageLike {
  const store = new Map<string, unknown>();
  const key = (path: string, userId?: string) => `${userId ?? ''}:${path}`;
  return {
    async delete(path: string, userId?: string) {
      store.delete(key(path, userId));
    },
    async list(prefix: string, userId?: string) {
      const full = key(prefix, userId);
      const out: string[] = [];
      for (const k of store.keys()) {
        if (k.startsWith(full)) out.push(k.slice(`${userId ?? ''}:`.length));
      }
      return out;
    },
    async getJson<T = unknown>(path: string, opts?: { fallback?: T; userId?: string }) {
      const k = key(path, opts?.userId);
      if (!store.has(k)) return opts?.fallback as T;
      return structuredClone(store.get(k)) as T;
    },
    async setJson(path: string, value: unknown, opts?: { userId?: string }) {
      store.set(key(path, opts?.userId), structuredClone(value));
    },
  };
}

function makePresetStore(initial: UserPresetDTO[]): {
  readonly api: PresetMigrationApi;
  readonly getById: (id: string) => UserPresetDTO;
} {
  const rows = new Map(initial.map((p) => [p.id, structuredClone(p)]));
  return {
    getById: (id) => rows.get(id)!,
    api: {
      async list() {
        const data = [...rows.values()].map((p) => structuredClone(p));
        return { data, total: data.length };
      },
      async get(presetId: string) {
        const row = rows.get(presetId);
        return row ? structuredClone(row) : null;
      },
      async update(presetId: string, input: UserPresetUpdateDTO) {
        const current = rows.get(presetId);
        if (!current) throw new Error('not found');
        if (input.expected_cache_revision !== current.cache_revision) {
          throw new Error('revision mismatch');
        }
        const next: UserPresetDTO = {
          ...current,
          ...(input.prompt_order !== undefined ? { prompt_order: structuredClone(input.prompt_order) as any } : {}),
          ...(input.prompts !== undefined ? { prompts: structuredClone(input.prompts) } : {}),
          ...(input.metadata !== undefined ? { metadata: structuredClone(input.metadata) } : {}),
          cache_revision: current.cache_revision + 1,
        };
        rows.set(presetId, next);
        return structuredClone(next);
      },
    },
  };
}

describe('Two-tier preset migration', () => {
  const rawPreset = {
    name: 'Test Risu Preset',
    customPromptTemplateToggle: '=Main=group\nstyle=Style Label=select=Soft,Sharp\nflag=Enable Flag=switch',
    templateDefaultVariables: 'tone=calm',
    promptTemplate: [
      { type: 'plain', type2: 'main', role: 'system', name: 'Rule Block', text: '{{#if_pure {{? {{getglobalvar::toggle_flag}}=1}}}}ON{{/if_pure}}' },
      { type: 'plain', type2: 'normal', role: 'system', name: 'Editable Block', text: 'Original {{? 2 + 2}}' },
      { type: 'description', role2: 'user', name: 'Desc Block', innerFormat: '<Desc>{{slot}}</Desc>' },
      { type: 'chat', rangeStart: 0, rangeEnd: 'end' },
    ],
  };

  test('Tier A auto-upgrades source-captured legacy preset in place while preserving edits, toggles, enabled state, and labels', async () => {
    const storage = makeStorage();
    const legacy = translateRisuPreset(rawPreset, 'test.risup', { owned: false, sourceCaptured: true });

    const blocks = structuredClone(legacy.preset.prompt_order!);
    const cat = blocks.find((b) => b.marker === 'category' && b.variables?.length)!;
    cat.name = 'Translated Group';
    const styleVar = cat.variables![0]!;
    styleVar.label = 'Translated Style';
    if (styleVar.type === 'select' && styleVar.options?.[1]) {
      styleVar.options[1].label = 'Translated Sharp';
    }

    const editable = blocks.find((b) => b.name === 'Editable Block')!;
    editable.content = 'User customized prompt text';
    editable.enabled = false;

    const existingPromptVars = structuredClone(legacy.preset.metadata!['promptVariables'] as Record<string, Record<string, unknown>>);
    existingPromptVars[cat.id]!['toggle_style'] = '1';
    existingPromptVars[cat.id]!['toggle_flag'] = 1;

    const existingPreset: UserPresetDTO = {
      id: 'preset-tier-a',
      name: legacy.preset.name,
      provider: 'loom',
      engine: 'classic',
      parameters: legacy.preset.parameters ?? {},
      prompt_order: blocks as any,
      prompts: {},
      metadata: {
        ...legacy.preset.metadata,
        promptVariables: existingPromptVars,
      },
      cache_revision: 3,
      created_at: 100,
      updated_at: 200,
    };

    await writePresetSource(storage, 'u1', {
      schema_version: PRESET_SOURCE_SCHEMA_VERSION,
      preset_id: 'preset-tier-a',
      filename: 'test.risup',
      imported_at: 100,
      source_sha256: legacy.sourceSha256,
      raw: rawPreset,
    });

    const { api, getById } = makePresetStore([existingPreset]);
    const res = await autoMigrateSourceCapturedPresets({ presetsApi: api, storage }, 'u1');

    expect(res.upgraded).toEqual(['preset-tier-a']);
    expect(res.failed).toEqual([]);
    expect(res.preservedEdits['preset-tier-a']).toEqual(['Editable Block']);

    const after = getById('preset-tier-a');
    expect(after.id).toBe('preset-tier-a');
    expect(after.prompts).toMatchObject({ promptBehavior: { emptySendNudge: '', newChatPrompt: '[Start a new chat]' } });
    expect(after.cache_revision).toBe(4);
    expect(isOwnedVerbatimPreset(after.metadata)).toBe(true);

    const ruleAfter = after.prompt_order.find((b) => b.name === 'Rule Block')!;
    expect(ruleAfter.content).toBe('{{#if_pure {{? {{getglobalvar::toggle_flag}}=1}}}}ON{{/if_pure}}');

    const editableAfter = after.prompt_order.find((b) => b.name === 'Editable Block')!;
    expect(editableAfter.content).toBe('User customized prompt text');
    expect(editableAfter.enabled).toBe(false);

    const descAfter = after.prompt_order.find((b) => b.name === 'Desc Block')!;
    expect(descAfter.marker).toBe('char_description');
    expect(descAfter.content).toBe('<Desc>{{slot}}</Desc>');

    const catAfter = after.prompt_order.find((b) => b.id === cat.id)!;
    expect(catAfter.name).toBe('Translated Group');
    const styleVarAfter = catAfter.variables![0]!;
    expect(styleVarAfter.label).toBe('Translated Style');
    expect(styleVarAfter.type === 'select' ? styleVarAfter.options?.[1]?.label : undefined).toBe('Translated Sharp');
    expect((after.metadata['promptVariables'] as any)[cat.id]).toEqual({
      toggle_style: '1',
      toggle_flag: 1,
    });
  });

  test('Tier B upgrades source-less legacy preset in place from .risup bytes, preserving ID, toggles, labels, and user edits', async () => {
    const storage = makeStorage();
    const legacy = translateRisuPreset(rawPreset, 'old.risup', { owned: false });

    const blocks = structuredClone(legacy.preset.prompt_order!);
    const cat = blocks.find((b) => b.marker === 'category' && b.variables?.length)!;
    cat.name = 'Custom Translated Category';
    const editable = blocks.find((b) => b.name === 'Editable Block')!;
    editable.content = 'My hand-edited block';

    const existingPromptVars = structuredClone(legacy.preset.metadata!['promptVariables'] as Record<string, Record<string, unknown>>);
    existingPromptVars[cat.id]!['toggle_style'] = '1';

    const existingPreset: UserPresetDTO = {
      id: 'preset-tier-b',
      name: legacy.preset.name,
      provider: 'loom',
      engine: 'classic',
      parameters: legacy.preset.parameters ?? {},
      prompt_order: blocks as any,
      prompts: { promptBehavior: { emptySendNudge: 'Custom nudge' }, completionSettings: { squashSystemMessages: false } },
      metadata: {
        source: 'risupreset',
        risuPresetName: rawPreset.name,
        promptVariables: existingPromptVars,
      },
      cache_revision: 1,
      created_at: 100,
      updated_at: 200,
    };

    expect(isLegacyRisuPreset(existingPreset.metadata)).toBe(true);

    const { api, getById } = makePresetStore([existingPreset]);
    const bytes = new TextEncoder().encode(JSON.stringify(rawPreset));
    const upgraded = await upgradePresetFromBytes(
      { presetsApi: api, storage },
      'u1',
      'preset-tier-b',
      bytes,
      'original.risup',
    );

    expect(upgraded.presetId).toBe('preset-tier-b');
    expect(upgraded.preservedVariablesCount).toBe(2);
    expect(upgraded.preservedUserEdits).toEqual(['Editable Block']);

    const after = getById('preset-tier-b');
    expect(isOwnedVerbatimPreset(after.metadata)).toBe(true);
    expect(readLumirealmPresetMeta(after.metadata)?.sourceCaptured).toBe(true);
    expect(after.prompts).toMatchObject({
      promptBehavior: { emptySendNudge: 'Custom nudge', newChatPrompt: '[Start a new chat]' },
      completionSettings: { squashSystemMessages: false },
    });
    expect(after.prompt_order.find((b) => b.name === 'Rule Block')!.content).toBe(
      '{{#if_pure {{? {{getglobalvar::toggle_flag}}=1}}}}ON{{/if_pure}}',
    );
    expect(after.prompt_order.find((b) => b.name === 'Editable Block')!.content).toBe('My hand-edited block');
    expect((after.metadata['promptVariables'] as any)[cat.id]['toggle_style']).toBe('1');
    expect(after.prompt_order.find((b) => b.id === cat.id)!.name).toBe('Custom Translated Category');

    const stored = await readPresetSource(storage, 'u1', 'preset-tier-b');
    expect(stored?.raw.name).toBe('Test Risu Preset');
  });

  test('Tier A and Tier B preserve user-added custom blocks, custom block promptVariables, and renamed block titles while dropping obsolete cache blocks', async () => {
    const storage = makeStorage();
    const legacy = translateRisuPreset(rawPreset, 'custom.risup', { owned: false, sourceCaptured: true });

    const blocks = structuredClone(legacy.preset.prompt_order!) as any[];
    const editable = blocks.find((b) => b.name === 'Editable Block')!;
    editable.name = 'Renamed Editable Title';

    const ruleIdx = blocks.findIndex((b) => b.name === 'Rule Block');
    blocks.splice(ruleIdx + 1, 0, {
      id: 'user-custom-block',
      name: 'My Custom Loom Block',
      role: 'system',
      enabled: true,
      position: 'pre_history',
      depth: 0,
      marker: null,
      content: 'Custom user instruction',
      isLocked: false,
      color: null,
      injectionTrigger: [],
      group: null,
      variables: [
        { id: 'v-custom', name: 'custom_var', label: 'Custom Var', type: 'text', defaultValue: 'abc' },
      ],
    });
    blocks.push({
      id: 'legacy-cache-block',
      name: 'Cache',
      role: 'system',
      enabled: true,
      position: 'pre_history',
      depth: 0,
      marker: null,
      content: '',
      isLocked: false,
      color: null,
      injectionTrigger: [],
      group: null,
    });

    const existingPromptVars = structuredClone(legacy.preset.metadata!['promptVariables'] as Record<string, Record<string, unknown>>);
    existingPromptVars['user-custom-block'] = { custom_var: 'user-edited-val' };

    const existingLumirealm = structuredClone(readLumirealmPresetMeta(legacy.preset.metadata)!) as any;
    existingLumirealm.blockMeta['legacy-cache-block'] = {
      itemIndex: 99,
      type: 'cache',
      baselineSha256: 'deadbeef',
    };

    const existingPreset: UserPresetDTO = {
      id: 'preset-custom-preserve',
      name: legacy.preset.name,
      provider: 'loom',
      engine: 'classic',
      parameters: legacy.preset.parameters ?? {},
      prompt_order: blocks,
      prompts: {},
      metadata: {
        ...legacy.preset.metadata,
        promptVariables: existingPromptVars,
        lumirealm: existingLumirealm,
      },
      cache_revision: 1,
      created_at: 100,
      updated_at: 200,
    };

    await writePresetSource(storage, 'u1', {
      schema_version: PRESET_SOURCE_SCHEMA_VERSION,
      preset_id: 'preset-custom-preserve',
      filename: 'custom.risup',
      imported_at: 100,
      source_sha256: legacy.sourceSha256,
      raw: rawPreset,
    });

    const { api, getById } = makePresetStore([existingPreset]);
    const res = await autoMigrateSourceCapturedPresets({ presetsApi: api, storage }, 'u1');
    expect(res.upgraded).toEqual(['preset-custom-preserve']);

    const after = getById('preset-custom-preserve');
    const renamedAfter = after.prompt_order.find((b) => b.id === editable.id)!;
    expect(renamedAfter.name).toBe('Renamed Editable Title');

    const customAfter = after.prompt_order.find((b) => b.id === 'user-custom-block')!;
    expect(customAfter).toBeDefined();
    expect(customAfter.content).toBe('Custom user instruction');
    const ruleAfterIdx = after.prompt_order.findIndex((b) => b.name === 'Rule Block');
    const customAfterIdx = after.prompt_order.findIndex((b) => b.id === 'user-custom-block');
    expect(customAfterIdx).toBe(ruleAfterIdx + 1);
    expect((after.metadata['promptVariables'] as any)['user-custom-block']).toEqual({
      custom_var: 'user-edited-val',
    });

    expect(after.prompt_order.find((b) => b.id === 'legacy-cache-block')).toBeUndefined();
  });

  for (const captured of [true, false]) {
    test(`restores the source of edited and renamed translated blocks (archived=${captured})`, async () => {
      const raw = {
        name: 'Variables',
        promptTemplate: [
          { type: 'plain', role: 'system', name: 'Rule', text: 'Value={{getvar::x}}' },
          { type: 'plain', role: 'system', name: 'Other', text: 'A {{getvar::x}} B {{getvar::y}} C' },
          { type: 'description', role2: 'user', name: 'Desc', innerFormat: '[{{slot}}]' },
          { type: 'chat' },
        ],
      };
      const legacy = translateRisuPreset(raw, 'test.risup', { owned: false, sourceCaptured: captured });
      const blocks = legacy.preset.prompt_order!;
      const rule = blocks.find(b => b.name === 'Rule')!;
      const other = blocks.find(b => b.name === 'Other')!;
      const desc = blocks.find(b => b.name === 'Desc')!;
      expect(rule.content).toBe('Value={{risuChatVar::x}}');
      rule.name = 'New title';
      rule.enabled = false;
      other.content = 'First {{risuChatVar::x}} or {{risuChatVar::z}} (edited)';
      desc.content += ' (edited)';
      const existing = {
        id: 'preset-edits', cache_revision: 1, created_at: 1, updated_at: 1, ...legacy.preset,
      } as UserPresetDTO;
      const { api, getById } = makePresetStore([existing]);
      const storage = makeStorage();
      if (captured) {
        await writePresetSource(storage, 'u1', {
          schema_version: PRESET_SOURCE_SCHEMA_VERSION, preset_id: existing.id,
          filename: 'test.risup', imported_at: 1, source_sha256: legacy.sourceSha256, raw,
        });
        const result = await autoMigrateSourceCapturedPresets({ presetsApi: api, storage }, 'u1');
        expect(result.failed).toEqual([]);
        expect(result.upgraded).toEqual([existing.id]);
        expect((await autoMigrateSourceCapturedPresets({ presetsApi: api, storage }, 'u1')).upgraded).toEqual([]);
      } else {
        await upgradePresetFromBytes({ presetsApi: api, storage }, 'u1', existing.id,
          new TextEncoder().encode(JSON.stringify(raw)), 'test.risup');
      }
      const after = getById(existing.id);
      expect(after.prompt_order.filter(b => b.name === 'Rule' || b.name === 'New title')).toMatchObject([
        { id: rule.id, name: 'New title', enabled: false, content: 'Value={{getvar::x}}' },
      ]);
      expect(after.prompt_order.find(b => b.id === other.id)?.content).toBe('First {{getvar::x}} or {{getvar::z}} (edited)');
      expect(after.prompt_order.find(b => b.id === desc.id)?.content).toBe('[{{slot}}] (edited)');
      expect(after.cache_revision).toBe(2);
    });
  }

  for (const sourceCaptured of [true, false]) {
    test(`restores host helpers added to edited and custom blocks (archived=${sourceCaptured})`, () => {
      const raw = { name: 'Variables', promptTemplate: [
        { type: 'plain', name: 'First', text: 'X={{getvar::x}}' },
        { type: 'plain', name: 'Second', text: 'Plain' },
        { type: 'plain', name: 'Third', text: 'See {{risuChatVar::literal}}' },
        { type: 'plain', name: 'Fourth', text: 'Old {{getvar::x}}' },
      ] };
      const legacy = translateRisuPreset(raw, 'variables.risup', { sourceCaptured });
      const existing = { ...legacy.preset, id: 'edits', cache_revision: 2, created_at: 1, updated_at: 1 } as UserPresetDTO;
      if (!sourceCaptured) delete existing.metadata['lumirealm'];
      const get = (name: string) => existing.prompt_order.find(b => b.name === name)!;
      get('First').content += ' Y={{risuChatVar::y}}';
      get('Second').content += ' {{risuEqual::{{risuGlobalVar::flag}}::1}}';
      get('Third').content += ' example';
      get('Fourth').content = 'New {{risuChatVar::x}} / {{risuLength::abc}}';
      existing.prompt_order.push({ ...get('First'), id: 'extra', name: 'Extra', content: '{{risuAnd::1::0}}' });
      const merged = mergePresetInPlace(existing, raw);
      const content = (name: string) => merged.prompt_order.find(b => b.name === name)?.content;
      expect(content('First')).toBe('X={{getvar::x}} Y={{getvar::y}}');
      expect(content('Second')).toBe('Plain {{equal::{{getglobalvar::flag}}::1}}');
      expect(content('Third')).toBe('See {{risuChatVar::literal}} example');
      expect(content('Fourth')).toBe('New {{getvar::x}} / {{length::abc}}');
      expect(content('Extra')).toBe('{{and::1::0}}');
    });
  }

  test('rejects an empty replacement template when translated blocks have no source match', () => {
    const raw = { name: 'Rules', promptTemplate: [{ type: 'plain', name: 'X', text: '{{getvar::x}}' }, { type: 'chat' }] };
    const { preset } = translateRisuPreset(raw, 'rules.risup');
    const existing = { ...preset, id: 'rules', cache_revision: 2, created_at: 1, updated_at: 1 } as UserPresetDTO;
    delete existing.metadata['lumirealm'];
    expect(() => mergePresetInPlace(existing, { ...raw, promptTemplate: [] })).toThrow(/original|match/i);
  });

  test('refuses ambiguous added list helpers before saving any changes', async () => {
    const raw = { name: 'Lists', promptTemplate: [{ type: 'plain', name: 'Rule', text: 'List' }] };
    const { preset } = translateRisuPreset(raw, 'rules.risup');
    const existing = { ...preset, id: 'lists', cache_revision: 1, created_at: 1, updated_at: 1 } as UserPresetDTO;
    existing.prompt_order.find(b => b.name === 'Rule')!.content += ' {{risuList::a§b}}';
    const { api, getById } = makePresetStore([existing]);
    const storage = makeStorage();
    await expect(upgradePresetFromBytes({ presetsApi: api, storage }, 'u1', existing.id,
      new TextEncoder().encode(JSON.stringify(raw)), 'rules.risup')).rejects.toThrow(/Rule/);
    expect(getById(existing.id)).toEqual(existing);
    expect(await readPresetSource(storage, 'u1', existing.id)).toBeNull();
  });

  function legacyPair(first: { text: string; name?: string }, second: { text: string; name?: string }) {
    const raw = { name: 'Rules', promptTemplate: [
      { type: 'plain', ...first }, { type: 'plain', ...second }, { type: 'chat' },
    ] };
    const { preset } = translateRisuPreset(raw, 'rules.risup');
    const existing = { ...preset, id: 'rules', cache_revision: 2, created_at: 1, updated_at: 1 } as UserPresetDTO;
    delete existing.metadata['lumirealm'];
    return { raw, existing };
  }

  test('reserves an exact later sibling before matching a deleted block with the same default name', () => {
    const text = '{{settempvar::x::Y}}{{gettempvar::x}}';
    const { raw, existing } = legacyPair({ text: 'Old' }, { text });
    existing.prompt_order = existing.prompt_order.filter(b => b.content !== 'Old');
    const kept = existing.prompt_order.find(b => b.content.includes('{{setvar'))!;
    const merged = mergePresetInPlace(existing, raw);
    expect(merged.prompt_order.filter(b => b.content)).toMatchObject([{ id: kept.id, content: text }]);
    expect(readLumirealmPresetMeta(merged.metadata)?.blockMeta?.[kept.id]?.itemIndex).toBe(1);
  });

  test('restores an extended surviving sibling before assigning a deleted block by title', () => {
    const text = '{{settempvar::x::Y}}{{gettempvar::x}}';
    const { raw, existing } = legacyPair({ text: 'Old' }, { text });
    existing.prompt_order = existing.prompt_order.filter(b => b.content !== 'Old');
    const kept = existing.prompt_order.find(b => b.content.includes('{{setvar'))!;
    kept.content += ' (edited)';
    const merged = mergePresetInPlace(existing, raw);
    expect(merged.prompt_order.filter(b => b.content)).toMatchObject([{ id: kept.id, content: text + ' (edited)' }]);
    expect(readLumirealmPresetMeta(merged.metadata)?.blockMeta?.[kept.id]?.itemIndex).toBe(1);
    kept.name = 'New title';
    kept.content = 'Added: ' + kept.content;
    const renamed = mergePresetInPlace(existing, raw);
    expect(renamed.prompt_order.filter(b => b.content)).toMatchObject([
      { id: kept.id, name: kept.name, content: 'Added: ' + text + ' (edited)' },
    ]);
    existing.prompt_order.push({ ...kept, id: 'custom', name: 'Prompt Block', content: 'Notes' });
    const custom = mergePresetInPlace(existing, raw);
    expect(custom.prompt_order.find(b => b.id === kept.id)?.content).toBe('Added: ' + text + ' (edited)');
    expect(custom.prompt_order.find(b => b.id === 'custom')?.content).toBe('Notes');
  });

  test('matches extended siblings before assigning the remaining internal edit with a shared title', () => {
    const text = '{{settempvar::x::Y}}{{gettempvar::x}}';
    const { raw, existing } = legacyPair({ text: 'Some old text' }, { text });
    const first = existing.prompt_order.find(b => b.content === 'Some old text')!;
    const second = existing.prompt_order.find(b => b.content.includes('{{setvar'))!;
    first.content = 'Some new text';
    second.content += ' (edited)';
    expect(mergePresetInPlace(existing, raw).prompt_order.filter(b => b.content)).toMatchObject([
      { id: first.id, content: first.content }, { id: second.id, content: text + ' (edited)' },
    ]);
  });

  test('a substring in a named edit does not claim a deleted sibling with a different title', () => {
    const { raw, existing } = legacyPair(
      { name: 'Deleted', text: 'word' },
      { name: 'Kept', text: 'A word {{gettempvar::x}}' },
    );
    existing.prompt_order = existing.prompt_order.filter(b => b.name !== 'Deleted');
    const kept = existing.prompt_order.find(b => b.name === 'Kept')!;
    kept.content = kept.content.replace('A word', 'The word');
    const merged = mergePresetInPlace(existing, raw);
    expect(merged.prompt_order.filter(b => b.content)).toMatchObject([{ id: kept.id, content: 'The word {{gettempvar::x}}' }]);
    expect(readLumirealmPresetMeta(merged.metadata)?.blockMeta?.[kept.id]?.itemIndex).toBe(1);
  });

  test('a deleted separator inside an edited sibling does not take its intact temporary variable calls', () => {
    const text = 'Before\n---\n{{settempvar::x::Y}}{{tempvar::x}}';
    const { raw, existing } = legacyPair({ text: '---' }, { text });
    existing.prompt_order = existing.prompt_order.filter(b => b.content !== '---');
    const kept = existing.prompt_order.find(b => b.content.includes('{{setvar'))!;
    kept.content = kept.content.replace('Before', 'After');
    for (const name of [kept.name, 'Revised']) {
      kept.name = name;
      const merged = mergePresetInPlace(existing, raw);
      expect(merged.prompt_order.filter(b => b.content)).toMatchObject([
        { id: kept.id, name, content: text.replace('Before', 'After') },
      ]);
      expect(readLumirealmPresetMeta(merged.metadata)?.blockMeta?.[kept.id]?.itemIndex).toBe(1);
    }
  });

  test('a shared fragment with no distinguishing calls cannot identify a deleted sibling', async () => {
    const { raw, existing } = legacyPair({ text: '---' }, { text: 'Before\n---\n{{gettempvar::x}}' });
    existing.prompt_order = existing.prompt_order.filter(b => b.content !== '---');
    existing.prompt_order.find(b => b.content.includes('Before'))!.content = 'After\n---\n{{getvar::y}}';
    const { api, getById } = makePresetStore([existing]);
    const storage = makeStorage();
    await expect(upgradePresetFromBytes({ presetsApi: api, storage }, 'u1', existing.id,
      new TextEncoder().encode(JSON.stringify(raw)), 'rules.risup')).rejects.toThrow(/ambiguous/i);
    expect(getById(existing.id)).toEqual(existing);
    expect(await readPresetSource(storage, 'u1', existing.id)).toBeNull();
  });

  test('conflicting sibling edits without source identities leave the preset and archive untouched', async () => {
    const { raw, existing } = legacyPair({ text: '{{slot::x}}' }, { text: '{{gettempvar::x}}' });
    const [removed, kept] = existing.prompt_order.filter(b => b.content === '{{getvar::x}}');
    existing.prompt_order = existing.prompt_order.filter(b => b.id !== removed!.id);
    for (const content of ['{{getvar::x}} (edited)', '{{getvar::y}}']) {
      kept!.content = content;
      const { api, getById } = makePresetStore([existing]);
      const storage = makeStorage();
      await expect(upgradePresetFromBytes({ presetsApi: api, storage }, 'u1', existing.id,
        new TextEncoder().encode(JSON.stringify(raw)), 'rules.risup')).rejects.toThrow(/ambiguous/i);
      expect(getById(existing.id)).toEqual(existing);
      expect(await readPresetSource(storage, 'u1', existing.id)).toBeNull();
    }
  });

  test('re-upload pairs equivalent duplicate blocks in occurrence order and preserves both identities', async () => {
    for (const text of ['---', '{{settempvar::x::Y}}{{gettempvar::x}}']) {
      const { raw, existing } = legacyPair({ text }, { text });
      const pair = existing.prompt_order.filter(b => b.name === 'Prompt Block');
      expect(pair).toHaveLength(2);
      const { api, getById } = makePresetStore([existing]);
      await upgradePresetFromBytes({ presetsApi: api, storage: makeStorage() }, 'u1', existing.id,
        new TextEncoder().encode(JSON.stringify(raw)), 'rules.risup');
      const result = getById(existing.id);
      const kept = result.prompt_order.filter(b => b.name === 'Prompt Block');
      expect(kept).toMatchObject(pair.map(b => ({ id: b.id, content: text })));
      const meta = readLumirealmPresetMeta(result.metadata);
      expect(kept.map(b => meta?.blockMeta?.[b.id]?.itemIndex)).toEqual([0, 1]);
    }
  });

  test('matches repeated source rules one-to-one when both have edits', () => {
    const text = '{{gettempvar::x}}';
    const { raw, existing } = legacyPair({ text }, { text });
    const pair = existing.prompt_order.filter(b => b.name === 'Prompt Block');
    pair.forEach((b, i) => { b.content += ' ' + i; });
    const result = mergePresetInPlace(existing, raw);
    expect(result.prompt_order.filter(b => b.name === 'Prompt Block')).toMatchObject(
      pair.map((b, i) => ({ id: b.id, content: text + ' ' + i })),
    );
  });

  test('matching text cannot hide different runtime settings on source siblings', () => {
    const { raw, existing } = legacyPair({ text: '---' }, { text: '---' });
    Object.assign(raw.promptTemplate[1]!, { type2: 'jailbreak' });
    expect(() => mergePresetInPlace(existing, raw)).toThrow(/ambiguous/i);
  });

  test('does not guess between two identical translated siblings with different Risu calls', () => {
    const { raw, existing } = legacyPair({ text: '{{slot::x}}' }, { text: '{{gettempvar::x}}' });
    const copies = existing.prompt_order.filter(b => b.content === '{{getvar::x}}');
    expect(copies).toHaveLength(2);
    existing.prompt_order = existing.prompt_order.filter(b => b.id !== copies[0]!.id);
    expect(() => mergePresetInPlace(existing, raw)).toThrow(/ambiguous/i);
  });

  test('keeps one synthetic history and the same ID after a title and text edit without metadata', async () => {
    const raw = { name: 'Rule', promptTemplate: [{ type: 'plain', name: 'Rule', text: 'Value={{getvar::x}}' }] };
    const legacy = translateRisuPreset(raw, 'rule.risup');
    const rule = legacy.preset.prompt_order!.find(b => b.name === 'Rule')!;
    rule.name = 'Revised';
    rule.content += ' (edited)';
    const existing = { id: 'preset-no-chat', cache_revision: 1, created_at: 1, updated_at: 1, ...legacy.preset } as UserPresetDTO;
    const { api, getById } = makePresetStore([existing]);
    await upgradePresetFromBytes({ presetsApi: api, storage: makeStorage() }, 'u1', existing.id,
      new TextEncoder().encode(JSON.stringify(raw)), 'test.risup');
    const result = getById(existing.id).prompt_order;
    expect(result.filter(b => b.marker === 'chat_history')).toHaveLength(1);
    expect(result.filter(b => b.content)).toMatchObject([
      { name: 'Revised', id: rule.id, content: 'Value={{getvar::x}} (edited)' },
    ]);
  });

  for (const sourceCaptured of [false, true]) {
    test(`respects missing blocks and adds only new structural slots (captured=${sourceCaptured})`, () => {
      const raw = { name: 'Rules', promptTemplate: [
        { type: 'plain', name: 'A', text: 'Removed' }, { type: 'plain', name: 'B', text: 'Kept' }, { type: 'chat' },
      ] };
      const legacy = translateRisuPreset(raw, 'rules.risup', { sourceCaptured });
      const existing = { ...legacy.preset, id: 'rules', cache_revision: 1, created_at: 1, updated_at: 1 } as UserPresetDTO;
      existing.prompt_order = existing.prompt_order.filter(b => b.name !== 'A');
      const merged = mergePresetInPlace(existing, raw);
      expect(merged.prompt_order.filter(b => b.content).map(b => b.content)).toEqual(['Kept']);
      expect(merged.prompt_order.filter(b => b.name === 'Post Everything')).toHaveLength(1);
    });
  }

  test('keeps edits and saved variables on repurposed cache placeholders', () => {
    const raw = { name: 'Caching', promptTemplate: [
      { type: 'cache', name: 'One' }, { type: 'cache', name: 'Two' }, { type: 'cache', name: 'Three' }, { type: 'chat' },
    ] };
    const legacy = translateRisuPreset(raw, 'cache.risup', { sourceCaptured: true });
    const existing = { ...legacy.preset, id: 'cache', cache_revision: 1, created_at: 1, updated_at: 1 } as UserPresetDTO;
    const one = existing.prompt_order.find(b => b.name === 'One')!;
    const two = existing.prompt_order.find(b => b.name === 'Two')!;
    one.name = 'Instructions';
    one.content = 'User addition';
    two.variables = [{ id: 'a', name: 'mood', label: 'Mood', type: 'text', defaultValue: 'plain' }];
    existing.metadata = { ...existing.metadata, promptVariables: { [two.id]: { mood: 'calm' } } };
    const merged = mergePresetInPlace(existing, raw);
    expect(merged.prompt_order.find(b => b.id === one.id)).toMatchObject({ name: 'Instructions', content: 'User addition' });
    expect(merged.prompt_order.find(b => b.id === two.id)?.variables).toEqual(two.variables);
    expect(merged.metadata['promptVariables']).toMatchObject({ [two.id]: { mood: 'calm' } });
    expect(merged.prompt_order.some(b => b.name === 'Three')).toBe(false);
    expect(merged.preservedUserEdits).toContain('Instructions');
  });

  test('a type switch drops stale plain text but retains a new wrapper edited after import', () => {
    const raw = { name: 'Converted', promptTemplate: [
      { type: 'description', name: 'Card', text: 'Old' }, { type: 'persona', name: 'Bio', text: 'Old' }, { type: 'chat' },
    ] };
    const legacy = translateRisuPreset(raw, 'converted.risup', { sourceCaptured: true });
    const existing = { ...legacy.preset, id: 'converted', cache_revision: 1, created_at: 1, updated_at: 1 } as UserPresetDTO;
    const bio = existing.prompt_order.find(b => b.name === 'Bio')!;
    bio.content = 'My profile';
    const merged = mergePresetInPlace(existing, raw);
    expect(merged.prompt_order.find(b => b.name === 'Card')?.content).toBe('');
    expect(merged.prompt_order.find(b => b.id === bio.id)?.content).toBe('My profile');
  });

  test('edited implicit slots retain their dynamic values while unedited wrappers stay empty', () => {
    const raw = { name: 'Slots', promptTemplate: [
      { type: 'authornote' }, { type: 'persona' }, { type: 'description' }, { type: 'authornote', name: 'Other' }, { type: 'chat' },
    ] };
    const legacy = translateRisuPreset(raw, 'slots.risup', { sourceCaptured: true });
    const existing = { ...legacy.preset, id: 'slots', cache_revision: 1, created_at: 1, updated_at: 1 } as UserPresetDTO;
    const wrapped = existing.prompt_order.filter(b => b.content && b.name !== 'Other');
    for (const block of wrapped) block.content = 'Before ' + block.content + ' After';
    const merged = mergePresetInPlace(existing, raw);
    expect(wrapped).toHaveLength(3);
    for (const block of wrapped) {
      expect(merged.prompt_order.find(b => b.id === block.id)?.content).toBe('Before {{slot}} After');
    }
    expect(merged.prompt_order.find(b => b.name === 'Other')?.content).toBe('');
  });

  test('a renamed and internally edited legacy block never becomes two messages', () => {
    const raw = { name: 'Rules', promptTemplate: [
      { type: 'plain', name: 'First', text: 'One word {{getvar::x}}' },
      { type: 'plain', name: 'Second', text: 'Another {{getvar::y}}' }, { type: 'chat' },
    ] };
    const legacy = translateRisuPreset(raw, 'rules.risup');
    const existing = { ...legacy.preset, id: 'renamed', cache_revision: 1, created_at: 1, updated_at: 1 } as UserPresetDTO;
    const first = existing.prompt_order.find(b => b.name === 'First')!;
    first.name = 'Changed';
    first.content = first.content.replace('word', 'phrase');
    const merged = mergePresetInPlace(existing, raw);
    expect(merged.prompt_order.filter(b => b.content)).toMatchObject([
      { name: 'Changed', id: first.id, content: 'One phrase {{getvar::x}}' },
      { name: 'Second', content: 'Another {{getvar::y}}' },
    ]);
    existing.prompt_order.push({ ...first, name: 'Custom', id: 'second-choice' });
    expect(() => mergePresetInPlace(existing, raw)).toThrow(/ambiguous|identify/i);
  });

  test('expands ChatML after restoring edits and preserves the block placement and first ID', () => {
    const text = '<|im_start|>user Hi {{getvar::x}}<|im_end|><|im_start|>assistant\n<Thoughts>private</Thoughts>Ok<|im_end|>';
    const raw = { name: 'Example', promptTemplate: [{ type: 'chatML', name: 'Few shot', text }, { type: 'chat' }] };
    const legacy = translateRisuPreset(raw, 'source.risup', { sourceCaptured: true });
    const existing = { ...legacy.preset, id: 'example', cache_revision: 2, created_at: 1, updated_at: 1 } as UserPresetDTO;
    const first = existing.prompt_order.find(block => block.name === 'Few shot')!;
    first.content = first.content.replace('Hi', 'Welcome');
    first.enabled = false;
    const merged = mergePresetInPlace(existing, raw);
    const meta = readLumirealmPresetMeta(merged.metadata)!;
    const chatML = merged.prompt_order.filter(b => meta.blockMeta?.[b.id]?.type === 'chatML');
    expect(chatML).toMatchObject([
      { id: first.id, role: 'user', content: 'Welcome {{getvar::x}}', enabled: false, position: 'pre_history' },
      { role: 'assistant', content: 'Ok', enabled: false, position: 'pre_history' },
    ]);
    expect(chatML.map(b => meta.blockMeta?.[b.id]?.partIndex)).toEqual([0, 1]);
    expect(merged.preservedUserEdits).toContain('Few shot');
  });

  test('ChatML keeps CBS verbatim per role and rejects malformed input before saving', () => {
    const translate = (text: string) => translateRisuPreset({
      promptTemplate: [{ type: 'chatML', text }, { type: 'chat' }],
    }, 'example.risup', { owned: true });
    const { preset } = translate(' <|im_start|>system<|im_sep|>{{getvar::x}}<|im_end|><|im_start|>other three<|im_end|> ');
    expect(preset.prompt_order!.slice(0, 2)).toMatchObject([
      { role: 'system', content: '{{getvar::x}}' }, { role: 'user', content: 'other three' },
    ]);
    expect(() => translate('No opening marker')).toThrow(/ChatML/);
  });

  test('a partial archive write leaves a legacy preset untouched and retryable', async () => {
    const legacy = translateRisuPreset(rawPreset, 'source.risup');
    const existing = { ...legacy.preset, id: 'retry', cache_revision: 2, created_at: 1, updated_at: 1 } as UserPresetDTO;
    const { api, getById } = makePresetStore([existing]);
    const storage = makeStorage();
    const set = storage.setJson;
    storage.setJson = async (...args) => { await set(...args); throw new Error('write failed'); };
    const upgrade = () => upgradePresetFromBytes({ presetsApi: api, storage }, 'u1', existing.id,
      new TextEncoder().encode(JSON.stringify(rawPreset)), 'source.risup');
    await expect(upgrade()).rejects.toThrow(/write failed/);
    expect(getById(existing.id)).toEqual(existing);
    expect(await readPresetSource(storage, 'u1', existing.id)).toBeNull();
    storage.setJson = set;
    await upgrade();
    expect(isOwnedVerbatimPreset(getById(existing.id).metadata)).toBe(true);
    expect((await readPresetSource(storage, 'u1', existing.id))?.raw).toEqual(rawPreset);
  });

  test('a revision conflict only removes an archive staged by this upgrade', async () => {
    const legacy = translateRisuPreset(rawPreset, 'source.risup');
    const existing = { ...legacy.preset, id: 'conflict', cache_revision: 2, created_at: 1, updated_at: 1 } as UserPresetDTO;
    const { api } = makePresetStore([existing]);
    const storage = makeStorage();
    const bytes = new TextEncoder().encode(JSON.stringify(rawPreset));
    const upgrade = () => upgradePresetFromBytes({ presetsApi: api, storage }, 'u1', existing.id, bytes, 'source.risup');
    api.update = async () => {
      expect((await readPresetSource(storage, 'u1', existing.id))?.raw).toEqual(rawPreset);
      throw new Error('revision mismatch');
    };
    await expect(upgrade()).rejects.toThrow(/revision mismatch/);
    expect(await readPresetSource(storage, 'u1', existing.id)).toBeNull();
    const previous = { schema_version: PRESET_SOURCE_SCHEMA_VERSION, preset_id: existing.id, filename: 'older.risup',
      imported_at: 1, source_sha256: legacy.sourceSha256, raw: rawPreset };
    await writePresetSource(storage, 'u1', previous);
    await expect(upgrade()).rejects.toThrow(/revision mismatch/);
    expect(await readPresetSource(storage, 'u1', existing.id)).toEqual(previous);
  });

  test('isolates damaged sources and read errors from other automatic migrations', async () => {
    const legacy = translateRisuPreset(rawPreset, 'source.risup', { sourceCaptured: true });
    const rows = ['bad-read', 'bad-id', 'bad-data', 'good'].map(id => ({
      ...legacy.preset, id, cache_revision: 2, created_at: 1, updated_at: 1,
    } as UserPresetDTO));
    const { api, getById } = makePresetStore(rows);
    const storage = makeStorage();
    const read = storage.getJson;
    storage.getJson = (path, opts) => {
      if (path.endsWith('bad-read.json')) throw new Error('read failed');
      return read(path, opts);
    };
    for (const { id } of rows) {
      await storage.setJson(`lumirealm/presets/${id}.json`, {
        schema_version: PRESET_SOURCE_SCHEMA_VERSION, preset_id: id === 'bad-id' ? 'other' : id,
        filename: 'source.risup', imported_at: 1, source_sha256: id === 'bad-data' ? 'incorrect' : legacy.sourceSha256, raw: rawPreset,
      }, { userId: 'u1' });
    }
    const result = await autoMigrateSourceCapturedPresets({ presetsApi: api, storage }, 'u1');
    expect(result.upgraded).toEqual(['good']);
    expect(result.failed.map(f => f.presetId)).toEqual(['bad-read', 'bad-id', 'bad-data']);
    for (const row of rows.slice(0, -1)) expect(getById(row.id)).toEqual(row);
  });

  test('rejects ambiguous translated edits before modifying the preset or source archive', async () => {
    const raw = { name: 'Rule', promptTemplate: [{ type: 'plain', name: 'Rule', text: '{{getvar::x}}' }] };
    const legacy = translateRisuPreset(raw, 'rule.risup');
    const rule = legacy.preset.prompt_order!.find(b => b.name === 'Rule')!;
    rule.content = '{{myReader::x}}';
    const existing = { id: 'preset-overlap', cache_revision: 1, created_at: 1, updated_at: 1, ...legacy.preset } as UserPresetDTO;
    const { api, getById } = makePresetStore([existing]);
    const storage = makeStorage();
    await expect(upgradePresetFromBytes({ presetsApi: api, storage }, 'u1', existing.id,
      new TextEncoder().encode(JSON.stringify(raw)), 'test.risup')).rejects.toThrow(/Rule/);
    expect(getById(existing.id)).toEqual(existing);
    expect(await readPresetSource(storage, 'u1', existing.id)).toBeNull();
  });

  for (const captured of [false, true]) {
    test(`preserves edited placement, activation, variable identity and order (captured=${captured})`, () => {
      const { preset } = translateRisuPreset(rawPreset, 'source.risup', { owned: false, sourceCaptured: captured });
      const existing = { ...preset, id: 'edited', cache_revision: 2, created_at: 1, updated_at: 1 } as UserPresetDTO;
      if (!captured) delete existing.metadata['lumirealm'];
      const cat = existing.prompt_order.find(b => b.variables?.length)!;
      const rule = existing.prompt_order.find(b => b.name === 'Rule Block')!;
      const editable = existing.prompt_order.find(b => b.name === 'Editable Block')!;
      const originalVar = structuredClone(cat.variables![0]!);
      const added = { id: 'custom', type: 'text' as const, name: 'detail', label: 'Detail', defaultValue: 'Default' };
      Object.assign(editable, {
        role: 'assistant', position: 'in_history', depth: 4,
        injectionTrigger: ['continue'], characterTagTrigger: ['crew'], isLocked: true,
        group: 'my-group', color: '#123456', variables: [added],
      });
      const values = existing.metadata['promptVariables'] as Record<string, Record<string, unknown>>;
      values[editable.id] = { detail: 'My value' };
      cat.variables!.push({ ...added, id: 'another' });
      values[cat.id]!['detail'] = 'Other value';
      const i = existing.prompt_order.indexOf(editable);
      const j = existing.prompt_order.indexOf(rule);
      [existing.prompt_order[i], existing.prompt_order[j]] = [rule, editable];
      const merged = mergePresetInPlace(existing, rawPreset);
      expect<unknown>(merged.prompt_order.filter(b => b.name === editable.name))
        .toEqual([{ ...editable, content: 'Original {{? 2 + 2}}' }]);
      expect(merged.prompt_order.findIndex(b => b.id === editable.id)).toBeLessThan(merged.prompt_order.findIndex(b => b.id === rule.id));
      expect(merged.prompt_order.find(b => b.id === cat.id)?.variables).toEqual([originalVar, ...cat.variables!.slice(1)]);
      expect(merged.metadata['promptVariables']).toEqual(values);
    });
  }

  test('stops before rewriting a host-only binding or a shared block on an older host', () => {
    const { preset } = translateRisuPreset(rawPreset, 'source.risup', { owned: false, sourceCaptured: true });
    const existing = { ...preset, id: 'linked', cache_revision: 2, created_at: 1, updated_at: 1 } as UserPresetDTO;
    const block = existing.prompt_order.find(b => b.name === 'Editable Block')!;
    Object.assign(block, { placementBinding: { variableId: 'v', options: {} } });
    expect(() => mergePresetInPlace(existing, rawPreset)).toThrow(/link|binding/i);
    const linked = mergePresetInPlace(existing, rawPreset, undefined, { preserveBlockLinks: true });
    expect(linked.prompt_order.find(b => b.id === block.id)).not.toHaveProperty('placementBinding');
    Object.assign(block, { placementBinding: undefined, stashId: 'shared' });
    expect(() => mergePresetInPlace(existing, rawPreset)).toThrow(/link|shared/i);
    Object.assign(block, { sealed: true });
    expect(() => mergePresetInPlace(existing, rawPreset, undefined, { preserveBlockLinks: true })).toThrow(/sealed/i);
  });

  test('legacy preset warning tracks one-time notices per preset ID', async () => {
    const storage = makeStorage();
    expect((await readLegacyPresetWarned(storage, 'u1')).size).toBe(0);
    expect(await markLegacyPresetWarned(storage, 'u1', 'p-1')).toEqual({ alreadyWarned: false });
    expect(await markLegacyPresetWarned(storage, 'u1', 'p-1')).toEqual({ alreadyWarned: true });
    expect((await readLegacyPresetWarned(storage, 'u1')).has('p-1')).toBe(true);
  });
});
