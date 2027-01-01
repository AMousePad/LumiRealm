#!/usr/bin/env bun
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DEFAULT_CHAR_ID,
  DEFAULT_CHAT_ID,
  FIXED_CLOCK_MS,
  FIXED_RANDOM,
  tier1Cases,
  tier2Cases,
  type GoldenPromptMessage,
  type PresetParityGoldenFile,
} from '../tests/interpreter/preset-parity-inputs.js';

const REPO_ROOT = resolve(import.meta.dir, '..');
const GOLDEN_PATH = join(REPO_ROOT, 'tests', 'interpreter', 'preset-parity-golden.json');

function toPosix(p: string): string {
  return p.replaceAll('\\', '/');
}

function readRisuCommit(risuDir: string): string {
  return execFileSync('git', ['-C', risuDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

function buildVitestConfigSource(risuDir: string, tmpDir: string): string {
  const setupFile = toPosix(join(risuDir, 'vitest.setup.ts'));
  const srcAlias = toPosix(join(risuDir, 'src'));
  const rootPosix = toPosix(risuDir);
  const tmpPosix = toPosix(tmpDir);

  return [
    `import { createRequire } from 'node:module';`,
    `import { pathToFileURL } from 'node:url';`,
    `const req = createRequire(${JSON.stringify(join(risuDir, 'package.json'))});`,
    `const pluginPath = req.resolve('@sveltejs/vite-plugin-svelte');`,
    `const { svelte } = await import(pathToFileURL(pluginPath).href);`,
    `export default {`,
    `  root: ${JSON.stringify(rootPosix)},`,
    `  plugins: [svelte({ compilerOptions: { experimental: { async: true } } })],`,
    `  resolve: {`,
    `    alias: { src: ${JSON.stringify(srcAlias)} },`,
    `    conditions: ['browser'],`,
    `  },`,
    `  server: { fs: { allow: [${JSON.stringify(rootPosix)}, ${JSON.stringify(tmpPosix)}] } },`,
    `  test: {`,
    `    environment: 'happy-dom',`,
    `    setupFiles: [${JSON.stringify(setupFile)}],`,
    `    include: [${JSON.stringify(`${tmpPosix}/*.oracle.test.ts`)}],`,
    `    testTimeout: 30000,`,
    `  },`,
    `};`,
    '',
  ].join('\n');
}

function buildTier1SpecSource(risuDir: string, inputsPath: string, outPath: string): string {
  const dbMod = toPosix(join(risuDir, 'src/ts/storage/database.svelte.ts'));
  const globalApiMod = toPosix(join(risuDir, 'src/ts/globalApi.svelte.ts'));
  const storesMod = toPosix(join(risuDir, 'src/ts/stores.svelte.ts'));
  const parserMod = toPosix(join(risuDir, 'src/ts/parser/parser.svelte.ts'));

  return `
import { readFileSync, writeFileSync } from 'node:fs';
import { writable } from 'svelte/store';
import { afterAll, beforeAll, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ db: {} as any }));

vi.mock(${JSON.stringify(dbMod)}, () => ({
  appVer: '2026.6.215',
  getCurrentCharacter: () => state.db.characters?.[0] ?? {},
  getCurrentChat: () => state.db.characters?.[0]?.chats?.[0] ?? null,
  getDatabase: () => state.db,
}));

vi.mock(${JSON.stringify(globalApiMod)}, () => ({
  aiWatermarkingLawApplies: () => false,
  getFileSrc: () => Promise.resolve(''),
}));

vi.mock(${JSON.stringify(storesMod)}, () => ({
  DBState: state,
  selIdState: { selId: 0 },
  selectedCharID: writable(0),
  CurrentTriggerIdStore: writable(''),
}));

import { risuChatParser } from ${JSON.stringify(parserMod)};

const payload = JSON.parse(readFileSync(${JSON.stringify(toPosix(inputsPath))}, 'utf8'));

function resolvePosition(text: string, positions: Record<string, string>, maxDepth = 5): string {
  const re = /{{position::(.+?)}}/g;
  let result = text;
  for (let i = 0; i < maxDepth; i++) {
    let replaced = false;
    result = result.replace(re, (_m: string, name: string) => {
      replaced = true;
      return positions[name] ?? '';
    });
    if (!replaced) break;
  }
  return result.replace(re, '');
}

beforeAll(async () => {
  const rapidcbs = await import(${JSON.stringify(toPosix(join(risuDir, 'src/ts/parser/rapidcbs.ts')))});
  const wasm = readFileSync(${JSON.stringify(toPosix(join(risuDir, 'node_modules/@panpka/rapidcbs/dist/rcbs.wasm')))});
  if (!(await rapidcbs.initRapidCBS(wasm)) || !rapidcbs.isRapidCBSReady()) {
    throw new Error('RapidCBS did not start, so RisuAI would fall back to its legacy parser');
  }
  vi.useFakeTimers();
  vi.setSystemTime(new Date(payload.fixedClockMs));
  vi.spyOn(Math, 'random').mockReturnValue(payload.fixedRandom);
});

afterAll(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('generate tier1 goldens', () => {
  const out: Record<string, string> = {};
  for (const c of payload.tier1Cases) {
    const scriptstate: Record<string, string> = {};
    for (const [k, v] of Object.entries(c.vars?.local ?? {})) {
      scriptstate['$' + k] = String(v);
    }
    const charObj: any = {
      type: 'character',
      chaId: payload.defaultCharId,
      name: c.character?.name ?? 'Character',
      desc: c.character?.description ?? '',
      personality: c.character?.personality ?? '',
      scenario: c.character?.scenario ?? '',
      firstMessage: c.character?.firstMessage ?? '',
      alternateGreetings: [],
      defaultVariables: c.vars?.charDefaults ?? '',
      globalLore: [],
      additionalAssets: [],
      emotionImages: [],
      chatPage: 0,
      chats: [{
        id: payload.defaultChatId,
        note: c.character?.authorsNote ?? '',
        fmIndex: -1,
        localLore: [],
        scriptstate,
        message: (c.messages ?? []).map((m: any) => ({
          role: m.role === 'assistant' ? 'char' : 'user',
          data: m.content,
          time: m.createdAt,
        })),
      }],
    };
    state.db = {
      username: c.userName ?? 'User',
      personaPrompt: c.personaText ?? '',
      characters: [charObj],
      globalChatVariables: { ...(c.vars?.global ?? {}) },
      templateDefaultVariables: c.vars?.presetDefaults ?? '',
      maxContext: 8192,
      aiModel: 'gpt4o',
      subModel: '',
      jailbreakToggle: false,
      selectedPersona: 0,
      personas: [],
      modules: [],
    };
    const template = c.positionPt ? resolvePosition(c.template, c.positionPt, 5) : c.template;
    out[c.id] = risuChatParser(template, {
      chara: charObj,
      db: state.db,
      rmVar: c.mode === 'rmVar',
      runVar: c.mode === 'runVar',
      visualize: c.mode === 'display',
      ...(c.role ? { role: c.role === 'assistant' ? 'char' : c.role } : {}),
    });
  }
  writeFileSync(${JSON.stringify(toPosix(outPath))}, JSON.stringify(out, null, 2), 'utf8');
});
`;
}

function buildTier2SpecSource(risuDir: string, inputsPath: string, outPath: string): string {
  const m = (rel: string) => JSON.stringify(toPosix(join(risuDir, 'src', rel)));

  return `
import { readFileSync, writeFileSync } from 'node:fs';
import { writable } from 'svelte/store';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ db: {} as any }));

vi.mock(${m('ts/storage/database.svelte.ts')}, () => ({
  appVer: '2026.6.215',
  getCurrentCharacter: () => state.db.characters?.[0] ?? {},
  getCurrentChat: () => state.db.characters?.[0]?.chats?.[0] ?? null,
  getDatabase: () => state.db,
  changeToPreset: () => {},
  setCurrentChat: () => {},
}));

vi.mock(${m('ts/stores.svelte.ts')}, () => ({
  DBState: state,
  selIdState: { selId: 0 },
  selectedCharID: writable(0),
  CharEmotion: writable({}),
  CurrentTriggerIdStore: writable(''),
}));

vi.mock(${m('ts/globalApi.svelte.ts')}, () => ({
  aiWatermarkingLawApplies: () => false,
  getFileSrc: () => Promise.resolve(''),
  readImage: () => Promise.resolve(new Uint8Array()),
  downloadFile: () => Promise.resolve(),
}));

vi.mock(${m('ts/tokenizer.ts')}, () => {
  const count = (text: string) => Math.max(1, Math.ceil((text ?? '').length / 4));
  class ChatTokenizer {
    async tokenizeChat(chat: { content?: string }) {
      return count(chat?.content ?? '');
    }
  }
  return {
    ChatTokenizer,
    tokenize: async (text: string) => count(text),
    tokenizeNum: async (text: string) => count(text),
  };
});

vi.mock(${m('lang/index.ts')}, () => ({
  language: {
    errors: { toomuchtoken: 'too much token' },
    otherUserRequesting: 'other user requesting',
  },
}));

vi.mock(${m('ts/alert.ts')}, () => ({
  alertError: (msg: unknown) => {
    throw new Error('Risu alertError: ' + String(msg));
  },
  alertToast: () => {},
  notifySuccess: () => {},
}));

vi.mock(${m('ts/process/request/request.ts')}, () => ({
  requestChatData: async () => {
    throw new Error('requestChatData must not run in preview mode');
  },
}));
vi.mock(${m('ts/process/stableDiff.ts')}, () => ({ stableDiff: async () => '' }));
vi.mock(${m('ts/process/tts.ts')}, () => ({ sayTTS: async () => {} }));
vi.mock(${m('ts/process/memory/supaMemory.ts')}, () => ({ supaMemory: async () => false }));
vi.mock(${m('ts/process/memory/hypamemory.ts')}, () => ({ HypaProcesser: class {} }));
vi.mock(${m('ts/process/memory/hanuraiMemory.ts')}, () => ({ hanuraiMemory: async () => false }));
vi.mock(${m('ts/process/memory/hypav2.ts')}, () => ({ hypaMemoryV2: async () => ({ error: 'disabled' }) }));
vi.mock(${m('ts/process/memory/hypav3.ts')}, () => ({ hypaMemoryV3: async () => ({ error: 'disabled' }) }));
vi.mock(${m('ts/process/group.ts')}, () => ({ groupOrder: (order: unknown) => order }));
vi.mock(${m('ts/process/triggers.ts')}, () => ({ runTrigger: async () => null }));
vi.mock(${m('ts/process/embedding/addinfo.ts')}, () => ({ additionalInformations: async () => '' }));
vi.mock(${m('ts/process/files/inlays.ts')}, () => ({ getInlayAsset: async () => null }));
vi.mock(${m('ts/process/models/modelString.ts')}, () => ({ getGenerationModelString: () => 'gpt4o' }));
vi.mock(${m('ts/sync/multiuser.ts')}, () => ({
  connectionOpen: false,
  peerRevertChat: () => {},
  peerSafeCheck: async () => true,
  peerSync: async () => {},
}));
vi.mock(${m('ts/process/inlayScreen.ts')}, () => ({ runInlayScreen: async () => '' }));
vi.mock(${m('ts/process/prereroll.ts')}, () => ({ addRerolls: () => {} }));
vi.mock(${m('ts/process/transformers.ts')}, () => ({
  runImageEmbedding: async () => [{ generated_text: '' }],
}));
vi.mock(${m('ts/process/scriptings.ts')}, () => ({
  runLuaEditTrigger: async (_char: unknown, _mode: unknown, formated: unknown) => formated,
}));
vi.mock(${m('ts/process/modules.ts')}, () => ({
  getModuleAssets: () => [],
  getModuleToggles: () => '',
  getModuleLorebooks: () => [],
  getModules: () => [],
  getModuleTriggers: () => [],
  getModuleRegexScripts: () => [],
}));
vi.mock(${m('ts/plugins/plugins.svelte.ts')}, () => ({
  pluginV2: {
    chatOutput: new Set(),
    editinput: new Set(),
    editoutput: new Set(),
    editprocess: new Set(),
    editdisplay: new Set(),
  },
}));
vi.mock(${m('ts/process/exampleMessages.ts')}, () => ({
  exampleMessage: () => [],
}));

import * as processIndex from ${m('ts/process/index.svelte.ts')};

const payload = JSON.parse(readFileSync(${JSON.stringify(toPosix(inputsPath))}, 'utf8'));

beforeAll(async () => {
  const rapidcbs = await import(${JSON.stringify(toPosix(join(risuDir, 'src/ts/parser/rapidcbs.ts')))});
  const wasm = readFileSync(${JSON.stringify(toPosix(join(risuDir, 'node_modules/@panpka/rapidcbs/dist/rcbs.wasm')))});
  if (!(await rapidcbs.initRapidCBS(wasm)) || !rapidcbs.isRapidCBSReady()) {
    throw new Error('RapidCBS did not start, so RisuAI would fall back to its legacy parser');
  }
  vi.useFakeTimers();
  vi.setSystemTime(new Date(payload.fixedClockMs));
  vi.spyOn(Math, 'random').mockReturnValue(payload.fixedRandom);
});

afterAll(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('generate tier2 goldens', async () => {
  const out: Record<string, Array<{ role: string; content: string; cachePoint?: boolean }>> = {};
  for (const c of payload.tier2Cases) {
    processIndex.doingChat.set(false);
    const scriptstate: Record<string, string> = {};
    for (const [k, v] of Object.entries(c.scriptstate ?? {})) {
      scriptstate['$' + k] = String(v);
    }
    const charObj: any = {
      type: 'character',
      chaId: payload.defaultCharId,
      name: c.character.name,
      desc: c.character.desc,
      personality: c.character.personality ?? '',
      scenario: c.character.scenario ?? '',
      firstMessage: c.character.firstMessage ?? '',
      alternateGreetings: [],
      replaceGlobalNote: c.character.replaceGlobalNote ?? '',
      defaultVariables: c.character.defaultVariables ?? '',
      systemPrompt: '',
      exampleMessage: '',
      customscript: [],
      triggerscript: [],
      globalLore: (c.lorebook ?? []).map((entry: any) => ({
        key: entry.key,
        secondkey: entry.secondkey ?? '',
        content: entry.content,
        comment: entry.comment ?? '',
        insertorder: entry.insertorder,
        alwaysActive: entry.alwaysActive === true,
        selective: entry.selective === true,
        useRegex: entry.useRegex === true,
        mode: 'normal',
      })),
      additionalAssets: [],
      emotionImages: [],
      bias: [],
      utilityBot: false,
      supaMemory: false,
      inlayViewScreen: false,
      prebuiltAssetCommand: false,
      chatPage: 0,
      chats: [{
        id: payload.defaultChatId,
        note: c.chatNote ?? '',
        fmIndex: -1,
        localLore: [],
        scriptstate,
        message: (c.messages ?? []).map((msg: any, idx: number) => ({
          role: msg.role === 'assistant' ? 'char' : 'user',
          data: msg.content,
          chatId: 'msg-' + idx,
          time: msg.createdAt ?? payload.fixedClockMs,
        })),
      }],
    };
    state.db = {
      username: c.userName ?? 'User',
      personaPrompt: c.personaPrompt ?? '',
      characters: [charObj],
      globalChatVariables: { ...(c.globalVars ?? {}) },
      templateDefaultVariables: c.templateDefaultVariables ?? '',
      customPromptTemplateToggle: '',
      promptTemplate: c.promptTemplate,
      promptSettings: {
        assistantPrefill: '',
        postEndInnerFormat: c.postEndInnerFormat ?? '',
        sendChatAsSystem: false,
        sendName: false,
        utilOverride: false,
        maxThoughtTagDepth: -1,
        customChainOfThought: false,
        trimStartNewChat: false,
        ...c.promptSettings,
      },
      promptPreprocess: false,
      descriptionPrefix: '',
      additionalPrompt: '',
      mainPrompt: '',
      jailbreak: '',
      globalNote: '',
      jailbreakToggle: c.jailbreakToggle === true,
      chainOfThought: false,
      promptInfoInsideChat: false,
      promptTextInfoInsideChat: false,
      automaticCachePoint: false,
      maxContext: 32000,
      maxResponse: 1000,
      loreBookDepth: 5,
      loreBookToken: 4000,
      aiModel: 'gpt4o',
      subModel: '',
      supaModelType: 'none',
      hanuraiEnable: false,
      hypav2: false,
      hypaV3: false,
      customscript: [],
      presetRegex: [],
      bias: [],
      formatingOrder: [
        'main',
        'description',
        'personaPrompt',
        'chats',
        'lastChat',
        'jailbreak',
        'lorebook',
        'globalNote',
        'authorNote',
      ],
      botPresets: [],
      botPresetsId: 0,
      presetChain: '',
      statics: { messages: 0, imports: 0 },
      selectedPersona: 0,
      personas: [],
      modules: [],
      inlayErrorResponse: false,
    };

    const ok = await processIndex.sendChat(-1, { preview: true });
    expect(ok).toBe(true);
    out[c.id] = processIndex.previewFormated.map((msg: any) => ({
      role: msg.role,
      content: msg.content,
      ...(msg.cachePoint ? { cachePoint: true } : {}),
    }));
  }
  writeFileSync(${JSON.stringify(toPosix(outPath))}, JSON.stringify(out, null, 2), 'utf8');
});
`;
}

function runRisuOracle(risuDir: string): PresetParityGoldenFile {
  const vitestBin = join(risuDir, 'node_modules', 'vitest', 'vitest.mjs');
  if (!existsSync(vitestBin)) {
    throw new Error(`Vitest not installed in RISUAI_DIR (${risuDir}). Run pnpm install there first.`);
  }
  const risuCommit = readRisuCommit(risuDir);
  const tmpDir = mkdtempSync(join(tmpdir(), 'lumirealm-risu-oracle-'));

  try {
    const inputsPath = join(tmpDir, 'inputs.json');
    const tier1OutPath = join(tmpDir, 'tier1-out.json');
    const tier2OutPath = join(tmpDir, 'tier2-out.json');
    const configPath = join(tmpDir, 'vitest.config.mjs');
    const tier1SpecPath = join(tmpDir, 'tier1.oracle.test.ts');
    const tier2SpecPath = join(tmpDir, 'tier2.oracle.test.ts');

    writeFileSync(
      inputsPath,
      JSON.stringify({
        fixedClockMs: FIXED_CLOCK_MS,
        fixedRandom: FIXED_RANDOM,
        defaultCharId: DEFAULT_CHAR_ID,
        defaultChatId: DEFAULT_CHAT_ID,
        tier1Cases,
        tier2Cases,
      }),
      'utf8',
    );
    writeFileSync(configPath, buildVitestConfigSource(risuDir, tmpDir), 'utf8');
    writeFileSync(tier1SpecPath, buildTier1SpecSource(risuDir, inputsPath, tier1OutPath), 'utf8');
    writeFileSync(tier2SpecPath, buildTier2SpecSource(risuDir, inputsPath, tier2OutPath), 'utf8');

    const run = spawnSync(
      'node',
      [vitestBin, 'run', '--config', configPath],
      {
        cwd: risuDir,
        encoding: 'utf8',
        stdio: 'pipe',
      },
    );
    if (run.error || run.status !== 0) {
      const detail = run.error ? run.error.message : `${run.stdout}\n${run.stderr}`;
      throw new Error(`RisuAI oracle Vitest run failed (exit ${run.status}):\n${detail}`);
    }

    const tier1 = JSON.parse(readFileSync(tier1OutPath, 'utf8')) as Record<string, string>;
    const tier2 = JSON.parse(readFileSync(tier2OutPath, 'utf8')) as Record<
      string,
      readonly GoldenPromptMessage[]
    >;
    return { risuCommit, tier1, tier2 };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function verifyGolden(generated: PresetParityGoldenFile): void {
  if (!existsSync(GOLDEN_PATH)) {
    throw new Error(`Committed golden file missing at ${GOLDEN_PATH}`);
  }
  const committed = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as PresetParityGoldenFile;
  const diffs: string[] = [];

  const tier1Ids = new Set(tier1Cases.map((c) => c.id));
  for (const key of Object.keys(committed.tier1)) {
    if (!tier1Ids.has(key)) {
      diffs.push(`tier1/${key}: orphan key in committed golden`);
    }
  }
  for (const c of tier1Cases) {
    const actual = generated.tier1[c.id];
    const expected = committed.tier1[c.id];
    if (actual !== expected) {
      diffs.push(`tier1/${c.id}: committed=${JSON.stringify(expected)} oracle=${JSON.stringify(actual)}`);
    }
  }
  const tier2Ids = new Set(tier2Cases.map((c) => c.id));
  for (const key of Object.keys(committed.tier2)) {
    if (!tier2Ids.has(key)) {
      diffs.push(`tier2/${key}: orphan key in committed golden`);
    }
  }
  for (const c of tier2Cases) {
    const actual = JSON.stringify(generated.tier2[c.id]);
    const expected = JSON.stringify(committed.tier2[c.id]);
    if (actual !== expected) {
      diffs.push(`tier2/${c.id}: committed=${expected} oracle=${actual}`);
    }
  }

  if (diffs.length > 0) {
    console.error(`Preset parity golden verification FAILED (${diffs.length} mismatch(es)):`);
    for (const d of diffs) console.error(`  - ${d}`);
    process.exit(1);
  }
  console.log(
    `Preset parity golden verification PASSED: ${tier1Cases.length} tier1 + ${tier2Cases.length} tier2 fixtures match RisuAI ${generated.risuCommit}`,
  );
}

function main(): void {
  const risuDir = process.env['RISUAI_DIR'];
  if (!risuDir || !existsSync(join(risuDir, 'src', 'ts', 'parser', 'parser.svelte.ts'))) {
    console.error('generate-preset-parity: set RISUAI_DIR to an upstream RisuAI checkout.');
    process.exit(1);
  }

  const verifyMode = process.argv.includes('--verify');
  const generated = runRisuOracle(resolve(risuDir));

  if (verifyMode) {
    verifyGolden(generated);
    return;
  }

  writeFileSync(GOLDEN_PATH, JSON.stringify(generated, null, 2) + '\n', 'utf8');
  console.log(
    `Wrote ${GOLDEN_PATH} (${Object.keys(generated.tier1).length} tier1 + ${Object.keys(generated.tier2).length} tier2 fixtures, RisuAI ${generated.risuCommit})`,
  );
}

if (import.meta.main) {
  main();
}
