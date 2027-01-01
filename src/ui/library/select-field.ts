import { field } from '../kit/elements.js';
import type { SearchableSelectHandle } from '../searchable-select.js';

/** A labelled picker whose accessible name holds both the label and the current choice. */
export function selectField(label: string, hint: string | null, select: SearchableSelectHandle, className = ''): HTMLDivElement {
  const node = field(label, hint, select.root, className);
  const title = node.querySelector('.lr-field-label')!;
  const base = select.root.getAttribute('aria-controls')!;
  title.id = `${base}-label`;
  select.root.id ||= `${base}-trigger`;
  select.root.removeAttribute('aria-label');
  select.root.setAttribute('aria-labelledby', `${title.id} ${select.root.id}`);
  return node;
}
