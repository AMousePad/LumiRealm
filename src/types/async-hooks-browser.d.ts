// The browser bundle has no `node:async_hooks`; tsconfig.frontend.json maps the
// import here and createAls falls back to its shim at runtime.
export class AsyncLocalStorage<T> {
  getStore(): T | undefined;
  run<R>(store: T, fn: (...args: unknown[]) => R, ...args: unknown[]): R;
}
