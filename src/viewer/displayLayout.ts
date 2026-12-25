export interface DisplayRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayReport {
  displays: DisplayRect[];
  window: DisplayRect & { handle: number; ownerPid: number };
}

export type DisplayDirection = "next" | "previous";

export type DisplayMoveResult =
  | { status: "moved"; index: number; count: number }
  | { status: "edge"; index: number; count: number }
  | { status: "single" }
  | { status: "windowed" }
  | { status: "unavailable" }
  | { status: "failed"; message: string };

export interface DisplayMovePlan {
  handle: number;
  /** Displays in order, so the result can be checked after the move. */
  displays: DisplayRect[];
  index: number;
  rect: DisplayRect;
}

/** Left to right, then top to bottom, so every display is reachable in sequence. */
export function orderDisplays(displays: readonly DisplayRect[]): DisplayRect[] {
  return [...displays].sort((a, b) => a.x - b.x || a.y - b.y);
}

function overlapArea(a: DisplayRect, b: DisplayRect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function centerDistance(a: DisplayRect, b: DisplayRect): number {
  const dx = a.x + a.width / 2 - (b.x + b.width / 2);
  const dy = a.y + a.height / 2 - (b.y + b.height / 2);
  return dx * dx + dy * dy;
}

/** Index of the display holding most of the window, or the nearest one when it overlaps none. */
export function displayIndexOf(displays: readonly DisplayRect[], window: DisplayRect): number {
  let best = 0;
  let bestArea = -1;
  let bestDistance = Infinity;
  displays.forEach((display, index) => {
    const area = overlapArea(display, window);
    const distance = centerDistance(display, window);
    if (area > bestArea || (area === bestArea && distance < bestDistance)) {
      best = index;
      bestArea = area;
      bestDistance = distance;
    }
  });
  return best;
}

/** The neighbouring index, or undefined at either end (no wrap-around). */
export function adjacentIndex(count: number, current: number, direction: DisplayDirection): number | undefined {
  const target = direction === "next" ? current + 1 : current - 1;
  return target >= 0 && target < count ? target : undefined;
}

function toRect(value: unknown): DisplayRect | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { x, y, width, height } = value as Record<string, unknown>;
  const ok =
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    Number.isInteger(width) &&
    Number.isInteger(height) &&
    (width as number) > 0 &&
    (height as number) > 0;
  return ok ? { x: x as number, y: y as number, width: width as number, height: height as number } : undefined;
}

/** Validate the helper's reply to "list"; anything malformed yields undefined. */
export function parseDisplayReport(line: string | undefined): DisplayReport | undefined {
  if (!line) {
    return undefined;
  }
  let data: unknown;
  try {
    data = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof data !== "object" || data === null) {
    return undefined;
  }
  const { ok, displays, window } = data as Record<string, unknown>;
  if (ok !== true || !Array.isArray(displays) || displays.length === 0) {
    return undefined;
  }
  const rects = displays.map(toRect);
  const windowRect = toRect(window);
  const { handle, ownerPid } = (window ?? {}) as Record<string, unknown>;
  if (rects.some((r) => !r) || !windowRect || !Number.isSafeInteger(handle) || !Number.isSafeInteger(ownerPid)) {
    return undefined;
  }
  return {
    displays: rects as DisplayRect[],
    window: { ...windowRect, handle: handle as number, ownerPid: ownerPid as number },
  };
}

/** A windowed rectangle well inside a display; full screen is re-applied once the window is there. */
export function restingRect(display: DisplayRect): DisplayRect {
  const width = Math.round(display.width * 0.8);
  const height = Math.round(display.height * 0.8);
  return {
    x: display.x + Math.round((display.width - width) / 2),
    y: display.y + Math.round((display.height - height) / 2),
    width,
    height,
  };
}

/** Decide where the active window goes, or why it stays. `ownerPid` is the process that owns this VS Code's windows. */
export function planDisplayMove(
  report: DisplayReport,
  direction: DisplayDirection,
  ownerPid: number
): DisplayMovePlan | DisplayMoveResult {
  if (report.window.ownerPid !== ownerPid) {
    return { status: "failed", message: "the viewer window is not the active window" };
  }
  if (report.displays.length < 2) {
    return { status: "single" };
  }
  const displays = orderDisplays(report.displays);
  // A full screen window covers its display exactly; anything else is some other VS Code window.
  const window = report.window;
  const current = displays.findIndex(
    (d) => d.x === window.x && d.y === window.y && d.width === window.width && d.height === window.height
  );
  if (current < 0) {
    return { status: "failed", message: "the full screen viewer is not the active window" };
  }
  const index = adjacentIndex(displays.length, current, direction);
  if (index === undefined) {
    return { status: "edge", index: current, count: displays.length };
  }
  return { handle: report.window.handle, displays, index, rect: restingRect(displays[index]) };
}

/** Check the helper's reply to "move" against the plan. */
export function confirmDisplayMove(plan: DisplayMovePlan, line: string | undefined): DisplayMoveResult {
  let data: unknown;
  try {
    data = line ? JSON.parse(line) : undefined;
  } catch {
    data = undefined;
  }
  const reply = (data ?? {}) as Record<string, unknown>;
  const rect = reply.ok === true ? toRect(reply) : undefined;
  if (!rect) {
    const reason = typeof reply.error === "string" && reply.error ? reply.error : "no reply from the display helper";
    return { status: "failed", message: reason };
  }
  if (displayIndexOf(plan.displays, rect) !== plan.index) {
    return { status: "failed", message: "the window did not reach the other display" };
  }
  return { status: "moved", index: plan.index, count: plan.displays.length };
}

/** The short message shown in the viewer after a display move attempt. */
export function describeDisplayMove(
  result: DisplayMoveResult,
  direction: DisplayDirection,
  platform: NodeJS.Platform
): string {
  switch (result.status) {
    case "moved":
      return `Display ${result.index + 1} of ${result.count}`;
    case "edge":
      return direction === "next" ? "No display further right" : "No display further left";
    case "single":
      return "Only one display is connected";
    case "windowed":
      return "Enter full screen first, then move between displays";
    case "failed":
      return `Could not move to another display: ${result.message}`;
    case "unavailable":
      if (platform === "win32") {
        return "Display move is unavailable here. Use Win+Shift+Left or Win+Shift+Right instead.";
      }
      if (platform === "darwin") {
        return "Display move is not available on macOS yet. In Mission Control, drag this full screen window to the other display.";
      }
      return "Display move is not available on Linux yet. Use your desktop shortcut, usually Super+Shift+Left or Super+Shift+Right.";
  }
}
