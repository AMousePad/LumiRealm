import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeTextAssets } from '../../scripts/normalize-text-assets';

test('converts inlined text assets to LF and leaves other files alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'text-assets-'));
  try {
    mkdirSync(join(root, 'ui'));
    writeFileSync(join(root, 'ui/a.css'), 'a\r\nb\r\n');
    writeFileSync(join(root, 'b.lua'), 'a\nb\n');
    writeFileSync(join(root, 'c.ts'), 'a\r\n');
    expect(normalizeTextAssets(root)).toEqual([join('ui', 'a.css')]);
    expect(readFileSync(join(root, 'ui/a.css'), 'utf8')).toBe('a\nb\n');
    expect(readFileSync(join(root, 'c.ts'), 'utf8')).toBe('a\r\n');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
