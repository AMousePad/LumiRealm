import { envFlag } from './env.js';

const ENABLED = envFlag('RISU_COMPAT_PERF');

function emitLine(line: string): void {
  try {
    const sp = (globalThis as { spindle?: { log?: { info?: (m: string) => void } } }).spindle;
    if (sp?.log?.info) { sp.log.info(line); return; }
  } catch { }
  try { console.log(line); } catch { }
}

if (ENABLED) {
  emitLine("[lumirealm perf] instrumentation ENABLED (RISU_COMPAT_PERF=1)");
}

interface Bucket {
  count: number;
  totalMs: number;
  subs: Record<string, number>;
}

const buckets = new Map<string, Bucket>();
let startedAt = 0;
let dirty = false;
let flushTimer: ReturnType<typeof setInterval> | null = null;
const FLUSH_INTERVAL_MS = 5_000;

export function perfEnabled(): boolean {
  return ENABLED;
}

function ensureTimer(): void {
  if (flushTimer) return;
  startedAt = Date.now();
  flushTimer = setInterval(() => {
    if (dirty) flushNow();
  }, FLUSH_INTERVAL_MS);
  (flushTimer as { unref?: () => void }).unref?.();
}

function getBucket(name: string): Bucket {
  let b = buckets.get(name);
  if (!b) {
    b = { count: 0, totalMs: 0, subs: {} };
    buckets.set(name, b);
  }
  return b;
}

export function perfRecord(name: string, ms: number, subs?: Record<string, number>): void {
  if (!ENABLED) return;
  ensureTimer();
  const b = getBucket(name);
  b.count += 1;
  b.totalMs += ms;
  if (subs) for (const k in subs) b.subs[k] = (b.subs[k] ?? 0) + subs[k]!;
  dirty = true;
}

function flushNow(): void {
  if (!ENABLED || buckets.size === 0) return;
  dirty = false;
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  const rows = [...buckets.entries()].sort((a, b) => b[1].totalMs - a[1].totalMs);
  const lines = rows.map(([name, b]) => {
    const avg = b.count > 0 ? (b.totalMs / b.count).toFixed(2) : "0";
    const subStr = Object.keys(b.subs).length
      ? "  " + Object.entries(b.subs).map(([k, v]) => `${k}=${v}`).join(" ")
      : "";
    return `    ${name.padEnd(28)} n=${b.count} total=${Math.round(b.totalMs)}ms avg=${avg}ms${subStr}`;
  });
  emitLine(`[lumirealm perf] +${elapsed}s — LumiRealm cost centers (by total ms):\n${lines.join("\n")}`);
}
