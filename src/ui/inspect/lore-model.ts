import type { ViewerData, ViewerLorebookEntry, ViewerLorebookGroup } from '../../types/messages.js';
import type { Library } from './source.js';

/** World-book id used for module lore that only exists inside the module file. */
const ENVELOPE_GROUP = 'module';

export type LoreStatus = 'constant' | 'enabled' | 'disabled';
export const STATUS_LABEL: Readonly<Record<LoreStatus, string>> = { constant: 'Constant', enabled: 'Enabled', disabled: 'Disabled' };

export interface LoreNode {
  readonly kind: 'folder' | 'link' | 'entry';
  readonly entry: ViewerLorebookEntry;
  readonly children: readonly LoreNode[];
}

const POSITIONS = ['before char', 'after char', 'before AN', 'after AN', null, 'before ex', 'after ex'] as const;

export function isLiveBook(group: ViewerLorebookGroup): boolean { return group.groupId !== ENVELOPE_GROUP; }

export function statusOf(entry: ViewerLorebookEntry): LoreStatus {
  return entry.disabled ? 'disabled' : entry.constant ? 'constant' : 'enabled';
}

export function positionLabel(entry: ViewerLorebookEntry): string | null {
  if (entry.position === undefined) return null;
  if (entry.position === 4) return `depth ${entry.depth ?? '?'}`;
  return POSITIONS[entry.position] ?? `pos ${entry.position}`;
}

export function fallbackTitle(node: LoreNode): string {
  if (node.kind === 'folder') return '(unnamed folder)';
  if (node.kind === 'link') return '(linked entry)';
  return node.entry.key.join(', ') || '(unnamed)';
}

/** Nests children under their folder. Entries whose folder is missing, or loops back to itself, stay at the top. */
export function buildTree(entries: readonly ViewerLorebookEntry[]): LoreNode[] {
  const folders = new Map<string, ViewerLorebookEntry>();
  for (const entry of entries) {
    if (entry.risuMode === 'folder' && entry.risuFolderKey && !folders.has(entry.risuFolderKey)) folders.set(entry.risuFolderKey, entry);
  }
  const parentOf = (entry: ViewerLorebookEntry): ViewerLorebookEntry | undefined =>
    entry.risuFolderRef ? folders.get(entry.risuFolderRef) : undefined;
  const loops = (entry: ViewerLorebookEntry): boolean => {
    const seen = new Set<ViewerLorebookEntry>();
    for (let at: ViewerLorebookEntry | undefined = entry; at; at = parentOf(at)) {
      if (seen.has(at)) return true;
      seen.add(at);
    }
    return false;
  };
  const roots: ViewerLorebookEntry[] = [];
  const children = new Map<ViewerLorebookEntry, ViewerLorebookEntry[]>();
  for (const entry of entries) {
    const parent = parentOf(entry);
    if (!parent || loops(entry)) { roots.push(entry); continue; }
    const siblings = children.get(parent);
    if (siblings) siblings.push(entry);
    else children.set(parent, [entry]);
  }
  const toNode = (entry: ViewerLorebookEntry): LoreNode => ({
    kind: entry.risuMode === 'folder' ? 'folder' : entry.risuMode === 'child' ? 'link' : 'entry',
    entry,
    children: (children.get(entry) ?? []).map(toNode),
  });
  return roots.map(toNode);
}

/** The book the "open" action leads to: the source's own book first, then any live one. */
export function primaryBook(groups: readonly ViewerLorebookGroup[]): ViewerLorebookGroup | null {
  const live = groups.filter(isLiveBook);
  return live.find(group => !group.moduleId) ?? live[0] ?? null;
}

export function groupTitle(group: ViewerLorebookGroup, source: ViewerData['source'], library: Library, translate: boolean): string {
  if (!translate) return group.groupName;
  const named = (library.modules ?? []).filter(mod => mod.name);
  const owner = group.moduleId ? library.modules?.find(mod => mod.id === group.moduleId)
    : isLiveBook(group) ? named.find(mod => group.groupName === mod.name || group.groupName === `Module: ${mod.name}` || group.groupName.includes(mod.name))
    : undefined;
  const card = !owner && source.kind === 'character' ? library.cards?.find(item => item.character_id === source.characterId) : undefined;
  const original = owner?.name ?? card?.character_name;
  const translated = owner?.translatedName ?? card?.translated_character_name;
  if (original && translated && translated !== original) {
    return group.groupName.includes(original) ? group.groupName.replace(original, () => translated) : translated;
  }
  return group.translatedGroupName ?? group.groupName;
}
