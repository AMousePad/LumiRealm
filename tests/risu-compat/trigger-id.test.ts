import { describe, test, expect } from "bun:test";
import { makeMockContext } from "../helpers/cbs/index.js";
import { triggerIdHandler } from "../../src/risu-compat/handlers/trigger-id.js";

describe("trigger_id — diff against Risu oracle", () => {
  test("returns literal string 'null' when no trigger has fired", () => {
    const ctx = makeMockContext({ triggerId: null });
    expect(triggerIdHandler(ctx, [], "trigger_id")).toBe("null");
  });

  test("returns the id verbatim when a trigger has fired", () => {
    const ctx = makeMockContext({ triggerId: "btn-start" });
    expect(triggerIdHandler(ctx, [], "trigger_id")).toBe("btn-start");
  });

  test("returns empty id verbatim (not 'null') when id was explicitly set to empty", () => {
    const ctx = makeMockContext({ triggerId: "" });
    expect(triggerIdHandler(ctx, [], "trigger_id")).toBe("");
  });

  test("ignores args (handler takes none)", () => {
    const ctx = makeMockContext({ triggerId: "x" });
    expect(triggerIdHandler(ctx, ["ignored", "also_ignored"], "trigger_id::ignored::also_ignored"))
      .toBe("x");
  });
});
