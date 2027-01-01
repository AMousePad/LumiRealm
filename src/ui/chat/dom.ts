type TextControl = HTMLInputElement | HTMLTextAreaElement;

let nextId = 0;
export function uniqueId(prefix: string): string {
  return `${prefix}-${++nextId}`;
}

/** Makes `nodes` the children of `parent` without moving the ones already in order, so focus stays put. */
export function place(parent: Element, nodes: readonly Element[]): void {
  const keep = new Set(nodes);
  for (const child of [...parent.children]) if (!keep.has(child)) child.remove();
  let cursor = parent.firstElementChild;
  for (const node of nodes) {
    if (node === cursor) cursor = cursor.nextElementSibling;
    else parent.insertBefore(node, cursor);
  }
}

export function keepFocus(root: Element, update: () => void): void {
  const active = document.activeElement as HTMLElement | null;
  const focused = active && root.contains(active) ? active : null;
  const text = focused?.matches('textarea, input:not([type=checkbox])') ? focused as TextControl : null;
  const selection = text ? [text.selectionStart, text.selectionEnd] as const : null;
  update();
  if (!focused || document.activeElement === focused || !root.contains(focused)) return;
  focused.focus({ preventScroll: true });
  if (text && selection) text.setSelectionRange(selection[0], selection[1]);
}

export interface TextActions {
  /** Plain Enter adds a line, and Ctrl+Enter or Cmd+Enter commits. */
  readonly entersNewline: () => boolean;
  readonly input: (text: string) => void;
  readonly commit: () => void;
  readonly revert: () => void;
}

export function isComposing(event: KeyboardEvent): boolean {
  // Safari reports the Enter that ends a composition with isComposing already false.
  return event.isComposing || event.keyCode === 229;
}

export function bindText(node: TextControl, actions: TextActions): void {
  node.spellcheck = false;
  node.addEventListener('input', () => actions.input(node.value));
  node.addEventListener('change', actions.commit);
  node.addEventListener('blur', actions.commit);
  node.addEventListener('keydown', raw => {
    const event = raw as KeyboardEvent;
    if (isComposing(event)) return;
    if (event.key === 'Enter' && !event.shiftKey && (event.ctrlKey || event.metaKey || !actions.entersNewline())) {
      event.preventDefault();
      node.blur();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      actions.revert();
      node.blur();
    }
  });
}

const COLUMNS = 46;
const MAX_ROWS = 10;

/** Sizes a textarea to its text. */
export function fitRows(node: HTMLTextAreaElement): void {
  let rows = 0;
  for (const line of node.value.split('\n')) {
    rows += Math.max(1, Math.ceil(line.length / COLUMNS));
    if (rows >= MAX_ROWS) break;
  }
  node.rows = Math.min(rows, MAX_ROWS);
}
