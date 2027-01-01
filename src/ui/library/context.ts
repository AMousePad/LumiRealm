import type { AttachedModuleSummary, CardSummary, ModuleSummary, ViewerSourceRef } from '../../types/messages.js';
import type { PanelDeps } from '../panel.js';
import type { ModuleActions } from './actions.js';

/** `cards` and `modules` are null until their first push arrives. */
export interface LibraryState {
  cards: readonly CardSummary[] | null;
  modules: readonly ModuleSummary[] | null;
  globalIds: readonly string[];
  readonly attached: Map<string, readonly AttachedModuleSummary[]>;
}

export interface LibraryContext extends PanelDeps {
  readonly state: LibraryState;
  readonly actions: ModuleActions;
  readonly onInspect: (source: ViewerSourceRef) => void;
}

export interface Section {
  readonly root: HTMLElement;
  render(): void;
  destroy(): void;
}
