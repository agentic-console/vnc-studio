import * as path from "node:path";
import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  try {
    // The folder containing the extension manifest (package.json).
    const extensionDevelopmentPath = path.resolve(__dirname, "../../../");
    // The compiled integration test entry point.
    const extensionTestsPath = path.resolve(__dirname, "./index");
    await runTests({ extensionDevelopmentPath, extensionTestsPath });
  } catch (err) {
    console.error("Failed to run integration tests", err);
    process.exit(1);
  }
}

void main();
