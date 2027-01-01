

export type VarScope = "local" | "global" | "temp";

export interface VariableStore {
  get(scope: VarScope, name: string): string;
  set(scope: VarScope, name: string, value: string): void;
  add(scope: VarScope, name: string, delta: number): void;
  has(scope: VarScope, name: string): boolean;
  delete(scope: VarScope, name: string): void;
}


export interface IdentityFields {
  readonly charName: string;
  readonly userName: string;
  readonly personaText: string;
  readonly personaName: string;
  readonly personaImage: string;
}


export interface CharacterFields {
  readonly description: string;
  readonly personality: string;
  readonly scenario: string;
  readonly exampleDialogue: string;
  readonly mainPrompt: string;
  readonly postHistoryInstructions: string;
  readonly creatorNotes: string;
  readonly jailbreakPrompt: string;
  readonly globalNote: string;
  readonly authorsNote: string;
  readonly firstMessage: string;
  readonly alternateGreetings: readonly string[];
  readonly selectedAlternateGreetingIndex: number;
  readonly selectedGreeting?: string;
  readonly type: "character" | "group";
  readonly additionalAssets: readonly CharacterAsset[];
  readonly emotionImages: readonly CharacterAsset[];
  readonly prebuiltAssetCommand: boolean;
  readonly prebuiltAssetExclude: readonly string[];
  readonly chaId: string;
  readonly image: string;
}

export interface CharacterAsset {
  readonly name: string;
  readonly src: string;
  readonly ext?: string;
}

export interface LorebookEntry {
  readonly key: string;
  readonly secondKey?: string;
  readonly content: string;
  readonly alwaysActive?: boolean;
  readonly [k: string]: unknown;
}


export interface Message {
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
  readonly createdAt: number;
  readonly speaker?: string;
}

export interface MessageHistory {
  all(): readonly Message[];
  last(): Message | null;
  lastOf(role: Message["role"]): Message | null;
  count(role?: Message["role"]): number;
}


export interface RandomSource {
  random(): number;
}

export interface Clock {
  now(): number;
}


export interface RisuRuntimeContext {
  readonly chatId: string;
  readonly vars: VariableStore;
  readonly tempVars: Record<string, string | undefined>;
  readonly identity: IdentityFields;
  readonly character: CharacterFields;
  readonly messages: MessageHistory;
  readonly rng: RandomSource;
  readonly clock: Clock;
  readonly triggerId: string | null;
  readonly role: Message["role"] | null;
  readonly promptBlockRole?: "system" | "user" | "bot";
  readonly functions: FunctionRegistry;
  readonly aiModel: string;
  readonly axModel: string;
  readonly isFirstMessage: boolean;
  readonly currentMessageIndex: number | null;
  readonly lorebook: readonly LorebookEntry[];
  readonly jailbreakToggle: boolean;
  readonly maxContext: number;
  readonly language: string;
  readonly appVersion: string;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly commit: boolean;
  readonly legacyMediaFindings: boolean;
  readonly modulesByNamespace?: Readonly<Record<string, readonly string[]>>;
  readonly positionPt?: Readonly<Record<string, string>>;
  readonly cbsContext?: boolean;
  readonly visualize?: boolean;
  // Risu's editprocess runs without runVar, so the setvar family is re-emitted literally and never executes.
  readonly promptRegexLiteralVars?: boolean;
  readonly rmVar?: boolean;
  readonly runVar?: boolean;
  readonly evaluate?: (text: string) => string;
}

export interface FunctionRegistry {
  define(name: string, body: string, argNames: readonly string[]): void;
  get(name: string): { body: string; argNames: readonly string[] } | null;
  delete(name: string): void;
  has(name: string): boolean;
}

export type MacroHandler = (
  ctx: RisuRuntimeContext,
  args: readonly string[],
  raw: string,
) => string;
