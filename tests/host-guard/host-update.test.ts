import { expect, test } from "bun:test";
import { checkHost, hasDesktopServer } from "../../src/host-guard/host-update";

function fixture() {
  let receive!: (raw: unknown) => void;
  const seen: unknown[] = [];
  const host = {
    manifest: {name: "Test extension"},
    ui: { showModal() { throw new Error("Unexpected modal"); } },
    sendToBackend() {},
    onBackendMessage(fn: typeof receive) { receive = fn; return () => {}; },
  };
  const stop = checkHost(host, ctx => ctx.onBackendMessage((raw: unknown) => { seen.push(raw); }));
  return { seen, receive, stop };
}

test("a startup warning reaches the mounted listener exactly once after support is confirmed", () => {
  const f = fixture();
  const warning = { type: "notify_legacy_card_needs_reimport" };
  f.receive(warning);
  expect(f.seen).toEqual([]);
  f.receive({ type: "lv_host_support", supported: true });
  f.receive({ type: "lv_host_support", supported: true });
  f.receive({ type: "state" });
  expect(f.seen).toEqual([warning, { type: "state" }]);
  f.stop();
  f.receive({ type: "late" });
  expect(f.seen).toHaveLength(2);
});

test("an unloaded extension cannot start after a delayed reply", () => {
  const f = fixture();
  f.receive({ type: "warning" });
  f.stop();
  f.receive({ type: "lv_host_support", supported: true });
  expect(f.seen).toEqual([]);
});

function dialogs(reply: unknown, mount: () => void = () => { throw new Error("Unexpected activation"); }) {
  let receive!: (raw: unknown) => void;
  const opened: {title: string; html: string; error: string; open: boolean}[] = [];
  const host = {
    manifest: {name: "Test extension"},
    ui: { showModal({title}: {title: string}) {
      const entry = {title, html: "", error: "", open: true};
      opened.push(entry);
      const part = (selector: string) => ({
        set textContent(text: string) { if (selector === "pre") entry.error = text; },
        hidden: true,
      });
      const pane = {
        set innerHTML(html: string) { entry.html = html; },
        querySelector: part,
      };
      const root = { dataset: {}, attachShadow: () => pane, addEventListener() {}, removeEventListener() {}, focus() {} };
      return { root: root as unknown as HTMLElement, dismiss() { entry.open = false; }, onDismiss() {} };
    } },
    sendToBackend() {},
    onBackendMessage(fn: typeof receive) { receive = fn; return () => {}; },
  };
  const stop = checkHost(host, mount);
  if (reply) receive(reply);
  return { opened, receive, stop };
}

test("a crashed backend opens a dialog with its error instead of mounting", () => {
  const f = dialogs({ type: "lv_host_support", supported: true, error: "boom" });
  expect(f.opened.map(d => [d.title, d.error])).toEqual([["Test extension · Failed to start", "boom"]]);
  f.receive({ type: "lv_host_support", supported: true });
  expect(f.opened).toHaveLength(1);
  f.stop();
  expect(f.opened[0]!.open).toBe(false);
});

test("a frontend that throws while mounting opens the same dialog", () => {
  const original = console.error;
  console.error = () => {};
  try {
    const f = dialogs({ type: "lv_host_support", supported: true }, () => { throw new Error("mount failed"); });
    expect(f.opened.map(d => d.error)).toEqual(["mount failed"]);
    f.stop();
  } finally {
    console.error = original;
  }
});

test("a silent backend is reported after ten probes and the dialog closes when it answers", () => {
  const original = globalThis.setTimeout;
  const queue: (() => void)[] = [];
  globalThis.setTimeout = ((fn: () => void) => { queue.push(fn); return 0; }) as unknown as typeof setTimeout;
  try {
    let mounted = 0;
    const f = dialogs(null, () => { mounted++; });
    for (let i = 0; i < 8; i++) queue.shift()!();
    expect(f.opened).toHaveLength(0);
    queue.shift()!();
    queue.shift()!();
    expect(f.opened.map(d => d.title)).toEqual(["Test extension · Not responding"]);
    f.receive({ type: "lv_host_support", supported: true });
    expect([f.opened[0]!.open, mounted]).toEqual([false, 1]);
    f.stop();
  } finally {
    globalThis.setTimeout = original;
  }
});

test("only a bundled server outside Android counts as Desktop", async () => {
  const original = globalThis.fetch;
  const check = (reply: () => Response) => {
    globalThis.fetch = (async () => reply()) as unknown as typeof fetch;
    return hasDesktopServer();
  };
  try {
    expect(await check(() => Response.json({ os: { platform: "win32" }, backend: { distribution: "bundled" } }))).toBe(true);
    expect(await check(() => Response.json({ os: { platform: "android" }, backend: { distribution: "bundled" } }))).toBe(false);
    expect(await check(() => Response.json({ os: { platform: "win32" }, backend: { distribution: "source" } }))).toBe(false);
    expect(await check(() => Response.json({ backend: {} }))).toBe(false);
    expect(await check(() => new Response("", { status: 401 }))).toBe(false);
    expect(await check(() => { throw new Error("offline"); })).toBe(false);
  } finally {
    globalThis.fetch = original;
  }
});
