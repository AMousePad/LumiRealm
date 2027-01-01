export function envFlag(name: string): boolean {
  try {
    return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[name] === '1';
  } catch {
    return false;
  }
}
