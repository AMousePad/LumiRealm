import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import { runPipeline } from '../../src/interpreter/evaluator/pipeline.js';
import { parseRisuDefaultVariables } from '../../src/core/preset/owned-metadata.js';
import { assembleRisuPromptTemplate } from '../../src/core/preset/runtime-evaluator.js';
import goldenJson from './preset-parity-golden.json';
import {
  DEFAULT_CHAR_ID,
  DEFAULT_CHAT_ID,
  FIXED_CLOCK_MS,
  FIXED_RANDOM,
  tier1Cases,
  tier2Cases,
  type PresetParityGoldenFile,
  type Tier1ParityInput,
} from './preset-parity-inputs.js';

const golden = goldenJson as PresetParityGoldenFile;

interface KnownFailureInfo {
  readonly reason: string;
  readonly knownThrow?: boolean;
}

const KNOWN_FAILURES: Readonly<Record<string, KnownFailureInfo>> = {
  comment_double_colon_literal: { reason: 'comment handler currently strips double-colon comment macro' },
  comment_single_colon_literal: { reason: 'comment handler currently strips single-colon comment macro' },
  frame_greeting_only_chat: { reason: 'lastmessage returns empty string instead of literal on empty chat' },
  position_literal_in_pure_cbs: { reason: 'position handler currently strips placeholder in pure CBS pass' },
};

function evaluateTier1Case(c: Tier1ParityInput): string {
  const messages = (c.messages ?? []).map((m) => ({
    role: m.role,
    content: m.content,
    createdAt: m.createdAt ?? FIXED_CLOCK_MS,
  }));
  const mode = c.mode ?? 'prompt';
  const phase = mode === 'runVar' ? 'commit' : 'display';
  const charDefaults = parseRisuDefaultVariables(c.vars?.charDefaults);
  const presetDefaults = parseRisuDefaultVariables(c.vars?.presetDefaults);

  return runPipeline({
    template: c.template,
    phase,
    chatId: DEFAULT_CHAT_ID,
    characterId: DEFAULT_CHAR_ID,
    userName: c.userName ?? 'User',
    charName: c.character?.name ?? 'Character',
    ...(c.personaText !== undefined ? { personaText: c.personaText } : {}),
    character: {
      ...(c.character?.description !== undefined ? { description: c.character.description } : {}),
      ...(c.character?.personality !== undefined ? { personality: c.character.personality } : {}),
      ...(c.character?.scenario !== undefined ? { scenario: c.character.scenario } : {}),
      ...(c.character?.firstMessage !== undefined ? { firstMessage: c.character.firstMessage } : {}),
      ...(c.character?.authorsNote !== undefined ? { authorsNote: c.character.authorsNote } : {}),
    },
    chat: {
      messageCount: messages.length + 1,
      messages,
    },
    variables: {
      ...(c.vars?.local ? { local: c.vars.local } : {}),
      ...(c.vars?.global ? { global: c.vars.global } : {}),
    },
    ...(Object.keys(charDefaults).length > 0 ? { scriptstateDefaults: charDefaults } : {}),
    ...(Object.keys(presetDefaults).length > 0 ? { presetDefaultVariables: presetDefaults } : {}),
    ...(c.positionPt ? { positionPt: c.positionPt } : {}),
    ...(c.role ? { currentMessageRoleOverride: c.role } : {}),
    currentMessageIndexOverride: -1,
    ...(mode === 'prompt' ? { suppressVarPersist: true } : {}),
    ...(mode === 'rmVar' ? { rmVar: true } : {}),
    ...(mode === 'runVar' ? { runVar: true } : {}),
  });
}

describe('Preset parity corpus (RisuAI oracle)', () => {
  const outcomes = new Map<string, { value?: string; threw?: TypeError }>();
  const divergence = process.env.RISU_PARITY_STRICT === '1' ? test : test.failing;
  let randomSpy: ReturnType<typeof spyOn> | null = null;

  // Execute outside test.failing so unexpected runtime exceptions cannot satisfy parity assertions.
  beforeAll(() => {
    setSystemTime(new Date(FIXED_CLOCK_MS));
    randomSpy = spyOn(Math, 'random').mockReturnValue(FIXED_RANDOM);
    for (const c of tier1Cases) {
      const known = KNOWN_FAILURES[c.id];
      if (known?.knownThrow) {
        try {
          outcomes.set(c.id, { value: evaluateTier1Case(c) });
        } catch (err) {
          if (err instanceof TypeError) {
            outcomes.set(c.id, { threw: err });
          } else {
            throw err;
          }
        }
      } else {
        outcomes.set(c.id, { value: evaluateTier1Case(c) });
      }
    }
  });

  afterAll(() => {
    setSystemTime();
    randomSpy?.mockRestore();
  });

  for (const c of tier1Cases) {
    const known = KNOWN_FAILURES[c.id];
    const check = known ? divergence : test;
    check(`[${c.category}] ${c.id} (${c.risuRef})`, () => {
      const expected = golden.tier1[c.id];
      expect(expected).toBeDefined();
      const outcome = outcomes.get(c.id);
      expect(outcome).toBeDefined();
      expect(outcome?.threw).toBeUndefined();
      expect(outcome?.value).toBe(expected);
    });
  }
});

describe('Preset parity corpus Tier 2 (sendChat multi-block runtime evaluator)', () => {
  let randomSpy: ReturnType<typeof spyOn> | null = null;

  beforeAll(() => {
    setSystemTime(new Date(FIXED_CLOCK_MS));
    randomSpy = spyOn(Math, 'random').mockReturnValue(FIXED_RANDOM);
  });

  afterAll(() => {
    setSystemTime();
    randomSpy?.mockRestore();
  });

  for (const c of tier2Cases) {
    test(`[${c.category}] ${c.id} (${c.risuRef})`, () => {
      const expected = golden.tier2[c.id];
      expect(expected).toBeDefined();
      const actual = assembleRisuPromptTemplate({
        chatId: DEFAULT_CHAT_ID,
        characterId: DEFAULT_CHAR_ID,
        character: c.character,
        ...(c.userName !== undefined ? { userName: c.userName } : {}),
        ...(c.personaPrompt !== undefined ? { personaPrompt: c.personaPrompt } : {}),
        ...(c.chatNote !== undefined ? { chatNote: c.chatNote } : {}),
        ...(c.globalVars !== undefined ? { globalVars: c.globalVars } : {}),
        ...(c.scriptstate !== undefined ? { scriptstate: c.scriptstate } : {}),
        ...(c.templateDefaultVariables !== undefined ? { templateDefaultVariables: c.templateDefaultVariables } : {}),
        ...(c.postEndInnerFormat !== undefined ? { postEndInnerFormat: c.postEndInnerFormat } : {}),
        ...(c.lorebook !== undefined ? { lorebook: c.lorebook } : {}),
        promptTemplate: c.promptTemplate,
        ...(c.messages !== undefined ? { messages: c.messages } : {}),
      });
      expect(actual).toEqual(expected!.map(({ role, content }) => ({ role: role as 'system' | 'user' | 'assistant', content })));
    });
  }
});

describe('Preset parity golden integrity (Tier 1 & Tier 2)', () => {
  test('golden file is stamped with an upstream RisuAI commit SHA', () => {
    expect(golden.risuCommit).toMatch(/^[0-9a-f]{40}$/);
  });

  test('every tier1 input has a matching golden entry with no orphan keys', () => {
    const inputIds = tier1Cases.map((c) => c.id);
    const idSet = new Set(inputIds);
    expect(idSet.size).toBe(inputIds.length);
    expect(Object.keys(golden.tier1).sort()).toEqual([...inputIds].sort());
    for (const key of Object.keys(KNOWN_FAILURES)) {
      expect(idSet.has(key)).toBe(true);
    }
  });

  test('every tier2 scenario has a valid non-empty golden prompt sequence with no orphan keys', () => {
    const inputIds = tier2Cases.map((c) => c.id);
    expect(new Set(inputIds).size).toBe(inputIds.length);
    expect(Object.keys(golden.tier2).sort()).toEqual([...inputIds].sort());
    const validRoles = new Set(['system', 'user', 'assistant', 'function']);
    for (const c of tier2Cases) {
      const messages = golden.tier2[c.id];
      expect(messages).toBeDefined();
      expect(messages!.length).toBeGreaterThan(0);
      for (const msg of messages!) {
        expect(validRoles.has(msg.role)).toBe(true);
        expect(typeof msg.content).toBe('string');
      }
    }
  });
});
