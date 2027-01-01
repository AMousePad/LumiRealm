const OPEN = '<Thoughts>';
const CLOSE = '</Thoughts>';

// An unbalanced block ends at the first closing tag. A block with no closing tag stays as text.
function blockEnd(text: string, from: number): number {
  let depth = 1;
  let at = from;
  for (;;) {
    const close = text.indexOf(CLOSE, at);
    if (close === -1) break;
    const open = text.indexOf(OPEN, at);
    if (open !== -1 && open < close) {
      depth++;
      at = open + OPEN.length;
      continue;
    }
    at = close + CLOSE.length;
    if (--depth === 0) return at;
  }
  const first = text.indexOf(CLOSE, from);
  return first === -1 ? -1 : first + CLOSE.length;
}

export function removeThoughts(text: string, stripTrailingNewlines = false): string {
  let out = '';
  let cursor = 0;
  for (;;) {
    const open = text.indexOf(OPEN, cursor);
    let end = open === -1 ? -1 : blockEnd(text, open + OPEN.length);
    if (end === -1) return out + text.slice(cursor);
    while (stripTrailingNewlines && text[end] === '\n') end++;
    out += text.slice(cursor, open);
    cursor = end;
  }
}
