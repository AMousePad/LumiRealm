/** True when the worker was started with `name=1`. Always false in the browser. */
export function envFlag(name: string): boolean {
  try {
    return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name] === '1';
  } catch {
    return false;
  }
}
