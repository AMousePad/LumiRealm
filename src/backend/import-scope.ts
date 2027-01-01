import { createAls } from '../interpreter/runtime/als-compat.js';

const scope = createAls<string>();

export function runAsImport<T>(importId: string, run: () => Promise<T>): Promise<T> {
  return scope.run(importId, run);
}

export function currentImportId(): string | undefined {
  return scope.getStore();
}
