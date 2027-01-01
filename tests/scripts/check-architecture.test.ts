import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findViolations, readImports, type Edge } from '../../scripts/check-architecture';

const edge = (from: string, to: string, typeOnly = false): Edge => ({ from, to, typeOnly });

describe('architecture check', () => {
  test('the source tree has no violations', () => {
    expect(findViolations(readImports(resolve(import.meta.dir, '../../src')))).toEqual([]);
  });

  test('reports an import cycle, including one closed by a type import', () => {
    expect(findViolations([edge('a/x.ts', 'a/y.ts'), edge('a/y.ts', 'a/x.ts', true)]))
      .toEqual(['import cycle: a/x.ts -> a/y.ts -> a/x.ts']);
  });

  test('reports a lower layer importing a higher one', () => {
    expect(findViolations([edge('core/a.ts', 'state/b.ts', true)])).toEqual(['layer: core/a.ts may not import state/b.ts']);
  });

  test('reports backend code reaching the browser bundle, but not its types', () => {
    const shared = edge('host-frontend.ts', 'display/a.ts');
    expect(findViolations([shared, edge('display/a.ts', 'handlers/b.ts')]))
      .toEqual(['bundle host-frontend.ts: display/a.ts pulls in handlers/b.ts']);
    expect(findViolations([shared, edge('display/a.ts', 'handlers/b.ts', true)])).toEqual([]);
  });

  test('allows only the listed state files in the browser bundle', () => {
    expect(findViolations([edge('host-frontend.ts', 'state/variables/toggle-preferences.ts')])).toEqual([]);
    expect(findViolations([edge('host-frontend.ts', 'state/modules/modules-store.ts')]))
      .toEqual(['bundle host-frontend.ts: host-frontend.ts pulls in state/modules/modules-store.ts']);
  });

  test('sees require() and template-literal import()', () => {
    const root = mkdtempSync(join(tmpdir(), 'architecture-'));
    try {
      mkdirSync(join(root, 'a'));
      writeFileSync(join(root, 'b.ts'), '');
      writeFileSync(join(root, 'a/x.ts'), "require('../b.js'); import(`../b.js`);");
      expect(readImports(root)).toEqual([edge('a/x.ts', 'b.ts'), edge('a/x.ts', 'b.ts')]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
