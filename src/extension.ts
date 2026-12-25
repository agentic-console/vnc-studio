import * as vscode from "vscode";
import { logger } from "./log/logger";
import { ProfileStore, ConnectionProfile, RecentConnection } from "./connection/profileStore";
import {
  createProfileDialog,
  editProfileDialog,
  renameProfileDialog,
  deleteProfileDialog,
} from "./connection/connectionDialogs";
import { ConnectionManager, ConnectionInput } from "./connection/connectionManager";
import { probe, formatProbeReport, checkNodeRuntime } from "./diagnostics/doctor";
import { resolveNodePath } from "./proxy/proxyHostClient";
import { TunnelManager } from "./ssh/tunnelManager";
import { AskpassServer } from "./ssh/askpassServer";
import { SidebarViewProvider } from "./sidebar/sidebarView";
import { SshConfigEditorPanel } from "./ssh/sshConfigEditorPanel";
import { SshSecretStore } from "./ssh/sshSecretStore";
import { loadSshConfig, tunnelHosts, realHosts, defaultSshConfigPath, SshHostEntry } from "./ssh/sshConfig";
import { isTargetHostPrompt } from "./ssh/passwordPolicy";

/** Lightweight node-shaped arguments passed by the sidebar and command menus. */
type ProfileArg = { profile?: ConnectionProfile };
type RecentArg = { recent?: RecentConnection };
type EntryArg = { entry?: SshHostEntry };

const SSH_PINS_KEY = "vncStudio.sshPins";

let connectionManager: ConnectionManager | undefined;
let tunnelManager: TunnelManager | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const channel = vscode.window.createOutputChannel("VNC Studio");
  logger.initialize(channel);
  logger.info("VNC Studio activated");

  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.text = "$(vm) VNC: idle";
  statusBar.command = "vncStudio.connect";
  statusBar.tooltip = "VNC Studio: click to connect";
  statusBar.show();

  const store = new ProfileStore(context);
  const tunnels = new TunnelManager((msg) => logger.info(msg));
  tunnelManager = tunnels;

  // Password-first SSH auth bridge: answers ssh password/passphrase/host-key
  // prompts through the UI. Started in the background; the launcher script is
  // written before the first connect is likely to need it.
  const askpassStorage = vscode.Uri.joinPath(context.globalStorageUri, "askpass");
  const askpassScript = vscode.Uri.joinPath(context.extensionUri, "dist", "askpass.js");
  const askpass = new AskpassServer(askpassStorage, askpassScript, (msg) => logger.info(msg));
  void askpass.start().catch((err) => {
    logger.error(`Could not start the SSH askpass bridge: ${err instanceof Error ? err.message : String(err)}`);
  });

  // Optional SSH passwords kept in the OS keychain (never in the config file).
  // The askpass bridge consults these to answer prompts unattended, matching the
  // specific hop ssh asks about, or the target host alias.
  const sshSecrets = new SshSecretStore(context);
  askpass.setSecretLookup(async ({ alias, host }) => {
    // A ProxyJump/bastion password is keyed by hostname; try it first when ssh
    // names a host in the prompt.
    if (host) {
      const hop = await sshSecrets.getHopPassword(host);
      if (hop !== undefined) {
        return hop;
      }
    }
    if (alias) {
      // Only answer with the target's stored password when the prompt is for the
      // target itself (matched by alias or its HostName). Never feed the target
      // password to a jump host it does not belong to.
      const entry = [...sshConnectHosts, ...sshHosts].find((h) => h.alias === alias);
      if (isTargetHostPrompt(host, alias, entry?.hostName)) {
        return sshSecrets.getHostPassword(alias);
      }
    }
    return undefined;
  });

  const manager = new ConnectionManager(context, store, statusBar, tunnels, askpass, sshSecrets);
  connectionManager = manager;

  const sshChannel = vscode.window.createOutputChannel("VNC Studio SSH");

  let sshHosts: SshHostEntry[] = [];
  let sshConnectHosts: SshHostEntry[] = [];

  const getPinnedSsh = (): ReadonlySet<string> =>
    new Set(context.globalState.get<string[]>(SSH_PINS_KEY, []));

  // Single unified sidebar (replaces the former three tree views). It is
  // presentation only; every action runs an existing command.
  const sidebar = new SidebarViewProvider(context.extensionUri, store, {
    getSshConnectHosts: () => sshConnectHosts,
    getTunnelHosts: () => sshHosts,
    getSshStatus: (alias) => manager.getSshConnectStatus(alias),
    getTunnelStatus: (alias) => tunnels.getStatus(alias),
    getPinnedSsh,
  });
  store.onDidChange(() => sidebar.refresh());
  manager.onSshStatusChange(() => sidebar.refresh());
  tunnels.onDidChangeStatus(() => sidebar.refresh());

  const reloadSshHosts = async (): Promise<void> => {
    const cfgPath = vscode.workspace.getConfiguration("vncStudio").get<string>("sshConfigPath", "");
    try {
      const cfg = await loadSshConfig(cfgPath);
      sshHosts = tunnelHosts(cfg);
      sshConnectHosts = realHosts(cfg);
    } catch (err) {
      logger.error(`Could not read SSH config: ${err instanceof Error ? err.message : String(err)}`);
      sshHosts = [];
      sshConnectHosts = [];
    }
    sidebar.refresh();
  };
  void reloadSshHosts();

  const defaultPort = (): number =>
    vscode.workspace.getConfiguration("vncStudio").get<number>("defaultPort", 5900);

  context.subscriptions.push(
    channel,
    sshChannel,
    statusBar,
    manager,
    store,
    askpass,
    vscode.window.registerWebviewViewProvider(SidebarViewProvider.viewId, sidebar, {
      webviewOptions: { retainContextWhenHidden: true },
    }),

    // --- SSH connect (discover display) ----------------------------------
    vscode.commands.registerCommand("vncStudio.sshConnectHost", async (node?: EntryArg) => {
      const entry = node?.entry ?? (await pickSshConnectHost(sshConnectHosts));
      if (entry) {
        await manager.connectSshDiscovered(entry, sshChannel);
      }
    }),

    // Open a plain interactive SSH login terminal to the host (jump session).
    // This connects the SSH session only — it does not open a VNC viewer.
    vscode.commands.registerCommand("vncStudio.sshConnectTerminal", async (node?: EntryArg) => {
      const entry = node?.entry ?? (await pickSshConnectHost(sshConnectHosts));
      if (entry) {
        await manager.openSshTerminal(entry);
      }
    }),

    // Disconnect/terminate the session bound to an SSH Connect host.
    vscode.commands.registerCommand("vncStudio.sshDisconnectHost", async (node?: EntryArg) => {
      const entry = node?.entry ?? (await pickSshConnectHost(sshConnectHosts));
      if (entry) {
        await manager.disconnectSshAlias(entry.alias);
      }
    }),

    // Reconnect an interrupted SSH Connect host: tear down then connect again.
    vscode.commands.registerCommand("vncStudio.sshReconnectHost", async (node?: EntryArg) => {
      const entry = node?.entry ?? (await pickSshConnectHost(sshConnectHosts));
      if (entry) {
        await manager.disconnectSshAlias(entry.alias);
        await manager.connectSshDiscovered(entry, sshChannel);
      }
    }),

    // Pin/unpin an SSH host so it appears under the sidebar's Pinned group.
    vscode.commands.registerCommand("vncStudio.togglePinSshHost", async (node?: EntryArg) => {
      const entry = node?.entry ?? (await pickSshConnectHost(sshConnectHosts));
      if (!entry) {
        return;
      }
      const pins = new Set(context.globalState.get<string[]>(SSH_PINS_KEY, []));
      if (pins.has(entry.alias)) {
        pins.delete(entry.alias);
      } else {
        pins.add(entry.alias);
      }
      await context.globalState.update(SSH_PINS_KEY, [...pins]);
      sidebar.refresh();
    }),

    // --- SSH tunnels -----------------------------------------------------
    vscode.commands.registerCommand("vncStudio.connectSshHost", async (node?: EntryArg) => {
      const entry = node?.entry ?? (await pickSshHost(sshHosts));
      if (entry) {
        await manager.connectSshHost(entry, sshChannel);
      }
    }),
    vscode.commands.registerCommand("vncStudio.forgetSshVncPassword", async (node?: EntryArg) => {
      const entry = node?.entry ?? (await pickSshConnectHost(sshConnectHosts));
      if (!entry) {
        return;
      }
      await sshSecrets.setDisplayPassword(entry.alias, undefined);
      vscode.window.showInformationMessage(`Forgot the saved VNC password for "${entry.alias}".`);
    }),
    vscode.commands.registerCommand("vncStudio.refreshSshHosts", () => reloadSshHosts()),
    vscode.commands.registerCommand("vncStudio.editSshConfig", (node?: EntryArg) => {
      SshConfigEditorPanel.show(
        context,
        sshSecrets,
        () => void reloadSshHosts(),
        node?.entry?.alias,
        (alias) => tunnels.getActiveForward(alias)
      );
    }),
    vscode.commands.registerCommand("vncStudio.openSshConfig", async () => {
      const cfgPath = vscode.workspace.getConfiguration("vncStudio").get<string>("sshConfigPath", "");
      const target = cfgPath && cfgPath.trim() ? cfgPath.trim() : defaultSshConfigPath();
      try {
        const doc = await vscode.workspace.openTextDocument(target);
        await vscode.window.showTextDocument(doc);
      } catch {
        vscode.window.showWarningMessage(`VNC Studio: could not open SSH config at ${target}.`);
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("vncStudio.sshConfigPath")) {
        void reloadSshHosts();
      }
    }),

    // --- Connect ---------------------------------------------------------
    vscode.commands.registerCommand("vncStudio.connect", () => manager.connect()),
    vscode.commands.registerCommand("vncStudio.connectProfile", (node?: ProfileArg) => {
      if (node?.profile) {
        return manager.connectProfile(node.profile);
      }
      return pickProfileThenConnect(store, manager);
    }),
    vscode.commands.registerCommand("vncStudio.connectRecent", (node?: RecentArg) => {
      if (node?.recent) {
        return manager.connectRecent(node.recent);
      }
      return undefined;
    }),
    // Backwards-compatible alias for the older command id.
    vscode.commands.registerCommand(
      "vncStudio.connectFromRecent",
      (recent: ConnectionInput) => manager.connectRecent(recent)
    ),

    // --- Disconnect / sessions ------------------------------------------
    vscode.commands.registerCommand("vncStudio.disconnect", () => manager.disconnect()),
    vscode.commands.registerCommand("vncStudio.disconnectAll", () => manager.disconnectAll()),
    vscode.commands.registerCommand("vncStudio.switchSession", () => switchSession(manager)),

    // --- Full screen and displays ----------------------------------------
    vscode.commands.registerCommand("vncStudio.toggleFullScreen", () => manager.toggleFullScreen()),
    vscode.commands.registerCommand("vncStudio.moveToNextDisplay", () => manager.moveToDisplay("next")),
    vscode.commands.registerCommand("vncStudio.moveToPreviousDisplay", () => manager.moveToDisplay("previous")),

    // --- Profile CRUD ----------------------------------------------------
    vscode.commands.registerCommand("vncStudio.addConnection", async () => {
      const created = await createProfileDialog(store, defaultPort());
      if (created) {
        const connectNow = await vscode.window.showInformationMessage(
          `Saved connection "${created.name}".`,
          "Connect"
        );
        if (connectNow === "Connect") {
          await manager.connectProfile(created);
        }
      }
    }),
    vscode.commands.registerCommand("vncStudio.editConnection", async (node?: ProfileArg) => {
      const profile = node?.profile ?? (await pickProfile(store));
      if (profile) {
        await editProfileDialog(store, profile, defaultPort());
      }
    }),
    vscode.commands.registerCommand("vncStudio.renameConnection", async (node?: ProfileArg) => {
      const profile = node?.profile ?? (await pickProfile(store));
      if (profile) {
        await renameProfileDialog(store, profile);
      }
    }),
    vscode.commands.registerCommand("vncStudio.duplicateConnection", async (node?: ProfileArg) => {
      const profile = node?.profile ?? (await pickProfile(store));
      if (profile) {
        await store.duplicateProfile(profile.id);
      }
    }),
    vscode.commands.registerCommand("vncStudio.deleteConnection", async (node?: ProfileArg) => {
      const profile = node?.profile ?? (await pickProfile(store));
      if (profile) {
        await deleteProfileDialog(store, profile);
      }
    }),
    vscode.commands.registerCommand("vncStudio.togglePin", async (node?: ProfileArg) => {
      const profile = node?.profile ?? (await pickProfile(store));
      if (profile) {
        await store.togglePin(profile.id);
      }
    }),
    vscode.commands.registerCommand("vncStudio.forgetPassword", async (node?: ProfileArg) => {
      const profile = node?.profile ?? (await pickProfile(store));
      if (!profile) {
        return;
      }
      await store.forgetPassword(profile.id);
      if (profile.rememberPassword) {
        await store.updateProfile(profile.id, { rememberPassword: false });
      }
      vscode.window.showInformationMessage(`Forgot saved password for "${profile.name}".`);
    }),

    // --- Recents ---------------------------------------------------------
    vscode.commands.registerCommand("vncStudio.saveRecentAsProfile", async (node?: RecentArg) => {
      if (!node?.recent) {
        return;
      }
      await createProfileDialog(store, defaultPort(), {
        host: node.recent.host,
        port: node.recent.port,
        username: node.recent.username,
      });
    }),
    vscode.commands.registerCommand("vncStudio.removeRecent", async (node?: RecentArg) => {
      if (node?.recent) {
        await store.removeRecent(node.recent.host, node.recent.port);
      }
    }),
    vscode.commands.registerCommand("vncStudio.clearRecents", () => store.clearRecents()),
    vscode.commands.registerCommand("vncStudio.refreshConnections", () => {
      sidebar.refresh();
      void reloadSshHosts();
    }),

    // --- Diagnostics -----------------------------------------------------
    vscode.commands.registerCommand("vncStudio.doctor", () => runDoctor()),
    vscode.commands.registerCommand("vncStudio.showLogs", () => logger.show())
  );
}

async function pickProfile(store: ProfileStore) {
  const profiles = store.listProfiles();
  if (profiles.length === 0) {
    vscode.window.showInformationMessage("No saved connections yet. Use Add Connection first.");
    return undefined;
  }
  const pick = await vscode.window.showQuickPick(
    profiles.map((p) => ({ label: p.name, description: `${p.host}:${p.port}`, profile: p })),
    { title: "Select a connection", ignoreFocusOut: true }
  );
  return pick?.profile;
}

async function pickProfileThenConnect(store: ProfileStore, manager: ConnectionManager): Promise<void> {
  const profile = await pickProfile(store);
  if (profile) {
    await manager.connectProfile(profile);
  }
}

async function pickSshHost(hosts: SshHostEntry[]): Promise<SshHostEntry | undefined> {
  if (hosts.length === 0) {
    vscode.window.showInformationMessage(
      "No SSH tunnel hosts found in your SSH config (none declare a LocalForward)."
    );
    return undefined;
  }
  const pick = await vscode.window.showQuickPick(
    hosts.map((h) => {
      const fwd = h.localForwards[0];
      return {
        label: h.alias,
        description: fwd ? `:${fwd.bindPort} -> ${fwd.remoteHost}:${fwd.remotePort}` : undefined,
        entry: h,
      };
    }),
    { title: "Select an SSH tunnel host", ignoreFocusOut: true }
  );
  return pick?.entry;
}

async function pickSshConnectHost(hosts: SshHostEntry[]): Promise<SshHostEntry | undefined> {
  if (hosts.length === 0) {
    vscode.window.showInformationMessage("No SSH hosts found in your SSH config.");
    return undefined;
  }
  const pick = await vscode.window.showQuickPick(
    hosts.map((h) => ({
      label: h.alias,
      description: h.proxyJump ? `${h.hostName ?? h.alias} (via jump)` : h.hostName ?? h.alias,
      entry: h,
    })),
    { title: "Select a host to connect over SSH", ignoreFocusOut: true }
  );
  return pick?.entry;
}

async function switchSession(manager: ConnectionManager): Promise<void> {
  const sessions = manager.listSessions();
  if (sessions.length === 0) {
    vscode.window.showInformationMessage("No active VNC sessions.");
    return;
  }
  if (sessions.length === 1) {
    manager.revealSession(sessions[0].id);
    return;
  }
  const pick = await vscode.window.showQuickPick(
    sessions.map((s) => ({
      label: s.label,
      description: `${s.host}:${s.port} - ${s.status}`,
      id: s.id,
    })),
    { title: "Switch VNC session", ignoreFocusOut: true }
  );
  if (pick) {
    manager.revealSession(pick.id);
  }
}

async function runDoctor(): Promise<void> {
  const config = vscode.workspace.getConfiguration("vncStudio");
  const defaultPort = config.get<number>("defaultPort", 5900);
  const timeout = config.get<number>("connectTimeoutMs", 15000);

  // Report the system Node runtime; only anonymous VeNCrypt TLS depends on it.
  const node = await checkNodeRuntime(resolveNodePath());
  logger.info("\n" + node.report);
  if (!node.ok) {
    logger.show();
    vscode.window.showWarningMessage(
      "VNC Studio Doctor: a system Node.js runtime with OpenSSL was not found. Plain, SSH-tunneled and X509 connections use VS Code's bundled runtime; only anonymous VeNCrypt TLS needs Node on PATH or vncStudio.nodePath. See the VNC Studio output."
    );
  }

  const host = await vscode.window.showInputBox({
    title: "VNC Studio Doctor: Host",
    prompt: "Host to diagnose",
    ignoreFocusOut: true,
    validateInput: (v) => (v.trim().length === 0 ? "Host is required" : undefined),
  });
  if (host === undefined) {
    return;
  }

  const portStr = await vscode.window.showInputBox({
    title: "VNC Studio Doctor: Port",
    prompt: "Port to diagnose",
    value: String(defaultPort),
    ignoreFocusOut: true,
    validateInput: (v) => {
      const n = Number(v);
      return Number.isInteger(n) && n > 0 && n <= 65535 ? undefined : "Enter a valid port (1-65535)";
    },
  });
  if (portStr === undefined) {
    return;
  }

  await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title: `VNC Studio: diagnosing ${host.trim()}:${portStr}` },
    async () => {
      const result = await probe(host.trim(), Number(portStr), timeout);
      const report = formatProbeReport(result);
      logger.info("\n" + report);
      logger.show();
      if (result.errors.length === 0) {
        vscode.window.showInformationMessage(
          `VNC Studio Doctor: ${host.trim()}:${portStr} is reachable. See the VNC Studio output for details.`
        );
      } else {
        vscode.window.showWarningMessage(
          `VNC Studio Doctor: issues found for ${host.trim()}:${portStr}. See the VNC Studio output for details.`
        );
      }
    }
  );
}

export function deactivate(): void {
  // Tear down any live sessions so orphaned proxy child processes are killed.
  void connectionManager?.disconnectAll();
  connectionManager = undefined;
  // Close any SSH tunnels we opened.
  tunnelManager?.dispose();
  tunnelManager = undefined;
  logger.info("VNC Studio deactivated");
}
