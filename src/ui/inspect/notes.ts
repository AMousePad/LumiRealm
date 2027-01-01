import { renderDescription } from '../../realm/markdown.js';
import { el } from '../kit/elements.js';
import type { Section } from './source.js';

export function createNotesSection(): Section {
  const root = el('div', 'lr-inspect-notes');
  let shown: string | null = null;
  return {
    root,
    update({ creatorNotes = '' }) {
      if (creatorNotes === shown) return;
      shown = creatorNotes;
      root.replaceChildren(renderDescription(creatorNotes));
    },
    reset() {},
    destroy() {},
  };
}
