import { ChildProcessWithoutNullStreams, spawn } from "child_process";
import * as path from "path";
import * as readline from "readline";
import {
  DisplayDirection,
  DisplayMovePlan,
  DisplayMoveResult,
  confirmDisplayMove,
  parseDisplayReport,
  planDisplayMove,
} from "./displayLayout";

// The first start compiles the helper's Win32 bindings, which can take seconds.
const START_TIMEOUT_MS = 10000;
const REPLY_TIMEOUT_MS = 3000;
const IDLE_STOP_MS = 120000;

/**
 * Moves the active VS Code window between displays. VS Code has no API for
 * window placement, so on Windows this drives resources/display-helper.ps1;
 * other platforms report "unavailable" and the viewer shows the OS shortcut.
 */
export class DisplayMover {
  private child: ChildProcessWithoutNullStreams | undefined;
  private waiting: ((line: string | undefined) => void)[] = [];
  private unavailable = process.platform !== "win32";
  private idleTimer: NodeJS.Timeout | undefined;
  // VS Code's windows belong to its main process, the parent of the extension host.
  private readonly ownerPid = process.ppid;

  constructor(
    private readonly helperScript: string,
    private readonly log: (message: string) => void
  ) {}

  /** Work out where the active window would go, without moving it. */
  async plan(direction: DisplayDirection): Promise<DisplayMovePlan | DisplayMoveResult> {
    if (!(await this.ensureStarted())) {
      return { status: "unavailable" };
    }
    const report = parseDisplayReport(await this.request("list"));
    if (!report) {
      return { status: "failed", message: "could not read the display layout" };
    }
    return planDisplayMove(report, direction, this.ownerPid);
  }

  /** Place the window on the planned display. It must not be full screen at this point. */
  async apply(plan: DisplayMovePlan): Promise<DisplayMoveResult> {
    const { handle, rect } = plan;
    const reply = await this.request(`move ${handle} ${rect.x} ${rect.y} ${rect.width} ${rect.height}`);
    return confirmDisplayMove(plan, reply);
  }

  dispose(): void {
    this.stop();
  }

  private async ensureStarted(): Promise<boolean> {
    if (this.unavailable) {
      return false;
    }
    if (this.child) {
      return true;
    }
    const exe = path.join(
      process.env.SystemRoot ?? "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe"
    );
    const child = spawn(
      exe,
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        this.helperScript,
        "-OwnerPid",
        String(this.ownerPid),
      ],
      { windowsHide: true }
    );
    this.child = child;
    readline.createInterface({ input: child.stdout }).on("line", (line) => this.waiting.shift()?.(line));
    child.stderr.on("data", (data: Buffer) => this.log(`Display helper: ${data.toString().trim().slice(0, 300)}`));
    // A write to a helper that already exited must not surface as an unhandled error.
    child.stdin.on("error", () => undefined);
    child.on("error", (err) => {
      this.log(`Display helper could not start: ${err.message}`);
      this.stop(child);
    });
    child.on("exit", () => this.stop(child));

    const ready = await this.nextLine(START_TIMEOUT_MS);
    if (!ready || !ready.includes('"ready":true')) {
      // Usually a script execution policy or a restricted PowerShell; do not retry this session.
      this.log("Display helper is unavailable on this machine; display moves are disabled.");
      this.unavailable = true;
      this.stop();
      return false;
    }
    return true;
  }

  private request(command: string): Promise<string | undefined> {
    const child = this.child;
    if (!child) {
      return Promise.resolve(undefined);
    }
    const reply = this.nextLine(REPLY_TIMEOUT_MS);
    child.stdin.write(`${command}\n`);
    this.stopWhenIdle();
    return reply;
  }

  private nextLine(timeoutMs: number): Promise<string | undefined> {
    return new Promise((resolve) => {
      const waiter = (line: string | undefined): void => {
        clearTimeout(timer);
        resolve(line);
      };
      // A late reply would answer the wrong request, so a timeout ends the helper.
      const timer = setTimeout(() => this.stop(), timeoutMs);
      this.waiting.push(waiter);
    });
  }

  private stopWhenIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => this.stop(), IDLE_STOP_MS);
    this.idleTimer.unref();
  }

  private stop(only?: ChildProcessWithoutNullStreams): void {
    if (only && only !== this.child) {
      return;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const child = this.child;
    this.child = undefined;
    child?.kill();
    const waiting = this.waiting;
    this.waiting = [];
    waiting.forEach((resolve) => resolve(undefined));
  }
}
