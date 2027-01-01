// Bun inlines these files byte for byte, so a CRLF checkout would change the committed bundles.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function normalizeTextAssets(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => {
    if (!/\.(?:css|lua|svg)$/.test(name)) return false;
    const path = join(root, name);
    const text = readFileSync(path, 'utf8');
    if (!text.includes('\r\n')) return false;
    writeFileSync(path, text.replaceAll('\r\n', '\n'));
    return true;
  });
}

if (import.meta.main) {
  const changed = normalizeTextAssets(resolve(import.meta.dir, '..', 'src'));
  if (changed.length > 0) console.log(`[normalize-text-assets] Converted to LF: ${changed.join(', ')}`);
}
