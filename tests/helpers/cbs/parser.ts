import { normalizeMacroName } from "../../../src/core/cbs/normalize.js";
import type { CbsNode, CbsTemplate, BlockKind, BlockNode } from "./ast.js";
import { lex, type Token } from "./lexer.js";

export function parseCbs(src: string): CbsTemplate {
  const tokens = lex(src);
  const parser = new Parser(tokens);
  return { nodes: parser.parseTemplate() };
}


const OPAQUE_KINDS: ReadonlySet<BlockKind> = new Set<BlockKind>([
  "pure", "pure_display", "ignore", "escape", "each", "func", "code",
]);

export function identifyBlockKind(headerAfterHash: string): BlockKind {
  let end = 0;
  while (end < headerAfterHash.length) {
    const c = headerAfterHash.charCodeAt(end);
    if (c === 0x3a || c === 0x20 || c === 0x09 || c === 0x0a ) break;
    end++;
  }
  const rawName = headerAfterHash.slice(0, end);
  const norm = normalizeMacroName(rawName);
  switch (norm) {
    case "if":
    case "ifpure": return "if";
    case "when": return "when";
    case "each": return "each";
    case "func":
    case "function": return "func";
    case "pure": return "pure";
    case "puredisplay": return "pure_display";
    case "ignore": return "ignore";
    case "escape": return "escape";
    case "code": return "code";
    default: return "unknown";
  }
}

export function parseMacroInner(raw: string): { name: string; args: string[] } {
  if (raw.startsWith("? ")) {
    return { name: "calc", args: [raw.slice(2)] };
  }
  const dblIdx = raw.indexOf("::");
  if (dblIdx >= 0) {
    const parts = raw.split("::");
    return { name: normalizeMacroName(parts[0] ?? ""), args: parts.slice(1) };
  }
  const colIdx = raw.indexOf(":");
  if (colIdx >= 0) {
    return { name: normalizeMacroName(raw.slice(0, colIdx)), args: [raw.slice(colIdx + 1)] };
  }
  return { name: normalizeMacroName(raw), args: [] };
}


class Parser {
  private i = 0;
  constructor(private readonly tokens: readonly Token[]) {}

  parseTemplate(stopOnBlockClose = false): CbsNode[] {
    const out: CbsNode[] = [];
    while (this.i < this.tokens.length) {
      const tok = this.tokens[this.i]!;
      if (tok.kind === "text") {
        out.push({ type: "text", value: tok.value });
        this.i++;
        continue;
      }
      if (tok.kind === "close") {
        out.push({ type: "text", value: tok.value });
        this.i++;
        continue;
      }
      if (tok.kind === "legacy_close") {
        out.push({ type: "text", value: tok.value });
        this.i++;
        continue;
      }
      if (tok.kind === "legacy_open") {
        const node = this.tryLegacyBlock();
        out.push(node);
        continue;
      }
      const maybe = this.tryMacroOrBlock(stopOnBlockClose);
      if (maybe.kind === "nodes") {
        for (const n of maybe.nodes) out.push(n);
        continue;
      }
      if (maybe.kind === "block_close") {
        return out;
      }
    }
    return out;
  }

  private tryMacroOrBlock(stopOnBlockClose: boolean):
    | { kind: "nodes"; nodes: CbsNode[] }
    | { kind: "block_close" }
  {
    const openTok = this.tokens[this.i]!;
    const closeIdx = this.findInnerClose(this.i + 1);
    if (closeIdx < 0) {
      this.i++;
      return { kind: "nodes", nodes: [{ type: "text", value: openTok.value }] };
    }

    const inner = this.collectInner(this.i + 1, closeIdx);
    this.i = closeIdx + 1;

    if (inner.startsWith("#")) {
      return { kind: "nodes", nodes: [this.parseBlock(inner)] };
    }
    if (inner.startsWith(":")) {
      return { kind: "nodes", nodes: [{
        type: "macro",
        name: normalizeMacroName(inner.slice(1)),
        args: [],
        raw: inner,
      }] };
    }
    if (inner.startsWith("/") && !inner.startsWith("//")) {
      if (stopOnBlockClose) {
        this.i -= 0;
        return { kind: "block_close" };
      }
      return { kind: "nodes", nodes: [{ type: "text", value: `{{${inner}}}` }] };
    }
    const parsed = parseMacroInner(inner);
    return { kind: "nodes", nodes: [{
      type: "macro",
      name: parsed.name,
      args: parsed.args,
      raw: inner,
    }] };
  }

  private findInnerClose(from: number): number {
    let depth = 0;
    for (let k = from; k < this.tokens.length; k++) {
      const t = this.tokens[k]!;
      if (t.kind === "open") depth++;
      else if (t.kind === "close") {
        if (depth === 0) return k;
        depth--;
      }
    }
    return -1;
  }

  private collectInner(from: number, closeIdx: number): string {
    let s = "";
    for (let k = from; k < closeIdx; k++) s += this.tokens[k]!.value;
    return s;
  }

  private parseBlock(headerWithHash: string): BlockNode {
    const headerRaw = headerWithHash.slice(1);
    const kind = identifyBlockKind(headerRaw);

    if (OPAQUE_KINDS.has(kind)) {
      const { bodyRaw, closeRaw } = this.consumeOpaqueBody();
      return { type: "block", kind, headerRaw, bodyRaw, closeRaw };
    }
    return this.parseStructuralBlock(kind, headerRaw);
  }

  private consumeOpaqueBody(): { bodyRaw: string; closeRaw: string } {
    let body = "";
    let depth = 0;
    while (this.i < this.tokens.length) {
      const t = this.tokens[this.i]!;
      if (t.kind === "text" || t.kind === "legacy_open" || t.kind === "legacy_close") {
        body += t.value;
        this.i++;
        continue;
      }
      if (t.kind === "close") {
        body += t.value;
        this.i++;
        continue;
      }
      const closeIdx = this.findInnerClose(this.i + 1);
      if (closeIdx < 0) {
        body += t.value;
        this.i++;
        continue;
      }
      const inner = this.collectInner(this.i + 1, closeIdx);
      if (inner.startsWith("#")) {
        depth++;
        body += `{{${inner}}}`;
        this.i = closeIdx + 1;
        continue;
      }
      if (inner.startsWith("/") && !inner.startsWith("//")) {
        if (depth === 0) {
          this.i = closeIdx + 1;
          return { bodyRaw: body, closeRaw: inner };
        }
        depth--;
        body += `{{${inner}}}`;
        this.i = closeIdx + 1;
        continue;
      }
      body += `{{${inner}}}`;
      this.i = closeIdx + 1;
    }
    return { bodyRaw: body, closeRaw: "" };
  }

    private parseStructuralBlock(kind: BlockKind, headerRaw: string): BlockNode {
    const children: CbsNode[] = [];
    const elseChildren: CbsNode[] = [];
    let bucket = children;
    let seenElse = false;
    let closeRaw = "";

    while (this.i < this.tokens.length) {
      const t = this.tokens[this.i]!;
      if (t.kind === "text") {
        bucket.push({ type: "text", value: t.value });
        this.i++;
        continue;
      }
      if (t.kind === "close") {
        bucket.push({ type: "text", value: t.value });
        this.i++;
        continue;
      }
      if (t.kind === "legacy_close") {
        bucket.push({ type: "text", value: t.value });
        this.i++;
        continue;
      }
      if (t.kind === "legacy_open") {
        bucket.push(this.tryLegacyBlock());
        continue;
      }
      const closeIdx = this.findInnerClose(this.i + 1);
      if (closeIdx < 0) {
        bucket.push({ type: "text", value: t.value });
        this.i++;
        continue;
      }
      const inner = this.collectInner(this.i + 1, closeIdx);
      if (inner.startsWith("#")) {
        this.i = closeIdx + 1;
        bucket.push(this.parseBlock(inner));
        continue;
      }
      if (inner.startsWith(":")) {
        const sepName = normalizeMacroName(inner.slice(1));
        if (sepName === "else" && (kind === "if" || kind === "when")) {
          this.i = closeIdx + 1;
          bucket = elseChildren;
          seenElse = true;
          continue;
        }
        this.i = closeIdx + 1;
        bucket.push({ type: "macro", name: sepName, args: [], raw: inner });
        continue;
      }
      if (inner.startsWith("/") && !inner.startsWith("//")) {
        this.i = closeIdx + 1;
        closeRaw = inner;
        const blk: BlockNode = seenElse
          ? { type: "block", kind, headerRaw, children, elseChildren, closeRaw }
          : { type: "block", kind, headerRaw, children, closeRaw };
        return blk;
      }
      this.i = closeIdx + 1;
      const parsed = parseMacroInner(inner);
      bucket.push({ type: "macro", name: parsed.name, args: parsed.args, raw: inner });
    }
    return seenElse
      ? { type: "block", kind, headerRaw, children, elseChildren, closeRaw: "" }
      : { type: "block", kind, headerRaw, children, closeRaw: "" };
  }

  private tryLegacyBlock(): CbsNode {
    const openTok = this.tokens[this.i]!;
    let k = this.i + 1;
    while (k < this.tokens.length) {
      if (this.tokens[k]!.kind === "legacy_close") break;
      k++;
    }
    if (k >= this.tokens.length) {
      this.i++;
      return { type: "text", value: openTok.value };
    }
    let raw = "";
    for (let j = this.i + 1; j < k; j++) raw += this.tokens[j]!.value;
    this.i = k + 1;
    return { type: "legacy", raw };
  }
}
