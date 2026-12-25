import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runTests } from "@vscode/test-electron";

// The launcher passes arguments through a shell on Windows without quoting them.
function shellArg(value: string): string {
  return process.platform === "win32" && /\s/.test(value) ? `"${value}"` : value;
}

async function main(): Promise<void> {
  try {
    // The folder containing the extension manifest (package.json).
    const extensionDevelopmentPath = path.resolve(__dirname, "../../../");
    // The compiled integration test entry point.
    const extensionTestsPath = path.resolve(__dirname, "./index");
    // A throwaway profile, so the run never touches the developer's own settings.
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "vncstudio-it-"));
    await runTests({
      vscodeExecutablePath: process.env.VSCODE_EXE || undefined,
      extensionDevelopmentPath: shellArg(extensionDevelopmentPath),
      extensionTestsPath: shellArg(extensionTestsPath),
      launchArgs: [
        `--user-data-dir=${path.join(profile, "user")}`,
        `--extensions-dir=${path.join(profile, "extensions")}`,
        "--disable-extensions",
        "--disable-workspace-trust",
      ],
    });
  } catch (err) {
    console.error("Failed to run integration tests", err);
    process.exit(1);
  }
}

void main();
