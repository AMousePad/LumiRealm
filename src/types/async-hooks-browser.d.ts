// Stands in for `node:async_hooks` when typechecking the browser bundle, where createAls falls back to its shim.
export class AsyncLocalStorage<T> {
  getStore(): T | undefined;
  run<R>(store: T, fn: (...args: unknown[]) => R, ...args: unknown[]): R;
}
