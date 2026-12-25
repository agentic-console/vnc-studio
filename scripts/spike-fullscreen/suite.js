// Measures what happens to a webview panel when it is moved to a floating
// window and that window is made full screen. Writes a JSON trace to SPIKE_OUT.
const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawn, execFileSync } = require("child_process");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Minimal client for resources/display-helper.ps1: one reply line per command.
function startHelper(script) {
  const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const child = spawn(
    exe,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-OwnerPid", String(process.ppid)],
    { windowsHide: true }
  );
  const waiting = [];
  readline.createInterface({ input: child.stdout }).on("line", (line) => waiting.shift()?.(line));
  const next = () => new Promise((resolve) => waiting.push(resolve));
  return {
    ready: next(),
    send: (cmd) => {
      const reply = next();
      child.stdin.write(cmd + "\n");
      return reply;
    },
    stop: () => child.kill(),
  };
}

exports.run = async function () {
  const trace = { version: vscode.version, platform: process.platform, steps: [] };
  let readyCount = 0;
  let size = null;

  const panel = vscode.window.createWebviewPanel("spike.viewer", "Spike", vscode.ViewColumn.Active, {
    enableScripts: true,
    retainContextWhenHidden: true,
  });
  panel.webview.onDidReceiveMessage((m) => {
    if (m.type === "ready") {
      readyCount++;
    } else if (m.type === "size") {
      size = m;
    }
  });
  panel.webview.html = `<!DOCTYPE html><html><body style="margin:0;background:#024"><script>
    const api = acquireVsCodeApi();
    const id = Math.random().toString(36).slice(2);
    function send() {
      api.postMessage({ type: "size", id, iw: innerWidth, ih: innerHeight, sw: screen.width, sh: screen.height,
        aw: screen.availWidth, ah: screen.availHeight, dpr: devicePixelRatio, fse: document.fullscreenEnabled });
    }
    addEventListener("resize", send);
    setInterval(send, 200);
    api.postMessage({ type: "ready", id });
  </script></body></html>`;

  const step = async (label, action) => {
    let error;
    try {
      if (action) {
        await action();
      }
    } catch (e) {
      error = String(e && e.message ? e.message : e);
    }
    await sleep(1800);
    trace.steps.push({
      label,
      error,
      readyCount,
      size,
      viewColumn: panel.viewColumn,
      active: panel.active,
      visible: panel.visible,
      windowFocused: vscode.window.state.focused,
      groups: vscode.window.tabGroups.all.map((g) => ({
        col: g.viewColumn,
        active: g.isActive,
        tabs: g.tabs.map((t) => t.label),
      })),
    });
  };
  const run = (id) => () => vscode.commands.executeCommand(id);

  try {
    await step("initial");
    await step("moveEditorToNewWindow", run("workbench.action.moveEditorToNewWindow"));
    await step("enableCompactAuxiliaryWindow", run("workbench.action.enableCompactAuxiliaryWindow"));
    await step("toggleFullScreen on", run("workbench.action.toggleFullScreen"));
    await step("toggleFullScreen off", run("workbench.action.toggleFullScreen"));
    await step("disableCompactAuxiliaryWindow", run("workbench.action.disableCompactAuxiliaryWindow"));
    await step("reveal(ViewColumn.One)", async () => panel.reveal(vscode.ViewColumn.One));
    await step("moveEditorToFirstGroup", run("workbench.action.moveEditorToFirstGroup"));

    await step("B move", run("workbench.action.moveEditorToNewWindow"));
    await step("B full screen without compact", run("workbench.action.toggleFullScreen"));
    await step("B zen on", run("workbench.action.toggleZenMode"));
    await step("B zen off", run("workbench.action.toggleZenMode"));
    await step("B reveal while full screen", async () => panel.reveal(vscode.ViewColumn.One));
    await step("C move again", run("workbench.action.moveEditorToNewWindow"));
    await step("C reveal", async () => panel.reveal(vscode.ViewColumn.One));

    await step("D titlebar windowed", () =>
      vscode.workspace
        .getConfiguration("window")
        .update("customTitleBarVisibility", "windowed", vscode.ConfigurationTarget.Global)
    );
    await step("D move", run("workbench.action.moveEditorToNewWindow"));
    await step("D compact", run("workbench.action.enableCompactAuxiliaryWindow"));
    await step("D full screen", run("workbench.action.toggleFullScreen"));
    await step("D reveal", async () => panel.reveal(vscode.ViewColumn.One));

    const titleBar = (value) => () =>
      vscode.workspace
        .getConfiguration("window")
        .update("customTitleBarVisibility", value, vscode.ConfigurationTarget.Global);
    await step("E titlebar auto", titleBar("auto"));
    await step("E move", run("workbench.action.moveEditorToNewWindow"));
    await step("E compact", run("workbench.action.enableCompactAuxiliaryWindow"));
    await step("E full screen", run("workbench.action.toggleFullScreen"));
    await step("E titlebar windowed while full screen", titleBar("windowed"));
    await step("E reveal", async () => panel.reveal(vscode.ViewColumn.One));

    if (process.platform === "win32" && process.env.SPIKE_HELPER) {
      await step("F titlebar auto", titleBar("auto"));
      await step("F move", run("workbench.action.moveEditorToNewWindow"));
      await step("F compact", run("workbench.action.enableCompactAuxiliaryWindow"));
      await step("F full screen", run("workbench.action.toggleFullScreen"));
      const helper = startHelper(process.env.SPIKE_HELPER);
      trace.helper = [await helper.ready];
      const list = await helper.send("list");
      trace.helper.push(list);
      helper.stop();
      const d = JSON.parse(list).displays[0];
      const mover = (extra) => {
        const exe = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
        const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", process.env.SPIKE_MOVER,
          "-OwnerPid", String(process.ppid), ...extra];
        const out = execFileSync(exe, args, { encoding: "utf8", windowsHide: true }).trim();
        trace.helper.push(out);
        return out;
      };
      const moveWindow = (skip, x, y, w, h) => async () =>
        mover(["-Skip", skip, "-X", String(x), "-Y", String(y), "-W", String(w), "-H", String(h)]);
      await step("F reveal home", async () => panel.reveal(vscode.ViewColumn.One));
      const main = mover([]).replace(/^windows=/, "").trim();
      await step("G move", run("workbench.action.moveEditorToNewWindow"));
      await step("G compact", run("workbench.action.enableCompactAuxiliaryWindow"));
      await step("G full screen", run("workbench.action.toggleFullScreen"));
      await step("G pinned while full screen", moveWindow(main, d.x + 200, d.y + 150, 1000, 700));
      await step("G leave full screen", run("workbench.action.toggleFullScreen"));
      await step("G move windowed", moveWindow(main, d.x + 300, d.y + 200, 900, 600));
      await step("G full screen again", run("workbench.action.toggleFullScreen"));
      await step("G reveal", async () => panel.reveal(vscode.ViewColumn.One));
    }
  } finally {
    fs.writeFileSync(process.env.SPIKE_OUT, JSON.stringify(trace, null, 1));
    panel.dispose();
  }
};
