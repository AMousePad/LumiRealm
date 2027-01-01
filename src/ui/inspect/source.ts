import type { CardSummary, ModuleSummary, ViewerData, ViewerSourceRef } from '../../types/messages.js';

export type SectionId = 'notes' | 'assets' | 'lore' | 'regex' | 'triggers' | 'defaults' | 'html';

export interface Section {
  readonly root: HTMLElement;
  update(data: ViewerData): void;
  reset(): void;
  leave?(): void;
  destroy(): void;
}

export interface Library {
  cards: readonly CardSummary[] | null;
  modules: readonly ModuleSummary[] | null;
  readonly attached: Map<string, number>;
}

export function sourceKey(source: ViewerSourceRef): string {
  return source.kind === 'character' ? `character::${source.characterId}` : `module::${source.moduleId}`;
}

export function parseSourceKey(key: string): ViewerSourceRef | null {
  const at = key.indexOf('::');
  const kind = key.slice(0, at);
  const id = key.slice(at + 2);
  if (at < 0 || !id) return null;
  if (kind === 'character') return { kind, characterId: id };
  if (kind === 'module') return { kind, moduleId: id };
  return null;
}

export function sourceRef(source: ViewerSourceRef): ViewerSourceRef {
  return source.kind === 'character'
    ? { kind: 'character', characterId: source.characterId }
    : { kind: 'module', moduleId: source.moduleId };
}

/** Textareas report line feeds only, so stored text is compared in that form. */
export function normalizeText(text: string | null | undefined): string {
  return (text ?? '').replace(/\r\n?/g, '\n');
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function sentence(text: string): string {
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}
