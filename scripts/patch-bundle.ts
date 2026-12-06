
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const distBackend = join(import.meta.dir, '..', 'dist', 'backend.js');
const distRunner = join(import.meta.dir, '..', 'dist', 'regex-runner.js');
const distFrontend = join(import.meta.dir, '..', 'dist', 'frontend.js');

// The frontend bundle must not reference crypto. Wasmoon only reads this for its /dev/random device, and check:fe-hazards fails the build if this stops matching.
const WASMOON_RANDOM_DEVICE = /(\w+) = \(\) => \{\s*if \(typeof crypto == "object"[\s\S]*?g\("no cryptographic support[^\n]*\);\s*\}/;
writeFileSync(distFrontend, readFileSync(distFrontend, 'utf-8').replace(
  WASMOON_RANDOM_DEVICE,
  '$1 = () => (c) => { for (let i = 0; i < c.length; i++) c[i] = Math.random() * 256 | 0; return c; }',
// Bun inlines the builder's absolute path even in the browser-only bundle.
).replace(/var __filename = "[^"\n]*[\\/]wasmoon[\\/]+dist[\\/]+index\.js";/g,
  'var __filename = "/node_modules/wasmoon/dist/index.js";'));

interface Check {
  readonly label: string;
  readonly regex: RegExp;
}

const checks: readonly Check[] = [
  { label: 'filesystem module access',
    regex: /(?:from\s*["'`](?:node:)?fs(?:\/promises)?["'`]|require\s*\(\s*["'`](?:node:)?fs(?:\/promises)?["'`]\s*\)|import\s*\(\s*["'`](?:node:)?fs(?:\/promises)?["'`]\s*\))/ },
  { label: 'subprocess module access',
    regex: /(?:from\s*["'`](?:node:)?child_process["'`]|require\s*\(\s*["'`](?:node:)?child_process["'`]\s*\)|import\s*\(\s*["'`](?:node:)?child_process["'`]\s*\))/ },
  { label: 'direct socket module access',
    regex: /(?:from\s*["'`](?:node:)?(?:net|tls|dgram|http|https)["'`]|require\s*\(\s*["'`](?:node:)?(?:net|tls|dgram|http|https)["'`]\s*\)|import\s*\(\s*["'`](?:node:)?(?:net|tls|dgram|http|https)["'`]\s*\))/ },
  { label: 'worker or cluster module access',
    regex: /(?:from\s*["'`](?:node:)?(?:worker_threads|cluster)["'`]|require\s*\(\s*["'`](?:node:)?(?:worker_threads|cluster)["'`]\s*\)|import\s*\(\s*["'`](?:node:)?(?:worker_threads|cluster)["'`]\s*\))/ },
  { label: 'direct SQLite module access',
    regex: /(?:from\s*["'`](?:bun:sqlite|node:sqlite)["'`]|require\s*\(\s*["'`](?:bun:sqlite|node:sqlite)["'`]\s*\)|import\s*\(\s*["'`](?:bun:sqlite|node:sqlite)["'`]\s*\))/ },
  { label: 'dangerous Bun system API usage',
    regex: /\bBun\.(?:file|write|spawn|spawnSync|serve|connect|listen)\b/ },
  { label: 'dangerous process API usage',
    regex: /\bprocess\.(?:env|exit|kill|chdir|dlopen)\b/ },
  { label: 'direct eval() call (sandbox blocks at runtime)',
    regex: /(?<![A-Za-z0-9_$.])eval\s*\(/ },
  { label: 'Function constructor call (sandbox blocks at runtime)',
    regex: /(?<![A-Za-z0-9_$.])Function\s*\(/ },
  { label: 'AsyncFunction identifier (dynamic-exec via .constructor)',
    regex: /\bAsyncFunction\b/ },
  { label: 'GeneratorFunction identifier (dynamic-exec via .constructor)',
    regex: /\bGeneratorFunction\b/ },
  { label: 'bracket constructor access (dynamic-exec)',
    regex: /\[\s*["'`]constructor["'`]\s*\]/ },
  { label: '.constructor.constructor chain (dynamic-exec)',
    regex: /\.\s*constructor\s*\.\s*constructor\b/ },
  { label: '.constructor("...") string-compile call (dynamic-exec)',
    regex: /\.\s*constructor\s*\(\s*["'`][\s\S]{0,400}?["'`]\s*\)/ },
];

function processBundle(label: string, path: string): void {
  const patched = readFileSync(path, 'utf-8');

  let failed = false;
  for (const c of checks) {
    const m = patched.match(c.regex);
    if (m) {
      const idx = patched.indexOf(m[0]);
      const ctx = patched.substring(Math.max(0, idx - 60), Math.min(patched.length, idx + m[0].length + 60))
        .replace(/\r?\n/g, ' ');
      console.error(`[${label}] STATIC SAFETY CHECK FAIL: ${c.label}\n  context: ...${ctx}...`);
      failed = true;
    }
  }
  if (failed) {
    console.error(`\n[${label}] Lumi's detectDangerousBackendCapabilities (commit 5195652) would block this bundle.`);
    console.error("Fix the source before committing dist/.");
    process.exit(1);
  }
  console.log(`[${label}] static safety check passed (${checks.length} patterns clean)`);
}

processBundle('backend', distBackend);

// regex-runner.js is a separate --target bun bundle the host spawns as a managed
// backend process. It gets the same patch + safety check (deploy.ps1 already does).
if (existsSync(distRunner)) {
  processBundle('regex-runner', distRunner);
}
