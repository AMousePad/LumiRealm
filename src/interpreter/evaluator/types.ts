// Types for the in-worker CBS evaluator.

import type {
  MacroHandler,
  RisuRuntimeContext,
} from "../../core/cbs/index.js";

export type { MacroHandler };

export interface EvaluatorCtx extends RisuRuntimeContext {
  readonly resolveLeaf?: (name: string, args: readonly string[], raw?: string) => { text: string; terminal: boolean } | undefined;
  readonly reparseMacroResults?: boolean;
  // For {{call::name::...}} recursive re-entry; cap matches Risu's 20.
  readonly callStack?: number;
}

export interface EvaluatorOptions {
  // Starting callStack depth for recursive {{call::...}}. Default 0.
  readonly callStack?: number;
  /** Risu shares one counter across every {{call::...}} in a parse. */
  readonly calls?: { count: number };
}

// Risu's blockStartMatcher return kinds  - parser.svelte.ts.
export type BlockKind =
  | "ignore"
  | "parse"
  | "nothing"
  | "ifpure"
  | "pure"
  | "each"
  | "function"
  | "pure-display"
  | "normalize"
  | "escape"
  | "newif"
  | "newif-falsy";

export interface BlockMatch {
  readonly type: BlockKind;
  readonly type2?: string;
  readonly funcArg?: readonly string[];
  readonly mode?: string;
}
