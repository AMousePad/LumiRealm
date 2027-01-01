import { afterEach, expect, test } from 'bun:test';
import { mapRegex } from '../../src/core/mappers/regex.js';
import { listLivePromptRegexScripts } from '../../src/interceptors/prompt-regex-apply.js';
import { projectModuleRegexEntries } from '../../src/state/modules/module-artifact-project.js';

const original = (globalThis as { spindle?: unknown }).spindle;
afterEach(() => { Object.assign(globalThis, { spindle: original }); });

const script = { comment: '', type: 'editprocess', in: '{{user}}: \\p{L}+', out: '', flag: '<cbs>gu', ableFlag: true };

test('a prompt rule with a macro pattern still runs in unicode mode', async () => {
  for (const row of [
    mapRegex([script], { characterId: 'c' }).rows[0]!,
    projectModuleRegexEntries('m', 'Module', 'c', [script], () => 'id')[0]!,
  ]) {
    expect(row.flags).toBe('g');
    Object.assign(globalThis, { spindle: { regex_scripts: { getActive: async () => [row, { ...row, flags: 'gi' }] } } });
    const rules = await listLivePromptRegexScripts('c', 'chat', 'user');
    expect(rules.map((rule) => rule.flags)).toEqual(['gu', 'gi']);
  }
});
