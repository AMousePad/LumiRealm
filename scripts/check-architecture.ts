// Enforces the import rules that keep one source tree safe to ship as three bundles.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';

export interface Edge {
  readonly from: string;
  readonly to: string;
  readonly typeOnly: boolean;
}

/** Folders that may only import the listed folders, type imports included. */
const LAYERS: Readonly<Record<string, readonly string[]>> = {
  util: ['util'],
  log: ['log', 'util', 'types'],
  core: ['core', 'util'],
  'risu-compat': ['risu-compat', 'core', 'util'],
  'host-services': ['host-services', 'util'],
};

/** Import diagnostics need the interpreter's own opcode table, so unsupported opcodes cannot drift. */
const LAYER_EXCEPTIONS: ReadonlySet<string> = new Set([
  'core/mappers/triggers.ts -> interpreter/trigger-interpreter.ts',
]);

const BROWSER_ONLY = ['ui', 'audio', 'bghtml', 'host-guard', 'frontend.ts', 'frontend-lua/frontend.ts', 'realm/frontend.ts', 'host-services/client.ts'];
const WORKER_ONLY = [
  'backend', 'backend.ts', 'handlers', 'events', 'boot', 'migrations', 'state', 'interceptors', 'lumiagent/phoneline.ts',
  'frontend-lua/backend.ts', 'frontend-lua/rpc.ts', 'realm/backend.ts', 'host-services/backend.ts', 'host-services/files.ts',
];

/** Files of worker folders that the browser bundle also runs. */
const SHARED_WITH_BROWSER: ReadonlySet<string> = new Set([
  'state/chat/authors-note-cache.ts',
  'state/chat/chat-metadata-queue.ts',
  'state/chat/macro-interceptor-cache.ts',
  'state/chat/recent-flush-cache.ts',
  'state/display/display-snapshot-assembly.ts',
  'state/lorebook/lorebook-fetch.ts',
  'state/modules/module-artifact-project.ts',
  'state/regex/regex-cleanup.ts',
  'state/settings/settings-store.ts',
  'state/variables/toggle-preferences.ts',
]);

const BUNDLES: readonly { readonly entry: string; readonly forbidden: readonly string[]; readonly shared?: ReadonlySet<string> }[] = [
  { entry: 'host-backend.ts', forbidden: BROWSER_ONLY },
  { entry: 'regex-runner.ts', forbidden: [...BROWSER_ONLY, 'backend', 'backend.ts', 'handlers', 'events', 'boot', 'migrations', 'realm', 'frontend-lua', 'host-services'] },
  { entry: 'host-frontend.ts', forbidden: WORKER_ONLY, shared: SHARED_WITH_BROWSER },
];

const area = (file: string): string => file.split('/')[0]!;
const within = (file: string, places: readonly string[]): boolean =>
  places.some((place) => file === place || file.startsWith(`${place}/`));

function sourceFiles(root: string, dir = root): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(root, full);
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts') ? [relative(root, full).replaceAll('\\', '/')] : [];
  });
}

function isTypeOnly(node: ts.ImportDeclaration | ts.ExportDeclaration): boolean {
  if (ts.isExportDeclaration(node)) return node.isTypeOnly;
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const named = clause.namedBindings;
  return !clause.name && !!named && ts.isNamedImports(named) && named.elements.every((e) => e.isTypeOnly);
}

const isModuleLoad = (callee: ts.Expression): boolean =>
  callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require');

export function readImports(root: string): Edge[] {
  const edges: Edge[] = [];
  for (const from of sourceFiles(root)) {
    const sf = ts.createSourceFile(from, readFileSync(join(root, from), 'utf8'), ts.ScriptTarget.Latest, true);
    const add = (specifier: string, typeOnly: boolean): void => {
      if (!specifier.startsWith('.')) return;
      const base = resolve(root, dirname(from), specifier.replace(/\.js$/, ''));
      const target = [`${base}.ts`, join(base, 'index.ts')].find(existsSync);
      if (target) edges.push({ from, to: relative(root, target).replaceAll('\\', '/'), typeOnly });
    };
    const visit = (node: ts.Node): void => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        add(node.moduleSpecifier.text, isTypeOnly(node));
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
        add(node.argument.literal.text, true);
      } else if (ts.isCallExpression(node) && isModuleLoad(node.expression) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        add(node.arguments[0].text, false);
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return edges;
}

function bySource(edges: readonly Edge[]): Map<string, Edge[]> {
  const graph = new Map<string, Edge[]>();
  for (const edge of edges) graph.set(edge.from, [...(graph.get(edge.from) ?? []), edge]);
  return graph;
}

function findCycle(edges: readonly Edge[]): string[] | null {
  const graph = bySource(edges);
  const state = new Map<string, 'open' | 'done'>();
  const path: string[] = [];
  const visit = (file: string): string[] | null => {
    if (state.get(file) === 'done') return null;
    if (state.get(file) === 'open') return [...path.slice(path.indexOf(file)), file];
    state.set(file, 'open');
    path.push(file);
    for (const edge of graph.get(file) ?? []) {
      const cycle = visit(edge.to);
      if (cycle) return cycle;
    }
    path.pop();
    state.set(file, 'done');
    return null;
  };
  for (const file of graph.keys()) {
    const cycle = visit(file);
    if (cycle) return cycle;
  }
  return null;
}

function bundlePaths(edges: readonly Edge[], entry: string): Map<string, string> {
  const graph = bySource(edges.filter((e) => !e.typeOnly));
  const importedBy = new Map<string, string>([[entry, '']]);
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    for (const { to } of graph.get(file) ?? []) {
      if (importedBy.has(to)) continue;
      importedBy.set(to, file);
      queue.push(to);
    }
  }
  return importedBy;
}

export function findViolations(edges: readonly Edge[]): string[] {
  const violations: string[] = [];
  const cycle = findCycle(edges);
  if (cycle) violations.push(`import cycle: ${cycle.join(' -> ')}`);
  for (const { from, to } of edges) {
    const allowed = LAYERS[area(from)];
    if (!allowed || allowed.includes(area(to)) || LAYER_EXCEPTIONS.has(`${from} -> ${to}`)) continue;
    violations.push(`layer: ${from} may not import ${to}`);
  }
  for (const { entry, forbidden, shared } of BUNDLES) {
    const banned = (file: string): boolean => within(file, forbidden) && !shared?.has(file);
    for (const [file, importer] of bundlePaths(edges, entry)) {
      if (banned(file) && !banned(importer)) {
        violations.push(`bundle ${entry}: ${importer} pulls in ${file}`);
      }
    }
  }
  return violations;
}

if (import.meta.main) {
  const edges = readImports(resolve(import.meta.dir, '..', 'src'));
  const violations = findViolations(edges);
  if (violations.length > 0) {
    console.error(`[check-architecture] ${violations.length} violation(s):\n${violations.map((v) => `  ${v}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`[check-architecture] OK: ${edges.length} imports checked.`);
}
