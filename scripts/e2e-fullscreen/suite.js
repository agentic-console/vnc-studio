// End-to-end check of full screen against a fake VNC server, run inside a
// throwaway VS Code instance. Writes a JSON report to E2E_OUT.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { startFakeVnc } = require("./fakeVnc");
const { runRealInput } = require("./realInput");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) {
      return Date.now() - started;
    }
    await sleep(50);
  }
  return -1;
}

function powershell(script, args) {
  const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return execFileSync(exe, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, ...args], {
    encoding: "utf8",
    windowsHide: true,
  }).trim();
}

// Rectangles of this VS Code instance's visible windows (Windows only).
function windowRects() {
  if (process.platform !== "win32" || !process.env.E2E_LISTER) {
    return undefined;
  }
  return powershell(process.env.E2E_LISTER, ["-OwnerPid", String(process.ppid)]);
}

// A person pressing a shortcut has VS Code in front, and VS Code applies full
// screen to its focused window. Put this instance in front so the run matches.
function bringToFront(args) {
  if (process.platform !== "win32") {
    return undefined;
  }
  const out = powershell(path.join(__dirname, "foreground.ps1"), args);
  return { previous: (/previous=(\d+)/.exec(out) || [])[1], activated: /activated=True/.test(out) };
}

exports.run = async function () {
  const report = { version: vscode.version, platform: process.platform, checks: [], notes: [] };
  const check = (name, pass, detail) => report.checks.push({ name, pass: !!pass, detail });
  const note = (text) => report.notes.push(text);
  const vnc = await startFakeVnc();
  const groups = () => vscode.window.tabGroups.all.length;
  const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs.map((t) => t.label));
  // The password box accepts an empty value; the fake server takes any password.
  const connect = async () => {
    void vscode.commands.executeCommand("vncStudio.connectFromRecent", { host: "127.0.0.1", port: vnc.port });
    await sleep(1500);
    await vscode.commands.executeCommand("workbench.action.acceptSelectedQuickOpenItem");
  };
  let front;

  try {
    front = bringToFront(["-OwnerPid", String(process.ppid)]);
    if (front) {
      note(`test window brought to the front: ${front.activated}`);
    }
    const ext = vscode.extensions.getExtension("agentic-console.vnc-studio");
    await ext.activate();
    const commands = await vscode.commands.getCommands(true);
    const contributed = ext.packageJSON.contributes.commands.map((c) => c.command);
    const missing = contributed.filter((c) => !commands.includes(c));
    check("every contributed command is registered", missing.length === 0, missing.join(", "));

    await connect();
    const first = await until(() => vnc.stats.framesServed >= 1, 20000);
    check("connects and draws the remote desktop", first >= 0, `${first} ms, tabs: ${tabs().join(" | ")}`);
    const mainOnly = windowRects();

    const before = vnc.stats.connections;
    await vscode.commands.executeCommand("vncStudio.toggleFullScreen");
    const resumed = await until(() => vnc.stats.connections > before && vnc.stats.framesServed >= 2, 20000);
    check("full screen: session resumes without a prompt", resumed >= 0, `${resumed} ms after the command returned`);
    await sleep(1500);
    check("full screen: viewer is in its own window", groups() === 2, `editor groups: ${groups()}`);
    check("full screen: one live connection, no leftovers", vnc.stats.open === 1, `open: ${vnc.stats.open}`);
    const inFullScreen = windowRects();
    report.windows = { mainOnly, inFullScreen };
    if (mainOnly && inFullScreen) {
      const mainRect = mainOnly.replace("windows=", "");
      check("full screen: the main window is left as it was", inFullScreen.includes(mainRect), inFullScreen);
    }

    // No second display or foreground focus is guaranteed here, so this only
    // checks that a move request leaves the session and full screen untouched.
    const connectionsBeforeMove = vnc.stats.connections;
    await vscode.commands.executeCommand("vncStudio.moveToNextDisplay");
    await sleep(1500);
    check("display move request keeps the session", vnc.stats.connections === connectionsBeforeMove && vnc.stats.open === 1,
      `connections: ${vnc.stats.connections}, open: ${vnc.stats.open}`);
    report.windows.afterMoveRequest = windowRects();

    // Ignored: a second toggle inside the cooldown must not bounce the viewer.
    const beforeExit = vnc.stats.connections;
    const frames = vnc.stats.framesServed;
    void vscode.commands.executeCommand("vncStudio.toggleFullScreen");
    await vscode.commands.executeCommand("vncStudio.toggleFullScreen");
    const back = await until(() => vnc.stats.connections > beforeExit && vnc.stats.framesServed > frames, 20000);
    check("exit: session resumes in the editor", back >= 0, `${back} ms`);
    await sleep(1500);
    check("exit: floating window is gone", groups() === 1, `editor groups: ${groups()}`);
    check("exit: double request did not re-enter", vnc.stats.connections === beforeExit + 1,
      `connections since exit: ${vnc.stats.connections - beforeExit}`);
    report.windows.afterExit = windowRects();
    note(`windows: ${JSON.stringify(report.windows)}`);

    try {
      await runRealInput({ vscode, vnc, check, note, until, sleep, groups, connect, windowRects, mainOnly });
    } catch (err) {
      check("real input checks ran to completion", false, String(err && err.stack ? err.stack : err));
    }

    await vscode.commands.executeCommand("vncStudio.disconnect");
    const closed = await until(() => vnc.stats.open === 0, 8000);
    check("disconnect closes the connection", closed >= 0, `${closed} ms`);
    await sleep(2500);
    check("no automatic reconnect after disconnect", vnc.stats.open === 0, `open: ${vnc.stats.open}`);
    report.stats = { connections: vnc.stats.connections, framesServed: vnc.stats.framesServed };
  } catch (err) {
    check("suite ran to completion", false, String(err && err.stack ? err.stack : err));
  } finally {
    vnc.close();
    if (front && front.previous) {
      try {
        bringToFront(["-Restore", front.previous]);
      } catch {
        // The window that had focus before is gone.
      }
    }
    fs.writeFileSync(process.env.E2E_OUT, JSON.stringify(report, null, 1));
  }
};
