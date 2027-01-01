import type { LumirealmCharacterData, StoredRisuCard } from '../core/payload/types.js';
import type { RisuBinding } from './runtime/types.js';

export const GENERATION_ENDED_BINDINGS: readonly RisuBinding[] = [
  'output',
];

export interface ActiveCard {
  readonly card: StoredRisuCard;
  readonly chatId: string;
  /** Owning user. Cache hits in cross-user requests must reject if mismatched. */
  readonly ownerUserId: string;
  /** Raw lumirealm character data (carries user_overrides — esp.
   *  `default_variables_overrides` consumed by State → Variables → Default). */
  readonly lumirealm: LumirealmCharacterData;
}
