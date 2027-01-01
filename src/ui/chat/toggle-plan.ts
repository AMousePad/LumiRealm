import type { AttributionWire, SidebarToggleWire } from '../../types/messages.js';

export type Attribution = Readonly<Record<string, AttributionWire>>;
export type ToggleDef = Exclude<SidebarToggleWire, { type: 'groupEnd' }>;

export interface RowPlan {
  /** Stable across pushes, so a row keeps its element while the list around it changes. */
  readonly id: string;
  readonly def: ToggleDef;
  readonly moduleId: string | null;
}

export interface SourcePlan {
  readonly id: string;
  readonly source: string | null;
}

export interface GroupPlan extends RowPlan {
  readonly children: (RowPlan | SourcePlan)[];
}

export interface BlockPlan {
  readonly id: string;
  readonly moduleId: string | null;
  readonly items: (RowPlan | GroupPlan)[];
}

export function isInteractive(def: SidebarToggleWire): boolean {
  return def.type === 'checkbox' || def.type === 'select' || def.type === 'text' || def.type === 'textarea';
}

/**
 * Keeps the definitions in their exact order. Modules are concatenated before they reach the UI,
 * so an unclosed group also holds the rows of the modules after it.
 */
export function planToggles(toggles: readonly SidebarToggleWire[], attribution: Attribution): BlockPlan[] {
  const blocks: BlockPlan[] = [];
  const seen = new Map<string, number>();
  const unique = (base: string): string => {
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}#${n}`;
  };
  let group: GroupPlan | null = null;
  let current: string | null = null;
  for (const def of toggles) {
    if (def.type === 'groupEnd') {
      group = null;
      continue;
    }
    const inherited: string | null = group || def.moduleId ? current : blocks.at(-1)?.moduleId ?? null;
    const moduleId: string | null = def.moduleId ?? (def.key ? attribution[def.key]?.moduleId : undefined) ?? inherited;
    const row: RowPlan = { id: unique(JSON.stringify([def.type, moduleId, def.key ?? def.value ?? ''])), def, moduleId };
    if (group && def.type !== 'group') {
      if (moduleId !== current) group.children.push({ id: unique(JSON.stringify(['source', moduleId])), source: moduleId });
      group.children.push(row);
    } else {
      let block = blocks.at(-1);
      if (!block || block.moduleId !== moduleId) {
        block = { id: unique(JSON.stringify(['block', moduleId])), moduleId, items: [] };
        blocks.push(block);
      }
      group = def.type === 'group' ? { ...row, children: [] } : null;
      block.items.push(group ?? row);
    }
    current = moduleId;
  }
  return blocks;
}

export function contributingModules(blocks: readonly BlockPlan[]): Set<string | null> {
  const ids = new Set<string | null>();
  for (const block of blocks) {
    ids.add(block.moduleId);
    for (const item of block.items) if ('children' in item) for (const child of item.children) if ('def' in child) ids.add(child.moduleId);
  }
  return ids;
}
