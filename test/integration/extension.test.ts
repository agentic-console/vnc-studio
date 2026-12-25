import * as assert from "node:assert";
import * as vscode from "vscode";

describe("VNC Studio extension", () => {
  it("activates and registers all commands", async () => {
    const ext = vscode.extensions.getExtension("agentic-console.vnc-studio");
    assert.ok(ext, "extension should be discoverable");
    await ext!.activate();

    const commands = await vscode.commands.getCommands(true);
    const expected = [
      "vncStudio.connect",
      "vncStudio.addConnection",
      "vncStudio.connectProfile",
      "vncStudio.editConnection",
      "vncStudio.renameConnection",
      "vncStudio.duplicateConnection",
      "vncStudio.deleteConnection",
      "vncStudio.togglePin",
      "vncStudio.forgetPassword",
      "vncStudio.connectRecent",
      "vncStudio.saveRecentAsProfile",
      "vncStudio.removeRecent",
      "vncStudio.disconnect",
      "vncStudio.disconnectAll",
      "vncStudio.switchSession",
      "vncStudio.toggleFullScreen",
      "vncStudio.moveToNextDisplay",
      "vncStudio.moveToPreviousDisplay",
      "vncStudio.doctor",
      "vncStudio.showLogs",
      "vncStudio.connectFromRecent",
      "vncStudio.clearRecents",
      "vncStudio.connectSshHost",
      "vncStudio.sshConnectHost",
      "vncStudio.sshConnectTerminal",
      "vncStudio.refreshSshHosts",
      "vncStudio.openSshConfig",
    ];
    for (const cmd of expected) {
      assert.ok(commands.includes(cmd), `command ${cmd} should be registered`);
    }
  });

  it("contributes the connections view", () => {
    const ext = vscode.extensions.getExtension("agentic-console.vnc-studio");
    assert.ok(ext);
    const views = ext!.packageJSON.contributes.views.vncStudio;
    assert.ok(Array.isArray(views) && views.some((v: any) => v.id === "vncStudio.sidebar"));
  });
});
