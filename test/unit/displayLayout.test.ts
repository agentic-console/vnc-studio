import * as assert from "node:assert";
import {
  adjacentIndex,
  confirmDisplayMove,
  describeDisplayMove,
  displayIndexOf,
  orderDisplays,
  parseDisplayReport,
  planDisplayMove,
  restingRect,
} from "../../src/viewer/displayLayout";

const left = { x: -1920, y: 0, width: 1920, height: 1080 };
const primary = { x: 0, y: 0, width: 2560, height: 1440 };
const right = { x: 2560, y: 200, width: 1920, height: 1200 };

describe("displayLayout.orderDisplays", () => {
  it("orders left to right regardless of input order", () => {
    assert.deepStrictEqual(orderDisplays([primary, right, left]), [left, primary, right]);
  });

  it("orders vertically stacked displays top to bottom", () => {
    const above = { x: 0, y: -1080, width: 1920, height: 1080 };
    assert.deepStrictEqual(orderDisplays([primary, above]), [above, primary]);
  });

  it("does not mutate its input", () => {
    const input = [right, left];
    orderDisplays(input);
    assert.deepStrictEqual(input, [right, left]);
  });
});

describe("displayLayout.displayIndexOf", () => {
  const displays = [left, primary, right];

  it("finds the display a full screen window covers", () => {
    assert.strictEqual(displayIndexOf(displays, { ...right }), 2);
    assert.strictEqual(displayIndexOf(displays, { ...left }), 0);
  });

  it("picks the display holding most of a straddling window", () => {
    assert.strictEqual(displayIndexOf(displays, { x: -200, y: 100, width: 1000, height: 600 }), 1);
    assert.strictEqual(displayIndexOf(displays, { x: -800, y: 100, width: 1000, height: 600 }), 0);
  });

  it("falls back to the nearest display for an off-screen window", () => {
    assert.strictEqual(displayIndexOf(displays, { x: 9000, y: 0, width: 800, height: 600 }), 2);
  });
});

describe("displayLayout.adjacentIndex", () => {
  it("steps to the neighbour", () => {
    assert.strictEqual(adjacentIndex(3, 1, "next"), 2);
    assert.strictEqual(adjacentIndex(3, 1, "previous"), 0);
  });

  it("stops at either end without wrapping", () => {
    assert.strictEqual(adjacentIndex(3, 2, "next"), undefined);
    assert.strictEqual(adjacentIndex(3, 0, "previous"), undefined);
    assert.strictEqual(adjacentIndex(1, 0, "next"), undefined);
  });
});

describe("displayLayout.parseDisplayReport", () => {
  const valid = JSON.stringify({
    ok: true,
    displays: [primary, right],
    window: { handle: 132456, ownerPid: 4242, ...primary },
  });

  it("accepts a well-formed report", () => {
    const report = parseDisplayReport(valid);
    assert.ok(report);
    assert.strictEqual(report.displays.length, 2);
    assert.strictEqual(report.window.handle, 132456);
    assert.strictEqual(report.window.ownerPid, 4242);
  });

  it("rejects missing, failed, and non-JSON replies", () => {
    assert.strictEqual(parseDisplayReport(undefined), undefined);
    assert.strictEqual(parseDisplayReport(""), undefined);
    assert.strictEqual(parseDisplayReport("not json"), undefined);
    assert.strictEqual(parseDisplayReport('{"ok":false,"error":"x"}'), undefined);
    assert.strictEqual(parseDisplayReport("null"), undefined);
  });

  it("rejects non-integer or empty geometry", () => {
    const bad = (patch: object) => JSON.stringify({ ...JSON.parse(valid), ...patch });
    assert.strictEqual(parseDisplayReport(bad({ displays: [] })), undefined);
    assert.strictEqual(parseDisplayReport(bad({ displays: [{ ...primary, width: 0 }] })), undefined);
    assert.strictEqual(parseDisplayReport(bad({ displays: [{ ...primary, x: "0; rm" }] })), undefined);
    assert.strictEqual(parseDisplayReport(bad({ displays: [{ ...primary, y: 1.5 }] })), undefined);
    assert.strictEqual(parseDisplayReport(bad({ window: { handle: "12", ownerPid: 4242, ...primary } })), undefined);
    assert.strictEqual(parseDisplayReport(bad({ window: { handle: 12, ownerPid: "Code", ...primary } })), undefined);
    assert.strictEqual(parseDisplayReport(bad({ window: { handle: 12, ...primary } })), undefined);
  });
});

describe("displayLayout.planDisplayMove", () => {
  const report = (window: object, displays = [primary, right, left]) => ({
    displays,
    window: { handle: 77, ownerPid: 4242, ...primary, ...window },
  });

  it("plans a windowed rectangle inside the neighbouring display", () => {
    const plan = planDisplayMove(report({}), "next", 4242);
    assert.ok("rect" in plan);
    assert.strictEqual(plan.handle, 77);
    assert.strictEqual(plan.index, 2);
    assert.deepStrictEqual(plan.rect, restingRect(right));
    assert.strictEqual(displayIndexOf(plan.displays, plan.rect), 2);
  });

  it("goes left with previous", () => {
    const plan = planDisplayMove(report({}), "previous", 4242);
    assert.ok("rect" in plan);
    assert.strictEqual(plan.index, 0);
  });

  it("reports the edge instead of wrapping", () => {
    assert.deepStrictEqual(planDisplayMove(report({ ...right }), "next", 4242), {
      status: "edge",
      index: 2,
      count: 3,
    });
  });

  it("reports a single display", () => {
    assert.deepStrictEqual(planDisplayMove(report({}, [primary]), "next", 4242), { status: "single" });
  });

  it("refuses a window owned by another process, such as a second VS Code", () => {
    const result = planDisplayMove(report({ ownerPid: 999 }), "next", 4242);
    assert.ok(!("rect" in result));
    assert.strictEqual(result.status, "failed");
  });

  it("refuses a VS Code window that is not full screen", () => {
    const maximized = { x: -9, y: -9, width: 2578, height: 1398 };
    const result = planDisplayMove(report(maximized), "next", 4242);
    assert.ok(!("rect" in result));
    assert.strictEqual(result.status, "failed");
  });
});

describe("displayLayout.confirmDisplayMove", () => {
  const plan = { handle: 77, displays: [left, primary, right], index: 2, rect: restingRect(right) };

  it("confirms a window that landed on the planned display", () => {
    const line = JSON.stringify({ ok: true, ...restingRect(right) });
    assert.deepStrictEqual(confirmDisplayMove(plan, line), { status: "moved", index: 2, count: 3 });
  });

  it("fails when the window stayed where it was", () => {
    const line = JSON.stringify({ ok: true, ...primary });
    assert.strictEqual(confirmDisplayMove(plan, line).status, "failed");
  });

  it("passes on the helper's reason, and survives silence or garbage", () => {
    const refused = confirmDisplayMove(plan, '{"ok":false,"error":"the VS Code window is no longer active"}');
    assert.deepStrictEqual(refused, { status: "failed", message: "the VS Code window is no longer active" });
    assert.strictEqual(confirmDisplayMove(plan, undefined).status, "failed");
    assert.strictEqual(confirmDisplayMove(plan, "}{").status, "failed");
  });
});

describe("displayLayout.describeDisplayMove", () => {
  it("reports the new position one-based", () => {
    assert.strictEqual(describeDisplayMove({ status: "moved", index: 1, count: 3 }, "next", "win32"), "Display 2 of 3");
  });

  it("asks for full screen first when the viewer is docked", () => {
    assert.match(describeDisplayMove({ status: "windowed" }, "next", "win32"), /full screen first/);
  });

  it("names the blocked direction at an edge", () => {
    const edge = { status: "edge", index: 0, count: 2 } as const;
    assert.match(describeDisplayMove(edge, "previous", "win32"), /left/);
    assert.match(describeDisplayMove(edge, "next", "win32"), /right/);
  });

  it("gives a platform-specific hint when the helper is unavailable", () => {
    assert.match(describeDisplayMove({ status: "unavailable" }, "next", "win32"), /Win\+Shift/);
    assert.match(describeDisplayMove({ status: "unavailable" }, "next", "darwin"), /Mission Control/);
    assert.match(describeDisplayMove({ status: "unavailable" }, "next", "linux"), /Super\+Shift/);
  });
});
