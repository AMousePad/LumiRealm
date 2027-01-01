import type {
  MacroHandler,
  RisuRuntimeContext,
} from "../../core/cbs/index.js";

export type { MacroHandler };

export interface EvaluatorCtx extends RisuRuntimeContext {
  readonly resolveLeaf?: (name: string, args: readonly string[], raw?: string) => { text: string; terminal: boolean } | undefined;
  readonly reparseMacroResults?: boolean;
  readonly callStack?: number;
}

export interface EvaluatorOptions {
  readonly callStack?: number;
  readonly calls?: { count: number };
}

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
