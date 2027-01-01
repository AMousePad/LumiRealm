import type { ViewerRegexEntry } from '../../types/messages.js';
import { badge, disclosure, el, emptyState, rowCopy } from '../kit/elements.js';
import { codeBlock, syncChildren } from './dom.js';
import type { Section } from './source.js';

interface Row {
  readonly signature: string;
  readonly root: HTMLElement;
}

function createRow(entry: ViewerRegexEntry, open: boolean): HTMLElement {
  if (entry.divider) return el('div', 'lr-row lr-inspect-heading', entry.name);
  const where = [entry.target, entry.placement].filter(Boolean).join(' · ');
  const row = disclosure([rowCopy(entry.name, where), entry.disabled ? badge('Disabled') : null], { open });
  row.root.toggleAttribute('data-off', entry.disabled);
  row.body.append(codeBlock('Find', entry.find), entry.replace ? codeBlock('Replace with', entry.replace) : el('span', 'lr-muted', 'Removes the match.'));
  if (entry.moduleId) {
    const origin = el('small', 'lr-muted', `From module ${entry.moduleId.slice(0, 8)}…`);
    origin.title = `Module id: ${entry.moduleId}`;
    row.body.append(origin);
  }
  return row.root;
}

export function createRegexSection(): Section {
  let rows = new Map<string, Row>();
  const list = el('div', 'lr-list');
  const empty = emptyState('regex', 'No regex rules', 'This module does not rewrite any text.');
  return {
    root: el('div', 'lr-stack', list, empty),
    update({ regex }) {
      const next = new Map<string, Row>();
      for (const entry of regex) {
        const old = rows.get(entry.id);
        const signature = JSON.stringify(entry);
        next.set(entry.id, old?.signature === signature ? old : { signature, root: createRow(entry, old?.root.hasAttribute('open') ?? false) });
      }
      rows = next;
      syncChildren(list, [...rows.values()].map(row => row.root));
      list.hidden = regex.length === 0;
      empty.hidden = regex.length > 0;
    },
    reset() {
      rows.clear();
      list.replaceChildren();
    },
    destroy() {},
  };
}
