import { el } from '../kit/elements.js';

/** Makes `nodes` the children of `parent` without moving nodes that are already in order, so focus survives. */
export function syncChildren(parent: HTMLElement, nodes: readonly Node[]): void {
  const wanted = new Set(nodes);
  for (const child of [...parent.childNodes]) if (!wanted.has(child)) child.remove();
  nodes.forEach((node, i) => {
    const at = parent.childNodes[i] ?? null;
    if (at !== node) parent.insertBefore(node, at);
  });
}

export function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

export function codeBlock(label: string, text: string): HTMLDivElement {
  const code = el('pre', 'lr-code', text);
  // Long blocks scroll on their own, so the keyboard has to be able to reach them.
  code.tabIndex = 0;
  code.setAttribute('role', 'region');
  code.setAttribute('aria-label', label);
  return el('div', 'lr-inspect-block', el('span', 'lr-muted', label), code);
}
