// Usage: node scripts/spike-fullscreen/run.js
// Set VSCODE_EXE to an installed VS Code to avoid downloading one.
const path = require("path");
const os = require("os");
const fs = require("fs");
const { runTests } = require("@vscode/test-electron");

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vncstudio-spike-"));
  const out = process.env.SPIKE_OUT || path.join(tmp, "result.json");
  // The launcher does not quote paths on Windows, so run from a space-free copy.
  const ext = path.join(tmp, "spike");
  fs.mkdirSync(ext);
  for (const f of ["package.json", "extension.js", "suite.js"]) {
    fs.copyFileSync(path.join(__dirname, f), path.join(ext, f));
  }
  await runTests({
    vscodeExecutablePath: process.env.VSCODE_EXE || undefined,
    extensionDevelopmentPath: ext,
    extensionTestsPath: path.join(ext, "suite.js"),
    launchArgs: [
      `--user-data-dir=${path.join(tmp, "user")}`,
      `--extensions-dir=${path.join(tmp, "ext")}`,
      "--disable-extensions",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-workspace-trust",
    ],
    extensionTestsEnv: {
      SPIKE_OUT: out,
      SPIKE_HELPER: path.join(__dirname, "..", "..", "resources", "display-helper.ps1"),
      SPIKE_MOVER: path.join(__dirname, "move-window.ps1"),
    },
  });
  console.log(fs.readFileSync(out, "utf8"));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
