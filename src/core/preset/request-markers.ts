// A preset block can only return text, so tags carry structure to the request interceptor. They use Unicode tag
// characters, which stay invisible where the host shows a prompt before the interceptor ran.
const OPEN = '\u{E0001}';
const CLOSE = '\u{E007F}';
const TAG = /\u{E0001}([\u{E0020}-\u{E007E}]+)\u{E007F}/gu;
const shift = (text: string, by: number): string => Array.from(text, c => String.fromCodePoint(c.codePointAt(0)! + by)).join('');
const tag = (name: string): string => OPEN + shift(name, 0xE0000) + CLOSE;

export type PromptRole = 'system' | 'user' | 'assistant';

export interface RolePart {
  readonly role: PromptRole;
  readonly content: string;
}

export type RequestPart =
  | (RolePart & { readonly kind: 'text' })
  | (RolePart & { readonly kind: 'depth'; readonly depth: number })
  | { readonly kind: 'slice'; readonly index: number }
  | { readonly kind: 'whole' };

export const WHOLE_HISTORY = tag('whole');
export const chatSlice = (index: number): string => tag(`chat:${index}`);
export const depthPart = (depth: number, content: string): string => tag(`depth:${depth}`) + content + tag('end');
export const roleParts = (parts: readonly RolePart[]): string =>
  parts.map(({ role, content }) => tag(role) + content).join('') + tag('end');

export interface LorePlace {
  readonly order: number;
  readonly fromEnd: boolean;
  readonly depth: number;
}

export const loreAt = ({ order, fromEnd, depth }: LorePlace): string => tag(`lore:${order}:${fromEnd ? 'end' : 'start'}:${depth}`);

export function readLorePlace(text: string): { readonly place: LorePlace; readonly content: string } | undefined {
  const match = text.includes(OPEN) ? [...text.matchAll(TAG)][0] : undefined;
  const [name, order, side, depth] = match ? shift(match[1]!, -0xE0000).split(':') : [];
  if (name !== 'lore') return undefined;
  return {
    place: { order: Number(order), fromEnd: side === 'end', depth: Number(depth) },
    content: text.slice(0, match!.index) + text.slice(match!.index + match![0].length),
  };
}

/** Undefined when the text carries no tags. */
export function readRequestParts(text: string, role: PromptRole): RequestPart[] | undefined {
  if (!text.includes(OPEN)) return undefined;
  const out: RequestPart[] = [];
  let open: { role: PromptRole; depth?: number } | undefined;
  let last = 0;
  const push = (end: number): void => {
    let content = text.slice(last, end);
    // The host joins adjacent system blocks with a blank line before this text is split.
    if (!open) content = content.replace(/^\n\n/, '').replace(/\n\n$/, '');
    if (!content.trim()) return;
    if (open?.depth !== undefined) out.push({ kind: 'depth', role: 'system', depth: open.depth, content });
    else out.push({ kind: 'text', role: open?.role ?? role, content });
  };
  for (const match of text.matchAll(TAG)) {
    push(match.index);
    last = match.index + match[0].length;
    const [name, value] = shift(match[1]!, -0xE0000).split(':');
    open = undefined;
    if (name === 'chat') out.push({ kind: 'slice', index: Number(value) });
    else if (name === 'whole') out.push({ kind: 'whole' });
    else if (name === 'depth') open = { role: 'system', depth: Number(value) };
    else if (name === 'system' || name === 'user' || name === 'assistant') open = { role: name };
  }
  push(text.length);
  return out;
}
