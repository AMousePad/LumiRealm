import type { LumirealmCharacterData, StoredRisuCard } from '../core/payload/types.js';
import type { RisuBinding } from './runtime/types.js';

export const GENERATION_ENDED_BINDINGS: readonly RisuBinding[] = [
  'output',
];

export interface ActiveCard {
  readonly card: StoredRisuCard;
  readonly chatId: string;
  readonly ownerUserId: string;
  readonly lumirealm: LumirealmCharacterData;
}
