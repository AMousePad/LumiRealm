import { sha256Hex } from '../../util/sha256.js';
import type { RisuPresetRaw } from './risup-decoder.js';

export const OWNED_PRESET_CAPABILITY = 'owned-preset-evaluation-v1' as const;
export const PRESET_METADATA_SCHEMA_VERSION = 1 as const;

export const DEFAULT_COT_INSTRUCTION =
  '<instruction> - before respond everything, Think step by step as a ai assistant how would you respond inside <Thoughts> xml tag. this must be less than 5 paragraphs.</instruction>';

export type PresetEvaluationMode = 'owned-verbatim' | 'legacy-translated';

export interface OwnedPresetBlockMeta {
  readonly itemIndex: number;
  readonly partIndex?: number;
  /** The chat range that a later chat item repeats or moves. */
  readonly rangeIndex?: number;
  readonly type: string;
  readonly type2?: string;
  readonly role2?: string;
  readonly defaultText?: string;
  readonly baselineSha256: string;
}

export interface OwnedPresetSettingsMeta {
  readonly sendChatAsSystem?: boolean;
  readonly squashSystemMessages?: boolean;
  readonly sendName?: boolean;
  readonly utilOverride?: boolean;
  readonly customChainOfThought?: boolean;
  readonly maxThoughtTagDepth?: number;
  readonly trimStartNewChat?: boolean;
  readonly assistantPrefill?: string;
  readonly groupTemplate?: string;
  readonly groupOtherBotRole?: 'assistant' | 'user' | 'system';
  readonly descriptionPrefix?: string;
  readonly promptPreprocess?: boolean;
  readonly additionalPrompt?: string;
  readonly jailbreakToggle?: boolean;
  readonly chainOfThought?: boolean;
}

export interface OwnedLegacyPromptsMeta {
  readonly mainPrompt?: string;
  readonly jailbreak?: string;
  readonly globalNote?: string;
  readonly formatingOrder?: readonly string[];
}

export interface RisuChatRangeMeta {
  readonly start: number | null;
  readonly end: number;
  readonly chatAsOriginalOnSystem?: boolean;
}

export interface LumirealmPresetMetadata {
  readonly schemaVersion?: number;
  readonly prompt_owner?: true;
  readonly mode?: PresetEvaluationMode;
  readonly sourceCaptured?: true;
  readonly upgradeBackup?: true;
  readonly sourceSha256?: string;
  readonly blockMeta?: Readonly<Record<string, OwnedPresetBlockMeta>>;
  readonly chatRanges?: readonly RisuChatRangeMeta[];
  readonly defaultVariables?: string;
  readonly postEndInnerFormat?: string;
  readonly promptSettings?: OwnedPresetSettingsMeta;
  readonly legacyPrompts?: OwnedLegacyPromptsMeta;
}

/** RisuAI keeps these two outside the preset, so here they are preset variables with the labels RisuAI uses. */
export const PROMPT_SWITCHES = { jailbreakToggle: 'Toggle Jailbreak', chainOfThought: 'Chain of Thoughts' } as const;

export function withPromptSwitches<T extends LumirealmPresetMetadata | null | undefined>(meta: T, variables: unknown): T {
  if (!meta || !variables || typeof variables !== 'object') return meta;
  const values = variables as Record<string, unknown>;
  const set = Object.keys(PROMPT_SWITCHES).filter(name => values[name] !== undefined);
  return set.length === 0 ? meta
    : { ...meta, promptSettings: { ...meta.promptSettings, ...Object.fromEntries(set.map(name => [name, Number(values[name]) === 1])) } };
}

const textEncoder = new TextEncoder();

export function hasOwnedPresetCapability(
  host: { readonly capabilities?: Readonly<Record<string, unknown>> } | null | undefined,
): boolean {
  const cap = host?.capabilities?.[OWNED_PRESET_CAPABILITY];
  // Level 1 lacks history rendering, preset-local lore and read-only selection.
  return typeof cap === 'number' && cap >= 2;
}

export function hashBlockContent(content: string): string {
  return sha256Hex(textEncoder.encode(content));
}

export function hashRawPreset(raw: RisuPresetRaw): string {
  return sha256Hex(textEncoder.encode(JSON.stringify(raw)));
}

export function readLumirealmPresetMeta(metadata: unknown): LumirealmPresetMetadata | null {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  const root = metadata as Record<string, unknown>;
  const ns = root['lumirealm'];
  if (!ns || typeof ns !== 'object' || Array.isArray(ns)) return null;
  return ns as LumirealmPresetMetadata;
}

export function isOwnedVerbatimPreset(metadata: unknown): boolean {
  const ns = readLumirealmPresetMeta(metadata);
  return ns?.prompt_owner === true && ns?.mode === 'owned-verbatim';
}

export function isLegacyRisuPreset(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  if (isOwnedVerbatimPreset(metadata)) return false;
  const ns = readLumirealmPresetMeta(metadata);
  // The copy that an upgrade keeps must not offer another upgrade.
  if (ns?.upgradeBackup) return false;
  if (ns?.mode === 'legacy-translated') return true;
  const root = metadata as Record<string, unknown>;
  return root['source'] === 'risupreset' || typeof root['risuPresetName'] === 'string';
}

// Mirrors Risu's parseKeyValue where first entry wins and empty keys or values are skipped.
export function parseRisuDefaultVariables(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (typeof raw !== 'string' || raw.length === 0) return out;
  for (const line of raw.split('\n')) {
    const parts = line.split('=');
    const key = parts[0];
    const value = parts[1];
    if (key && value && !Object.prototype.hasOwnProperty.call(out, key)) {
      out[key] = value;
    }
  }
  return out;
}
