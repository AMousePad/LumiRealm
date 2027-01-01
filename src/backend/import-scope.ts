import { createAls } from '../interpreter/runtime/als-compat.js';

const scope = createAls<string>();

/** Import progress sent from inside `run` carries this id, so a tab can tell its own import from another tab's. */
export function runAsImport<T>(importId: string, run: () => Promise<T>): Promise<T> {
  return scope.run(importId, run);
}

export function currentImportId(): string | undefined {
  return scope.getStore();
}
