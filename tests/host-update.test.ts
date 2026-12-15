import { expect, test } from "bun:test";
import { checkHost } from "../src/host-update";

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
