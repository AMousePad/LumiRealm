import type { RealmCard, RealmSort } from './messages.js';

export type RealmView = 'default' | 'grid';

export interface RealmState {
  search: string;
  page: number;
  sort: RealmSort;
  nsfw: boolean;
  view: RealmView;
  /** Null until the first successful search. */
  cards: readonly RealmCard[] | null;
  /** Announcement the hub sends with a result. It stays until the hub sends another. */
  banner: string;
  error: string | null;
  loading: boolean;
  /** Typed text that no request carries yet. */
  queryPending: boolean;
  viewSaving: boolean;
  viewError: string | null;
}

export function pagingLocked(state: RealmState): boolean {
  return state.queryPending || state.sort === 'recommended' || state.sort === 'random';
}
