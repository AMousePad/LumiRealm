import type {
  MacroHandler,
  RisuRuntimeContext,
} from "../../core/cbs/index.js";

export type { MacroHandler };

// Shared by every nested evaluation of one template.
export interface EvaluatorBudget {
  depth: number;
  alloc: number;
}

export interface EvaluatorCtx extends RisuRuntimeContext {
  readonly resolveLeaf?: (name: string, args: readonly string[], raw?: string) => { text: string; terminal: boolean } | undefined;
  readonly reparseMacroResults?: boolean;
  readonly budget?: EvaluatorBudget;
}

export type Block =
  | { readonly type: "parse" | "ifpure" | "ignore" | "pure" | "pure-display" | "normalize" | "marker" }
  | { readonly type: "when"; readonly truthy: boolean; readonly keep: boolean; readonly evaluated: boolean }
  | { readonly type: "escape"; readonly keep: boolean }
  | { readonly type: "each"; readonly spec: string; readonly keep: boolean }
  | { readonly type: "function"; readonly name: string };
