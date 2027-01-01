// Throw loudly on unsupported surfaces; silent defaults corrupt state.

import { RisuCompatUnsupportedError } from '../../core/errors.js';

export function unsupported(feature: string, reason: string): never {
  throw new RisuCompatUnsupportedError(feature, reason);
}
