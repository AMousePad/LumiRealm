import type { RealmCard, RealmSort } from './messages.js';

export type RealmView = 'default' | 'grid';

export interface RealmState {
  search: string;
  page: number;
  sort: RealmSort;
  nsfw: boolean;
  view: RealmView;
  cards: readonly RealmCard[] | null;
  banner: string;
  error: string | null;
  loading: boolean;
  queryPending: boolean;
  viewSaving: boolean;
  viewError: string | null;
}

export function pagingLocked(state: RealmState): boolean {
  return state.queryPending || state.sort === 'recommended' || state.sort === 'random';
}
