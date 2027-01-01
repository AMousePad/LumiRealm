
export type BlockKind =
  | "if"
  | "when"
  | "each"
  | "func"
  | "pure"
  | "pure_display"
  | "ignore"
  | "escape"
  | "code"
  | "unknown";

export interface TextNode {
  readonly type: "text";
  readonly value: string;
}

export interface MacroNode {
  readonly type: "macro";
  readonly name: string;
  readonly args: readonly string[];
  readonly raw: string;
}

export interface BlockNode {
  readonly type: "block";
  readonly kind: BlockKind;
  readonly headerRaw: string;
  readonly closeRaw: string;
  readonly children?: readonly CbsNode[];
  readonly elseChildren?: readonly CbsNode[];
  readonly bodyRaw?: string;
}

export interface LegacyNode {
  readonly type: "legacy";
  readonly raw: string;
}

export type CbsNode = TextNode | MacroNode | BlockNode | LegacyNode;

export interface CbsTemplate {
  readonly nodes: readonly CbsNode[];
}
