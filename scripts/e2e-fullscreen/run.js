// End-to-end check of full screen. Build first (npm run compile), then:
//   node scripts/e2e-fullscreen/run.js
// Set VSCODE_EXE to an installed VS Code, or E2E_VSCODE_VERSION (for example
// 1.100.0) to download that release. Set E2E_SHOTS to keep the screenshots.
// A second VS Code window opens for about a minute and goes full screen.
const path = require("path");
const os = require("os");
const fs = require("fs");
const net = require("net");
const { runTests } = require("@vscode/test-electron");

const root = path.join(__dirname, "..", "..");

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vncstudio-e2e-"));
  const out = process.env.E2E_OUT || path.join(tmp, "result.json");
  const shots = process.env.E2E_SHOTS || path.join(tmp, "shots");
  fs.mkdirSync(shots, { recursive: true });
  // The launcher does not quote paths on Windows, so run from a space-free copy
  // holding only what a packaged extension would contain.
  const ext = path.join(tmp, "ext");
  for (const item of ["package.json", "dist", "media", "resources"]) {
    fs.cpSync(path.join(root, item), path.join(ext, item), { recursive: true });
  }
  const suite = path.join(tmp, "suite");
  fs.cpSync(__dirname, suite, { recursive: true });
  fs.cpSync(path.join(root, "node_modules", "ws"), path.join(suite, "node_modules", "ws"), { recursive: true });
  const lister = path.join(tmp, "list-windows.ps1");
  fs.copyFileSync(path.join(root, "scripts", "spike-fullscreen", "move-window.ps1"), lister);
  const cdpPort = await freePort();

  // Fictional hosts, so the run never reads or shows the developer's own SSH config.
  const sshConfig = path.join(tmp, "ssh_config");
  fs.writeFileSync(
    sshConfig,
    [
      "# VncStudio-Group: Build",
      "Host build-farm",
      "  HostName 198.51.100.24",
      "  User alex",
      "",
      "# VncStudio-Group: Build",
      "Host render-node-03",
      "  HostName 203.0.113.17",
      "  User alex",
      "",
      "# VncStudio-Group: Design",
      "Host design-lab",
      "  HostName design-lab.example.com",
      "  User alex",
      "  ProxyJump bastion.example.com",
      "",
      "Host qa-desktop",
      "  HostName 192.0.2.57",
      "  User alex",
      "  LocalForward 5901 localhost:5901",
      "",
    ].join("\n")
  );
  fs.mkdirSync(path.join(tmp, "user", "User"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, "user", "User", "settings.json"),
    JSON.stringify({
      "vncStudio.sshConfigPath": sshConfig,
      "workbench.startupEditor": "none",
      "workbench.secondarySideBar.defaultVisibility": "hidden",
      "update.mode": "none",
    })
  );

  await runTests({
    vscodeExecutablePath: process.env.VSCODE_EXE || undefined,
    version: process.env.VSCODE_EXE ? undefined : process.env.E2E_VSCODE_VERSION || undefined,
    extensionDevelopmentPath: ext,
    extensionTestsPath: path.join(suite, "suite.js"),
    launchArgs: [
      `--user-data-dir=${path.join(tmp, "user")}`,
      `--extensions-dir=${path.join(tmp, "extensions")}`,
      `--remote-debugging-port=${cdpPort}`,
      "--disable-extensions",
      "--skip-welcome",
      "--skip-release-notes",
      "--disable-workspace-trust",
    ],
    extensionTestsEnv: { E2E_OUT: out, E2E_LISTER: lister, E2E_CDP_PORT: String(cdpPort), E2E_SHOTS: shots },
  });

  const report = JSON.parse(fs.readFileSync(out, "utf8"));
  console.log(`VS Code ${report.version} on ${report.platform}`);
  for (const c of report.checks) {
    console.log(`${c.pass ? "PASS" : "FAIL"}  ${c.name}${c.detail ? `  (${c.detail})` : ""}`);
  }
  for (const note of report.notes || []) {
    console.log(`NOTE  ${note}`);
  }
  console.log(`screenshots: ${shots}`);
  process.exit(report.checks.every((c) => c.pass) ? 0 : 1);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
