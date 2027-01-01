// Risu parser.svelte.ts

export function parseArray(p1: string): unknown[] {
  try {
    const arr = JSON.parse(p1);
    if (Array.isArray(arr)) return arr;
    return p1.split("§");
  } catch {
    return p1.split("§");
  }
}
