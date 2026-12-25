import * as vscode from "vscode";
import { ProxyHostClient, resolveNodeLaunchers } from "../proxy/proxyHostClient";
import { ProxyEvent, ProxySessionOptions } from "../proxy/types";
import { ANON_TLS_UNSUPPORTED_MARKER } from "../proxy/auth/venCrypt";
import { ViewerInfo, ViewerMessage, ViewerPanel } from "../viewer/viewerPanel";
import { DisplayDirection } from "../viewer/displayLayout";
import { DisplayMover } from "../viewer/displayMover";
import { ConnectionProfile, ProfileStore } from "./profileStore";
import { SshForward, SshHostEntry, primaryForward } from "../ssh/sshConfig";
import { TunnelManager } from "../ssh/tunnelManager";
import { SshTunnelError } from "../ssh/sshErrors";
import { CreateDisplayResult, DiscoveryResult, RemoteDisplay, createRemoteDisplay, discoverDisplays } from "../ssh/vncDiscovery";
import { AskpassServer } from "../ssh/askpassServer";
import { SshSecretStore } from "../ssh/sshSecretStore";
import { SshConnectStatus } from "../ssh/sshStatus";
import { logger } from "../log/logger";

/**
 * Append a line of raw remote SSH/discovery output to the channel, hiding the
 * internal protocol delimiter markers (e.g. "---VNCSTUDIO-HOST---") so the log
 * stays clean and readable. The surrounding data lines (hostname, OS, session
 * list) are still shown.
 */
function appendRemoteOutput(channel: vscode.OutputChannel, line: string): void {
  if (/^---.+---$/.test(line.trim())) {
    return;
  }
  channel.appendLine(`  ${line}`);
}

export interface ConnectionInput {
  host: string;
  port: number;
  username?: string;
}

interface ActiveSession {
  id: string;
  label: string;
  profileId?: string;
  options: ProxySessionOptions;
  proxy: ProxyHostClient;
  panel: ViewerPanel;
  reconnectAttempts: number;
  userClosed: boolean;
  reconnecting: boolean;
  reconnectTimer?: ReturnType<typeof setTimeout>;
  ready: boolean;
  pendingUrl?: string;
  /** The viewer has been given an endpoint at least once. */
  viewerStarted?: boolean;
  lastActivity: number;
  idleTimer?: ReturnType<typeof setInterval>;
  status: string;
  sshAlias?: string;
  /** Set when an error makes reconnection pointless (e.g. no VNC server). */
  nonRetryable?: boolean;
}

const RECONNECT_BASE_MS = 1000;
const RECONNECT_MAX_MS = 15000;
const IDLE_CHECK_INTERVAL_MS = 30000;

let sessionCounter = 0;

/**
 * Quote a single command-line argument for an integrated terminal shell. The
 * values come from the user's own settings/SSH config (no external input), so
 * this is purely to keep paths with spaces or quotes intact.
 */
function quoteShellArg(value: string): string {
  return /[\s"]/.test(value) ? '"' + value.replace(/"/g, '\\"') + '"' : value;
}

/**
 * Coordinates the full lifecycle of viewer sessions. Multiple independent
 * sessions can be open simultaneously, each with its own proxy child process
 * and webview panel. The status bar reflects the currently focused session.
 * Credentials live only in memory unless the user opts to remember them, in
 * which case they are stored through SecretStorage by the ProfileStore.
 */
export class ConnectionManager {
  private readonly sessions = new Map<string, ActiveSession>();
  private focusedId: string | undefined;
  /** Notifies the SSH Connect tree when a host's session lifecycle changes. */
  private readonly sshStatusEmitter = new vscode.EventEmitter<void>();
  readonly onSshStatusChange = this.sshStatusEmitter.event;
  private readonly displays: DisplayMover;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: ProfileStore,
    private readonly statusBar: vscode.StatusBarItem,
    private readonly tunnel: TunnelManager,
    private readonly askpass: AskpassServer,
    private readonly sshSecrets: SshSecretStore
  ) {
    this.displays = new DisplayMover(
      vscode.Uri.joinPath(context.extensionUri, "resources", "display-helper.ps1").fsPath,
      (message) => logger.info(message)
    );
  }

  // --- Public entry points -------------------------------------------------

  /** Toggle full screen for the focused session. */
  async toggleFullScreen(): Promise<void> {
    await this.currentSession()?.panel.toggleFullScreen();
  }

  /** Move the focused session's full screen viewer to the neighbouring display. */
  async moveToDisplay(direction: DisplayDirection): Promise<void> {
    await this.currentSession()?.panel.moveToDisplay(direction);
  }

  private currentSession(): ActiveSession | undefined {
    const session = this.focusedSession() ?? [...this.sessions.values()][0];
    if (!session) {
      vscode.window.showInformationMessage("VNC Studio: there is no active session.");
    }
    return session;
  }

  /** Ad-hoc connect: prompt for every field, then open a session. */
  async connect(prefill?: Partial<ConnectionInput>): Promise<void> {
    const input = await this.promptForInput(prefill);
    if (!input) {
      return;
    }
    const password = await this.promptForPassword(input.username);
    if (password === undefined) {
      return;
    }
    await this.store.addRecent({ host: input.host, port: input.port, username: input.username });
    await this.launch({
      label: `${input.host}:${input.port}`,
      host: input.host,
      port: input.port,
      username: input.username,
      password,
    });
  }

  /**
   * Connect using a saved profile. If the password is remembered there are no
   * prompts at all; otherwise a single password prompt is shown.
   */
  async connectProfile(profile: ConnectionProfile): Promise<void> {
    // Reuse an existing live session for this profile instead of stacking duplicates.
    const existing = [...this.sessions.values()].find((s) => s.profileId === profile.id);
    if (existing) {
      existing.panel.reveal();
      return;
    }

    let password: string | undefined;
    if (profile.rememberPassword) {
      password = await this.store.getPassword(profile.id);
    }
    let justEntered = false;
    if (password === undefined) {
      password = await this.promptForPassword(profile.username, profile.name);
      if (password === undefined) {
        return;
      }
      justEntered = true;
    }

    await this.store.markUsed(profile.id);
    await this.launch({
      label: profile.name,
      host: profile.host,
      port: profile.port,
      username: profile.username,
      password,
      profileId: profile.id,
      viewOnly: profile.viewOnly,
      verifyServerCert: profile.verifyServerCert,
    });

    // Persist the password the first time if the profile asks us to remember it.
    if (justEntered && profile.rememberPassword) {
      await this.store.setPassword(profile.id, password);
    }
  }

  /** Connect using a recent (history) target. Always prompts for the password. */
  async connectRecent(recent: ConnectionInput): Promise<void> {
    const password = await this.promptForPassword(recent.username);
    if (password === undefined) {
      return;
    }
    await this.store.addRecent({ host: recent.host, port: recent.port, username: recent.username });
    await this.launch({
      label: `${recent.host}:${recent.port}`,
      host: recent.host,
      port: recent.port,
      username: recent.username,
      password,
    });
  }

  /**
   * Connect to a VNC server reached through an SSH LocalForward declared in the
   * user's SSH config. The SSH login is resolved first (key/agent, then a stored
   * password via the askpass bridge, then an interactive prompt that we offer to
   * save), and only then is the VNC display password requested.
   */
  async connectSshHost(entry: SshHostEntry, channel: vscode.OutputChannel): Promise<void> {
    // Reuse an existing live session for this tunnel host.
    const existing = [...this.sessions.values()].find((s) => s.sshAlias === entry.alias);
    if (existing) {
      existing.panel.reveal();
      return;
    }
    const fwd = primaryForward(entry);
    if (!fwd) {
      vscode.window.showErrorMessage(
        `VNC Studio: SSH host '${entry.alias}' has no LocalForward, so there is no VNC port to connect to.`
      );
      return;
    }

    // Resolve SSH authentication and open the tunnel using the host's configured
    // LocalForward. This uses keys/agent when they work, otherwise a stored SSH
    // password (unattended), otherwise an interactive prompt whose value we
    // offer to save.
    const opened = await this.openSshTunnelResolvingAuth(entry);
    if (!opened) {
      return;
    }
    // The SSH path is fine but the configured VNC display port is not serving
    // (an old/wrong display number, or that display is simply not running).
    // Rather than fail, self-heal: discover the sessions that ARE running and
    // let the user connect to one (or create a fresh display). This is the
    // "try the port; if it fails, pick the running session" flow.
    if ("forwardFailed" in opened) {
      channel.show(true);
      channel.appendLine(
        `\n[${new Date().toLocaleTimeString()}] The configured VNC port for '${entry.alias}' is not serving; ` +
          "looking for a running display instead."
      );
      channel.appendLine(`  ${opened.forwardFailed.message}`);
      this.tunnel.releaseTunnel(entry.alias);
      this.tunnel.setAskpassEnv(entry.alias, undefined);
      this.askpass.endFlow(entry.alias);
      await this.connectSshDiscovered(entry, channel);
      return;
    }

    // The VNC display password is separate from the SSH login above. Reuse a
    // saved one so a fully-configured host connects without any prompt.
    let password = await this.sshSecrets.getDisplayPassword(entry.alias);
    let vncJustEntered = false;
    if (password === undefined) {
      password = await this.promptForPassword(entry.user, entry.alias);
      if (password === undefined) {
        // Cancelled: release the tunnel we opened so it does not linger.
        this.tunnel.releaseTunnel(entry.alias);
        this.askpass.endFlow(entry.alias);
        return;
      }
      vncJustEntered = true;
    }

    await this.launch({
      label: entry.alias,
      host: opened.forward.bindAddress || "127.0.0.1",
      port: opened.forward.bindPort,
      username: entry.user,
      password,
      sshEntry: entry,
      preopenedForward: opened.forward,
    });

    // If no session was created (e.g. the user declined the insecure-mode
    // prompt), release the tunnel we opened so it does not leak.
    const hasSession = [...this.sessions.values()].some((s) => s.sshAlias === entry.alias);
    if (!hasSession) {
      this.tunnel.releaseTunnel(entry.alias);
    }

    if (hasSession) {
      // Offer to remember a VNC display password the user just typed.
      if (vncJustEntered) {
        await this.offerSaveDisplayPassword(entry.alias, password);
      }
      // Offer to remember an SSH login password the user just typed (only when
      // none was stored before and one was actually entered interactively).
      if (opened.usedAskpass && !opened.hadStoredPassword) {
        await this.offerSaveSshPassword(entry, entry.hostName);
      }
    }

    // The tunnel is authenticated and held; the cached SSH answers are no longer
    // needed. Clear them (the tunnel process keeps its own connection alive).
    this.askpass.endFlow(entry.alias);
  }

  /**
   * Open the SSH tunnel for a config host, resolving authentication in stages:
   *   1. key/agent only (silent when it works),
   *   2. a stored SSH password answered unattended through the askpass bridge,
   *   3. an interactive prompt (askpass input box), then finally
   *   4. an interactive terminal tunnel so the user can complete any auth.
   * Returns the opened forward plus whether the password path was used and
   * whether a password was already stored, or undefined on error/cancel.
   */
  private async openSshTunnelResolvingAuth(
    entry: SshHostEntry
  ): Promise<
    | { forward: SshForward; usedAskpass: boolean; hadStoredPassword: boolean }
    | { forwardFailed: SshTunnelError }
    | undefined
  > {
    const cfg = vscode.workspace.getConfiguration("vncStudio");
    const interactiveAuth = cfg.get<boolean>("sshInteractiveAuth", true);
    const hostKeyPolicy = cfg.get<"accept-new" | "yes" | "accept-all">("sshStrictHostKey", "accept-new");
    const autoAcceptHostKey = hostKeyPolicy !== "yes";
    const hadStoredPassword = await this.sshSecrets.hasHostPassword(entry.alias);

    const openWithProgress = (): Thenable<SshForward> =>
      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Opening SSH tunnel to ${entry.alias}...`,
        },
        () => this.tunnel.ensureTunnel(entry)
      );

    // Attempt 1: key/agent only. Ensure no stale askpass env forces the bridge.
    this.tunnel.setAskpassEnv(entry.alias, undefined);
    try {
      const forward = await openWithProgress();
      return { forward, usedAskpass: false, hadStoredPassword };
    } catch (err) {
      const kind = err instanceof SshTunnelError ? err.kind : undefined;
      // The SSH/jump path authenticated but the VNC forward was refused: let the
      // caller fall back to display discovery instead of erroring out.
      if (kind === "forwardFailed") {
        return { forwardFailed: err as SshTunnelError };
      }
      // A password-based jump host cannot authenticate under BatchMode, so the
      // key/agent attempt stalls and surfaces as a "handshake" timeout rather
      // than "auth". When the host has a ProxyJump chain, treat that as a cue to
      // fall through to the askpass password path (which runs without BatchMode
      // and can supply the jump-host password). A truly-down host still errors.
      const canTryPassword =
        kind === "auth" || (kind === "handshake" && !!entry.proxyJump && (hadStoredPassword || interactiveAuth));
      if (!canTryPassword) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`SSH tunnel failed: ${message}`);
        vscode.window.showErrorMessage(`VNC Studio: ${message}`);
        return undefined;
      }
      if (kind === "handshake") {
        logger.info("Handshake stalled under BatchMode; retrying with the askpass bridge for the jump host.");
      }
    }

    // Attempt 2: password via the askpass bridge (stored password answered
    // unattended, otherwise an input box). Skip straight to a terminal when no
    // password is stored and interactive prompts are disabled.
    if (hadStoredPassword || interactiveAuth) {
      const askpassHandle = this.askpass.beginFlow(entry.alias, autoAcceptHostKey);
      this.tunnel.setAskpassEnv(entry.alias, askpassHandle.env);
      try {
        const forward = await openWithProgress();
        return { forward, usedAskpass: true, hadStoredPassword };
      } catch (err2) {
        const kind2 = err2 instanceof SshTunnelError ? err2.kind : undefined;
        const message2 = err2 instanceof Error ? err2.message : String(err2);
        this.tunnel.setAskpassEnv(entry.alias, undefined);
        this.askpass.endFlow(entry.alias);
        if (kind2 === "forwardFailed") {
          return { forwardFailed: err2 as SshTunnelError };
        }
        // "auth" and "handshake" both fall through to the interactive terminal
        // (attempt 3) so the user can complete a jump-host or target login by
        // hand; other kinds are genuine failures to surface.
        if (kind2 !== "auth" && kind2 !== "handshake") {
          logger.error(`SSH tunnel (password) failed: ${message2}`);
          vscode.window.showErrorMessage(`VNC Studio: ${message2}`);
          return undefined;
        }
      }
    }

    // Attempt 3: an interactive terminal tunnel so the user can authenticate
    // manually (covers ssh builds that ignore SSH_ASKPASS, 2FA, etc.).
    const fwd = primaryForward(entry);
    if (!fwd) {
      return undefined;
    }
    try {
      const forward = await this.tunnel.ensureTunnelViaTerminal(entry, fwd.remoteHost, fwd.remotePort);
      return { forward, usedAskpass: false, hadStoredPassword };
    } catch (err3) {
      const kind3 = err3 instanceof SshTunnelError ? err3.kind : undefined;
      if (kind3 === "forwardFailed") {
        return { forwardFailed: err3 as SshTunnelError };
      }
      const message3 = err3 instanceof Error ? err3.message : String(err3);
      logger.error(`SSH terminal tunnel failed: ${message3}`);
      vscode.window.showErrorMessage(`VNC Studio: ${message3}`);
      return undefined;
    }
  }

  /**
   * SSH-first connect: open SSH to the host, discover its active VNC display
   * automatically, then tunnel to it and launch the viewer. This frees the user
   * from having to know or configure the display/port. Progress is streamed to
   * the provided output channel so the user can see how the connection is
   * doing in the background.
   */
  async connectSshDiscovered(entry: SshHostEntry, channel: vscode.OutputChannel): Promise<void> {
    const existing = [...this.sessions.values()].find((s) => s.sshAlias === entry.alias);
    if (existing) {
      existing.panel.reveal();
      return;
    }

    channel.show(true);
    channel.appendLine(`\n[${new Date().toLocaleTimeString()}] Connecting to '${entry.alias}' over SSH...`);

    const cfg = vscode.workspace.getConfiguration("vncStudio");
    const interactiveAuth = cfg.get<boolean>("sshInteractiveAuth", true);
    const settings = {
      sshPath: cfg.get<string>("sshPath", "ssh") || "ssh",
      configPath: cfg.get<string>("sshConfigPath", "") || "",
      timeoutMs: cfg.get<number>("sshConnectTimeoutMs", 45000),
      hostKeyPolicy: cfg.get<"accept-new" | "yes" | "accept-all">("sshStrictHostKey", "accept-new"),
      verbose: cfg.get<boolean>("sshVerbose", false),
    };
    const autoAcceptHostKey = settings.hostKeyPolicy !== "yes";

    // Whether this flow ended up needing the password (askpass) path. When a key
    // or agent works (the common case, including multi-hop ProxyJump), we leave
    // the askpass machinery OFF entirely so the persistent tunnel uses the plain
    // key/agent command. Forcing SSH_ASKPASS onto a working key connection has
    // been observed to destabilise the held jump-host chain ("connection lost").
    let usedAskpass = false;
    // The askpass environment that discovery ultimately authenticated with, so
    // a follow-up "Create a new VNC display" over SSH reuses it and does not
    // prompt again. Undefined when the key/agent path worked.
    let discoveryAskpassEnv: NodeJS.ProcessEnv | undefined;
    // Whether an SSH login password was already stored before this flow, so we
    // only offer to save one the user typed for the first time.
    const hadStoredSshPassword = await this.sshSecrets.hasHostPassword(entry.alias);

    // Always try key/agent authentication first, then fall back to a password.
    // When a password fallback is available (interactive prompts are on, or a
    // password is already stored) we cap the key-only probe: a key/agent auth
    // that works completes within a few seconds even across a multi-hop
    // ProxyJump, so if it has not succeeded by the cap it will not here - fall
    // through to the password path rather than waiting out the full connect
    // timeout. With no password fallback, keys get the full timeout since there
    // is nothing else to try.
    const hasPasswordFallback = interactiveAuth || hadStoredSshPassword;
    const keyProbeTimeoutMs = hasPasswordFallback
      ? Math.min(settings.timeoutMs, 15000)
      : settings.timeoutMs;

    // A ProxyJump host whose bastion authenticates by password can never
    // complete the key-only (BatchMode) probe - it always stalls until the
    // connect timeout, then we fall back to the password path. Once we have
    // actually seen that happen for a host we remember it, so the NEXT connect
    // skips that guaranteed-to-stall probe and asks for the password straight
    // away (this is what makes a repeat connect fast). The flag is self-healing:
    // it is cleared the moment keys succeed, and also cleared if the password
    // path itself fails, so a changed setup always gets a fresh key attempt.
    const needsPwKey = `vncStudio.sshNeedsPassword.${entry.alias}`;
    const skipKeyProbe =
      !!entry.proxyJump &&
      hasPasswordFallback &&
      this.context.globalState.get<boolean>(needsPwKey) === true;

    const runDiscovery = (askpassEnv?: NodeJS.ProcessEnv, timeoutMs?: number): Thenable<DiscoveryResult> =>
      vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Finding VNC display on ${entry.alias}...`,
        },
        () =>
          discoverDisplays(
            entry,
            { ...settings, askpassEnv, timeoutMs: timeoutMs ?? settings.timeoutMs },
            (line) => appendRemoteOutput(channel, line)
          )
      );

    let succeeded = false;
    try {
      let result: DiscoveryResult;
      try {
        // Attempt 1: key/agent only (BatchMode=yes). This never starts the
        // askpass bridge, so when keys work the persistent tunnel stays a plain
        // ssh command. When we already know this host needs a password we skip
        // this probe (it would only stall) and go straight to the password path
        // via the shared catch below.
        if (skipKeyProbe) {
          channel.appendLine("  Requesting your SSH password.");
          throw new SshTunnelError("Password required for this host.", "handshake");
        }
        result = await runDiscovery(undefined, keyProbeTimeoutMs);
        // Keys worked: drop any stale "needs password" hint so we do not skip
        // the fast key path on the next connect.
        if (this.context.globalState.get<boolean>(needsPwKey)) {
          void this.context.globalState.update(needsPwKey, undefined);
        }
      } catch (err) {
        const kind = err instanceof SshTunnelError ? err.kind : undefined;
        const message = err instanceof Error ? err.message : String(err);

        // An authentication failure justifies the password path. So does a
        // "handshake" timeout on a host with a ProxyJump chain: a password-based
        // jump host cannot authenticate under BatchMode, so the key/agent probe
        // stalls at the handshake rather than reporting "auth". Falling through
        // to the askpass bridge (which runs without BatchMode) lets ssh supply
        // the jump-host password. Anything else (DNS, plain unreachable) is a
        // real error to surface.
        const canTryPassword =
          kind === "auth" || (kind === "handshake" && !!entry.proxyJump);
        if (!canTryPassword) {
          channel.appendLine(`  ERROR: ${message}`);
          logger.error(`Display discovery failed: ${message}`);
          vscode.window.showErrorMessage(`VNC Studio: ${message}`);
          return;
        }
        if (kind === "handshake" && !skipKeyProbe) {
          channel.appendLine(
            "  Key-based sign-in did not complete; a jump host may require a password. Requesting credentials."
          );
        }

        if (!interactiveAuth) {
          // A stored password lets us still authenticate unattended via the
          // askpass bridge; only fall back to a terminal when none is saved.
          const hasStored = await this.sshSecrets.hasHostPassword(entry.alias);
          if (!hasStored) {
            channel.appendLine("  Authentication needs input; opening an SSH terminal.");
            await this.fallbackToTerminal(entry, channel);
            return;
          }
          channel.appendLine("  Key/agent did not authenticate; using the saved SSH password.");
        }

        // Attempt 2: password via the askpass bridge (shown as an input box) and
        // reused for the tunnel.
        if (!skipKeyProbe) {
          channel.appendLine("  Requesting your SSH password.");
        }
        const askpassHandle = this.askpass.beginFlow(entry.alias, autoAcceptHostKey);
        this.tunnel.setAskpassEnv(entry.alias, askpassHandle.env);
        usedAskpass = true;
        discoveryAskpassEnv = askpassHandle.env;
        try {
          result = await runDiscovery(askpassHandle.env);
          // Remember that this host needs the password path so the next connect
          // skips the guaranteed-to-stall key probe and is fast.
          if (entry.proxyJump) {
            void this.context.globalState.update(needsPwKey, true);
          }
        } catch (err2) {
          const kind2 = err2 instanceof SshTunnelError ? err2.kind : undefined;
          const message2 = err2 instanceof Error ? err2.message : String(err2);
          channel.appendLine(`  ERROR: ${message2}`);
          logger.error(`Display discovery (password) failed: ${message2}`);
          // The password path did not get us in. Clear any learned "needs
          // password" hint so the next connect starts fresh with a key probe -
          // this prevents a host from being locked onto a failing password path
          // if its setup changes (e.g. keys are fixed, or a wrong IP is fixed).
          if (this.context.globalState.get<boolean>(needsPwKey)) {
            void this.context.globalState.update(needsPwKey, undefined);
          }
          // The askpass bridge could not authenticate (e.g. this platform's ssh
          // ignores SSH_ASKPASS) or a password jump host still would not let us
          // through. Fall back to a real interactive terminal so the user can
          // complete the login by hand.
          if (kind2 === "auth" || kind2 === "handshake") {
            channel.appendLine("  Opening an SSH terminal so you can authenticate manually.");
            this.tunnel.setAskpassEnv(entry.alias, undefined);
            this.askpass.endFlow(entry.alias);
            usedAskpass = false;
            await this.fallbackToTerminal(entry, channel);
            return;
          }
          vscode.window.showErrorMessage(`VNC Studio: ${message2}`);
          return;
        }
      }

      this.maybeNotifyLegacyOs(result, entry, channel);

      const picked = await this.pickDisplay(entry, result.displays);
      if (!picked) {
        return;
      }
      let chosen: RemoteDisplay;
      if (picked === "create") {
        const created = await this.handleCreateDisplay(
          entry,
          result.displays,
          discoveryAskpassEnv,
          result.host.hostname,
          settings,
          channel
        );
        if (!created) {
          return;
        }
        chosen = created;
      } else {
        chosen = picked;
      }
      channel.appendLine(`  Using display :${chosen.display} (remote port ${chosen.port}).`);

      // The VNC display password is separate from the SSH login above. Reuse a
      // saved one so a fully-configured host connects without any prompt.
      let password = await this.sshSecrets.getDisplayPassword(entry.alias);
      let vncJustEntered = false;
      if (password === undefined) {
        password = await this.promptForPassword(entry.user, entry.alias);
        if (password === undefined) {
          return;
        }
        vncJustEntered = true;
      }

      await this.launch({
        label: `${entry.alias} :${chosen.display}`,
        host: "127.0.0.1",
        port: chosen.port,
        username: entry.user,
        password,
        sshEntry: entry,
        sshRemote: { host: "localhost", port: chosen.port },
        dynamicLocalPort: true,
      });
      succeeded = true;

      // Offer to remember the VNC display password (once) so future connects to
      // this host are prompt-free. Opt-in; cleared via "Forget VNC password".
      if (vncJustEntered) {
        await this.offerSaveDisplayPassword(entry.alias, password);
        channel.appendLine("  (Offered to save the VNC display password for this host.)");
      }

      // Offer to remember an SSH login password the user just typed via the
      // askpass bridge, when none was stored before.
      if (usedAskpass && !hadStoredSshPassword) {
        await this.offerSaveSshPassword(entry, entry.hostName);
      }
    } finally {
      // Only the password path allocated askpass state. The key/agent path never
      // touched it, so the tunnel keeps using the plain (proven) command.
      if (usedAskpass) {
        if (!succeeded) {
          this.tunnel.setAskpassEnv(entry.alias, undefined);
        }
        this.askpass.endFlow(entry.alias);
      }
    }
  }

  /**
   * Show a one-time advisory when the remote host runs RHEL/CentOS 7. The
   * editor's own Remote-SSH cannot manage those hosts, but VNC Studio connects
   * over plain SSH + VNC, so the user should know this path still works.
   */
  private maybeNotifyLegacyOs(
    result: DiscoveryResult,
    entry: SshHostEntry,
    channel: vscode.OutputChannel
  ): void {
    const osId = (result.host.osId || "").toLowerCase();
    const version = result.host.osVersion || "";
    const isLegacy = (osId === "rhel" || osId === "centos") && /^7(\.|$)/.test(version);
    if (!isLegacy) {
      return;
    }
    const hostKey = result.host.hostname || entry.alias;
    const seenKey = `vncStudio.legacyOsNotice.${hostKey}`;
    channel.appendLine(`  Remote OS: ${osId} ${version} (legacy).`);
    if (this.context.globalState.get<boolean>(seenKey)) {
      return;
    }
    void this.context.globalState.update(seenKey, true);
    vscode.window.showInformationMessage(
      `'${hostKey}' runs ${osId.toUpperCase()} ${version}. VS Code Remote-SSH does not support this version, ` +
        `but VNC Studio connects over SSH and VNC, so this session works normally.`
    );
  }

  /**
   * When a session fails specifically because the runtime cannot perform
   * anonymous VeNCrypt TLS (BoringSSL / VS Code's bundled runtime), show a
   * friendly, actionable prompt offering to install Node.js. Returns true when
   * the message was that specific case (so the caller suppresses the raw
   * error). The prompt is dismissible for the rest of the session so it never
   * nags: a user who cannot install Node still sees the underlying error text
   * in the VNC Studio output.
   */
  private maybePromptInstallNode(message: string): boolean {
    if (!message.includes(ANON_TLS_UNSUPPORTED_MARKER)) {
      return false;
    }
    const clean = message.replace(ANON_TLS_UNSUPPORTED_MARKER, "").trim();
    const suppressKey = "vncStudio.anonTlsNodePrompt.dismissed";
    if (this.context.globalState.get<boolean>(suppressKey)) {
      logger.warn(`Anonymous VeNCrypt TLS needs system Node.js: ${clean}`);
      return true;
    }
    const install = "Install Node.js";
    const dontShow = "Don't show again";
    void vscode.window
      .showWarningMessage(`VNC Studio: ${clean}`, install, dontShow)
      .then((choice) => {
        if (choice === install) {
          void vscode.env.openExternal(vscode.Uri.parse("https://nodejs.org/en/download"));
        } else if (choice === dontShow) {
          void this.context.globalState.update(suppressKey, true);
        }
      });
    return true;
  }

  /**
   * Open a plain interactive SSH login terminal to the host. This is the simple
   * "jump session" path: it runs `ssh <alias>` in an integrated terminal so the
   * user gets a shell on the remote machine. Keys/agent are tried first by ssh;
   * a password or passphrase prompt is routed through the askpass bridge so a
   * password saved on the Edit host page is supplied automatically (matching the
   * VNC and tunnel connect paths). It does NOT open a VNC viewer or ask for a
   * display number.
   */
  async openSshTerminal(entry: SshHostEntry): Promise<void> {
    const cfg = vscode.workspace.getConfiguration("vncStudio");
    const sshPath = cfg.get<string>("sshPath", "ssh") || "ssh";
    const configPath = cfg.get<string>("sshConfigPath", "") || "";
    const hostKeyPolicy = cfg.get<"accept-new" | "yes" | "accept-all">("sshStrictHostKey", "accept-new");
    const autoAcceptHostKey = hostKeyPolicy !== "yes";

    const parts = [sshPath];
    if (configPath) {
      parts.push("-F", configPath);
    }
    parts.push(entry.alias);

    // Quote any part containing whitespace/quotes. Every part originates from the
    // user's own settings/SSH config, so there is no external input to inject;
    // quoting just keeps paths with spaces intact.
    const commandLine = parts.map(quoteShellArg).join(" ");

    // Scope an askpass flow to this terminal so a stored SSH password answers any
    // prompt unattended. The env is set on the terminal's shell; ssh still tries
    // keys/agent first and only consults the bridge when they are rejected.
    const handle = this.askpass.beginFlow(entry.alias, autoAcceptHostKey);
    const terminal = vscode.window.createTerminal({ name: `SSH: ${entry.alias}`, env: handle.env });

    // Clear the flow's cached secrets once the terminal is closed.
    const sub = vscode.window.onDidCloseTerminal((closed) => {
      if (closed === terminal) {
        this.askpass.endFlow(entry.alias);
        sub.dispose();
      }
    });

    terminal.show(true);
    terminal.sendText(commandLine, true);
  }

  /**
   * Auth fallback: when automatic (key/agent and password) authentication for
   * discovery does not succeed, open a plain SSH terminal so the user can sign
   * in manually, and tell them to retry the VNC connect afterwards.
   */
  private async fallbackToTerminal(entry: SshHostEntry, channel: vscode.OutputChannel): Promise<void> {
    channel.appendLine("  Opened an SSH terminal so you can authenticate manually.");
    await this.openSshTerminal(entry);
    vscode.window.showWarningMessage(
      `VNC Studio: could not authenticate to '${entry.alias}' automatically. ` +
        "An SSH terminal was opened — sign in there, then run SSH Connect again."
    );
  }

  /** Let the user choose when several VNC displays are running on the host. */
  private async pickDisplay(
    entry: SshHostEntry,
    displays: RemoteDisplay[]
  ): Promise<RemoteDisplay | "create" | undefined> {
    const createItem = {
      label: "$(add) Create a new VNC display",
      description: "Start a new vncserver session on the host",
      display: undefined as RemoteDisplay | undefined,
      create: true,
    };

    // Nothing is running: there is no existing VNC port to connect to. Instead
    // of a dead end, offer to create one right here (a new vncserver display is
    // started on this same host if one can be).
    if (displays.length === 0) {
      const pick = await vscode.window.showQuickPick([createItem], {
        title: `No VNC display on ${entry.alias}`,
        placeHolder: "No active display was found - create a new one?",
        ignoreFocusOut: true,
      });
      if (!pick) {
        vscode.window.showWarningMessage(
          `VNC Studio: no active VNC display found on '${entry.alias}'. ` +
            "Start a VNC session on that host, then run SSH Connect again."
        );
        return undefined;
      }
      return "create";
    }

    // One or more displays are running. Always present the list together with a
    // "+ Add Display" action at the bottom, so the user can either connect to an
    // existing display or start a fresh one on the same host (matching the
    // discovery UX where every session is followed by the create option).
    const items: Array<{
      label: string;
      description: string;
      display: RemoteDisplay | undefined;
      create?: boolean;
    }> = displays.map((d) => ({
      label: `:${d.display}`,
      description: `port ${d.port}${d.pid ? ` (pid ${d.pid})` : ""}`,
      display: d,
    }));
    items.push(createItem);

    const pick = await vscode.window.showQuickPick(items, {
      title: `VNC displays on ${entry.alias}`,
      placeHolder: "Select a display to connect to, or create a new one",
      ignoreFocusOut: true,
    });
    if (!pick) {
      return undefined;
    }
    if (pick.create) {
      return "create";
    }
    return pick.display;
  }

  /**
   * Prompt for a display number and create a new VNC display on the remote host
   * over SSH, reusing the askpass environment from discovery so the user is not
   * asked to authenticate again. Loops on "already running" so the user can pick
   * another number, and surfaces a clear message when no VNC password is set or
   * "vncserver" is unavailable. Returns the created display to connect to, or
   * undefined when the user cancels or creation is not possible.
   */
  private async handleCreateDisplay(
    entry: SshHostEntry,
    displays: RemoteDisplay[],
    askpassEnv: NodeJS.ProcessEnv | undefined,
    discoveredHostname: string | undefined,
    settings: {
      sshPath: string;
      configPath: string;
      timeoutMs: number;
      hostKeyPolicy: "accept-new" | "yes" | "accept-all";
      verbose: boolean;
    },
    channel: vscode.OutputChannel
  ): Promise<RemoteDisplay | undefined> {
    // Default to the lowest number above any display we already know about, so
    // the suggestion does not collide with a running session.
    const highest = displays.reduce((max, d) => Math.max(max, d.display), 0);
    let suggestion = String(highest + 1);

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const input = await vscode.window.showInputBox({
        title: `Create a VNC display on ${entry.alias}`,
        prompt: "Enter the display number to create (0-99).",
        value: suggestion,
        ignoreFocusOut: true,
        validateInput: (v) => {
          const n = Number(v.trim());
          if (!/^\d+$/.test(v.trim()) || !Number.isInteger(n) || n < 0 || n > 99) {
            return "Enter a whole number between 0 and 99.";
          }
          return undefined;
        },
      });
      if (input === undefined) {
        return undefined;
      }
      const display = Number(input.trim());

      let result: CreateDisplayResult;
      try {
        result = await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: `Creating VNC display :${display} on ${entry.alias}...`,
          },
          () =>
            createRemoteDisplay(
              entry,
              { ...settings, askpassEnv },
              display,
              (line) => appendRemoteOutput(channel, line)
            )
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        channel.appendLine(`  ERROR: ${message}`);
        logger.error(`Create display failed: ${message}`);
        vscode.window.showErrorMessage(`VNC Studio: ${message}`);
        return undefined;
      }

      // Safety net: make sure the display was created on the host we discovered,
      // not some other box a mis-resolved ProxyJump landed on.
      if (
        result.hostname &&
        discoveredHostname &&
        result.hostname.toLowerCase() !== discoveredHostname.toLowerCase()
      ) {
        channel.appendLine(
          `  ERROR: create ran on '${result.hostname}' but discovery saw '${discoveredHostname}'.`
        );
        vscode.window.showErrorMessage(
          `VNC Studio: the display was created on a different host ('${result.hostname}') than expected ` +
            `('${discoveredHostname}'). Not connecting. Check your SSH ProxyJump configuration.`
        );
        return undefined;
      }

      switch (result.status) {
        case "created":
          channel.appendLine(`  Created VNC display :${result.display} on ${result.hostname ?? entry.alias}.`);
          vscode.window.showInformationMessage(
            `VNC Studio: created VNC display :${result.display} on '${result.hostname ?? entry.alias}'.`
          );
          return {
            display: result.display as number,
            port: result.port as number,
            source: "list",
          };
        case "exists":
          channel.appendLine(`  Display :${result.display} is already running; asking for another number.`);
          vscode.window.showWarningMessage(
            `VNC Studio: display :${result.display} is already running on '${entry.alias}' ` +
              "(it may belong to another user). Choose a different number."
          );
          suggestion = String((result.display ?? display) + 1);
          continue;
        case "nopass":
        case "novncserver":
        case "error":
        default:
          channel.appendLine(`  ERROR: ${result.message ?? "could not create the display."}`);
          vscode.window.showErrorMessage(`VNC Studio: ${result.message ?? "could not create the VNC display."}`);
          return undefined;
      }
    }
  }

  // --- Session launch ------------------------------------------------------

  private async launch(args: {
    label: string;
    host: string;
    port: number;
    username?: string;
    password: string;
    profileId?: string;
    viewOnly?: boolean;
    verifyServerCert?: boolean;
    sshEntry?: SshHostEntry;
    /** Explicit remote target for the tunnel (used by display discovery). */
    sshRemote?: { host: string; port: number };
    /** Open the SSH tunnel through an interactive terminal (for password auth). */
    sshUseTerminal?: boolean;
    /**
     * Allocate a fresh random 4-digit local forward port for this session
     * instead of reusing the remote port / configured LocalForward. Used by the
     * discovery/connect flow so each session gets its own short-lived port.
     */
    dynamicLocalPort?: boolean;
    /** A tunnel already opened by the caller; skip opening it again. */
    preopenedForward?: SshForward;
  }): Promise<void> {
    logger.registerSecret(args.password);

    const config = vscode.workspace.getConfiguration("vncStudio");
    const allowInsecure = config.get<boolean>("allowInsecure", false);

    if (allowInsecure) {
      const ack = await vscode.window.showWarningMessage(
        "Insecure mode is enabled. Connections without authentication or encryption are permitted. Continue?",
        { modal: true },
        "Continue"
      );
      if (ack !== "Continue") {
        return;
      }
    }

    // Establish the SSH tunnel first (if this is a tunneled host) and point the
    // proxy at the resulting local forward port.
    let host = args.host;
    let port = args.port;
    let sshAlias: string | undefined;
    if (args.sshEntry) {
      const forward =
        args.preopenedForward ??
        (await this.openTunnelInteractive(
          args.sshEntry,
          args.sshRemote,
          args.sshUseTerminal,
          args.dynamicLocalPort
        ));
      if (!forward) {
        return;
      }
      host = forward.bindAddress || "127.0.0.1";
      port = forward.bindPort;
      sshAlias = args.sshEntry.alias;
    }

    const options: ProxySessionOptions = {
      host,
      port,
      credentials: { username: args.username, password: args.password },
      allowInsecure,
      tlsRejectUnauthorized: config.get<boolean>("tlsRejectUnauthorized", false),
      verifyServerCert: args.verifyServerCert ?? false,
      connectTimeoutMs: config.get<number>("connectTimeoutMs", 15000),
    };

    await this.startSession(options, args.label, args.profileId, args.viewOnly, sshAlias);
  }

  /**
   * Open the SSH tunnel for a host with progress UI and friendly error
   * handling. When the configured LocalForward port is already in use we do not
   * silently move it; instead we warn the user (naming the port) and offer to
   * either open the SSH config to change it or proceed once on a free port.
   * Returns the forward to connect to, or undefined if the user cancelled.
   */
  private async openTunnelInteractive(
    entry: SshHostEntry,
    remote?: { host: string; port: number },
    useTerminal?: boolean,
    dynamicLocalPort?: boolean
  ): Promise<SshForward | undefined> {
    // The terminal path manages its own visible terminal (and may wait on user
    // input), so it is not wrapped in a blocking progress notification.
    if (useTerminal && remote) {
      try {
        return await this.tunnel.ensureTunnelViaTerminal(entry, remote.host, remote.port);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger.error(`SSH terminal tunnel failed: ${message}`);
        vscode.window.showErrorMessage(`VNC Studio: ${message}`);
        return undefined;
      }
    }
    try {
      return await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Opening SSH tunnel to ${entry.alias}...`,
        },
        () =>
          remote
            ? this.tunnel.ensureTunnelTo(entry, remote.host, remote.port, { dynamicLocalPort })
            : this.tunnel.ensureTunnel(entry)
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`SSH tunnel failed: ${message}`);
      vscode.window.showErrorMessage(`VNC Studio: ${message}`);
      return undefined;
    }
  }

  private createProxy(options: ProxySessionOptions): ProxyHostClient {
    const scriptPath = vscode.Uri.joinPath(this.context.extensionUri, "dist", "proxyHost.js").fsPath;
    return new ProxyHostClient(options, scriptPath, resolveNodeLaunchers());
  }

  private async startSession(
    options: ProxySessionOptions,
    label: string,
    profileId: string | undefined,
    viewOnlyOverride: boolean | undefined,
    sshAlias?: string
  ): Promise<void> {
    const id = `s${++sessionCounter}`;
    const cfg = vscode.workspace.getConfiguration("vncStudio");
    const viewOnly = viewOnlyOverride ?? cfg.get<boolean>("viewOnlyByDefault", false);

    const viewerInfo: ViewerInfo = {
      host: options.host,
      port: options.port,
      viewOnly,
      scaling: "fit",
      title: label,
      showCtrlAltDel: cfg.get<boolean>("showCtrlAltDel", false),
      autoClipboard: cfg.get<boolean>("autoForwardClipboard", true),
      localShortcuts: cfg.get<boolean>("viewer.localShortcuts", true),
    };

    const panel = new ViewerPanel(this.context, viewerInfo, this.displays);
    const proxy = this.createProxy(options);

    const session: ActiveSession = {
      id,
      label,
      profileId,
      options,
      proxy,
      panel,
      reconnectAttempts: 0,
      userClosed: false,
      reconnecting: false,
      ready: false,
      lastActivity: Date.now(),
      status: "connecting",
      sshAlias,
    };
    this.sessions.set(id, session);
    this.focusedId = id;

    panel.onMessage((msg) => this.handleViewerMessage(session, msg));
    panel.onDidDispose(() => this.handlePanelDisposed(session));
    panel.onDidChangeViewState((active) => {
      if (active) {
        this.focusedId = id;
        this.renderStatus(session);
      }
    });
    proxy.on("event", (event: ProxyEvent) => this.handleProxyEvent(session, event));

    this.setSessionStatus(session, "connecting", `Connecting to ${options.host}:${options.port}`);

    try {
      const endpoint = await proxy.start();
      session.pendingUrl = endpoint.url;
      if (session.ready) {
        this.startViewer(session, endpoint.url);
      }
      this.startIdleWatchdog(session);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Failed to start proxy: ${message}`);
      if (!this.maybePromptInstallNode(message)) {
        vscode.window.showErrorMessage(`VNC Studio: failed to start session - ${message}`);
      }
      this.cleanupSession(session);
    }
  }

  // --- Viewer + proxy events ----------------------------------------------

  private startViewer(session: ActiveSession, url: string): void {
    session.pendingUrl = undefined;
    session.viewerStarted = true;
    session.panel.startConnect(url);
  }

  /**
   * VS Code reloads a webview that moves between windows (entering or leaving
   * full screen, or the user dragging the tab out). The fresh webview has no
   * connection, so open a new one with the credentials already held in memory.
   */
  private resumeAfterReload(session: ActiveSession): void {
    const deliberate = session.panel.takeExpectedReload();
    const live = ["connecting", "authenticating", "connected", "reconnecting"].includes(session.status);
    if (session.userClosed || !(deliberate || live)) {
      session.panel.showOverlay("Disconnected. Use Reconnect to try again.");
      return;
    }
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = undefined;
    }
    session.reconnectAttempts = 0;
    void this.reconnect(session, true, "Resuming session...");
  }

  private handleViewerMessage(session: ActiveSession, msg: ViewerMessage): void {
    if (!this.sessions.has(session.id)) {
      return;
    }
    switch (msg.type) {
      case "ready":
        session.ready = true;
        if (session.pendingUrl) {
          this.startViewer(session, session.pendingUrl);
        } else if (session.viewerStarted) {
          this.resumeAfterReload(session);
        }
        break;
      case "activity":
        session.lastActivity = Date.now();
        break;
      case "clipboard":
        void vscode.env.clipboard.writeText(msg.text);
        break;
      case "requestClipboard":
        void vscode.env.clipboard.readText().then((text) => session.panel.sendClipboard(text));
        break;
      case "screenshot":
        void this.saveScreenshot(session, msg.dataUrl);
        break;
      case "desktopname":
        logger.info(`Remote desktop: ${msg.name}`);
        session.panel.setTitle(`${session.label} - ${msg.name}`);
        break;
      case "reconnectRequest":
        session.reconnectAttempts = 0;
        void this.reconnect(session, true);
        break;
      case "disconnectRequest":
        void this.disconnectSession(session.id);
        break;
      case "disconnected":
        if (!msg.clean && !session.userClosed && !session.panel.expectsReload) {
          this.maybeReconnect(session);
        }
        break;
      case "log":
        this.writeViewerLog(msg.level, msg.message);
        break;
      case "status":
        break;
    }
  }

  private handleProxyEvent(session: ActiveSession, event: ProxyEvent): void {
    if (!this.sessions.has(session.id)) {
      return;
    }
    switch (event.status) {
      case "connecting":
        this.setSessionStatus(session, "connecting", event.message ?? "Connecting");
        break;
      case "authenticating":
        this.setSessionStatus(session, "authenticating", event.message ?? "Authenticating");
        break;
      case "connected": {
        session.reconnectAttempts = 0;
        session.reconnecting = false;
        session.nonRetryable = false;
        const enc = event.negotiation?.encrypted ? "encrypted" : "unencrypted";
        this.setSessionStatus(
          session,
          "connected",
          `Connected to ${session.options.host}:${session.options.port} (${enc})`
        );
        break;
      }
      case "error":
        this.setSessionStatus(session, "error", event.message ?? "Error");
        if (event.message && this.maybePromptInstallNode(event.message)) {
          // Handled by the dedicated Node.js prompt; do not also show a raw error.
          session.nonRetryable = true;
        } else if (event.message && this.isVncUnavailable(session, event.message)) {
          // The tunnel/connection is fine but no VNC server answered. Retrying
          // will not help, so surface a single clear message and stop looping.
          session.nonRetryable = true;
          const decorated = this.decorateError(session, event.message);
          session.panel.showOverlay(decorated);
          vscode.window.showErrorMessage(`VNC Studio: ${decorated}`);
        } else if (event.message) {
          vscode.window.showErrorMessage(`VNC Studio: ${this.decorateError(session, event.message)}`);
        }
        break;
      case "closed":
        // A full screen change reloads the viewer; the new one resumes on "ready".
        if (!session.userClosed && !session.nonRetryable && !session.panel.expectsReload) {
          this.maybeReconnect(session);
        }
        break;
      default:
        break;
    }
  }

  /**
   * Add an actionable hint when an SSH-tunneled session fails to reach the VNC
   * server. If ssh reported a forwarding-specific failure (forwarding
   * prohibited, or the remote port refused the channel) we trust that accurate
   * message. Otherwise the tunnel is up but nothing answered on the remote port,
   * so the remote vncserver is likely stopped on that display.
   */
  private decorateError(session: ActiveSession, message: string): string {
    if (!session.sshAlias) {
      return message;
    }
    // Prefer the precise reason ssh gave us over a guess about the server.
    const forwardError = this.tunnel.getForwardError(session.sshAlias);
    if (forwardError) {
      return forwardError.message;
    }
    if (/refused|reset|closed|ECONNREFUSED|ECONNRESET|timed out|timed-out|EOF|No response/i.test(message)) {
      return (
        `${message} - the SSH tunnel to '${session.sshAlias}' is up, but no VNC server answered on the ` +
        `forwarded port. The remote vncserver may be stopped on that display.`
      );
    }
    return message;
  }

  /**
   * Detect failures where the connection layer is fine but no VNC server is
   * actually answering, so an automatic reconnect loop would never succeed.
   * Limited to SSH-tunneled sessions, where the user explicitly opened a tunnel
   * and a stuck/refused handshake means the remote vncserver is down.
   */
  private isVncUnavailable(session: ActiveSession, message: string): boolean {
    if (!session.sshAlias) {
      return false;
    }
    // A diagnosed forwarding failure (prohibited / refused) will not fix itself
    // on retry, so treat it as non-retryable too.
    if (this.tunnel.getForwardError(session.sshAlias)) {
      return true;
    }
    return /refused|reset|ECONNREFUSED|ECONNRESET|timed out|timed-out|EOF|No response from the VNC server/i.test(
      message
    );
  }

  private maybeReconnect(session: ActiveSession): void {
    if (!this.sessions.has(session.id) || session.userClosed || session.reconnecting) {
      return;
    }
    const config = vscode.workspace.getConfiguration("vncStudio");
    if (!config.get<boolean>("autoReconnect", true)) {
      this.setSessionStatus(session, "disconnected", "Disconnected");
      return;
    }
    const max = config.get<number>("maxReconnectAttempts", 5);
    if (session.reconnectAttempts >= max) {
      this.setSessionStatus(session, "error", "Reconnect attempts exhausted");
      session.panel.showOverlay(
        `Connection lost and automatic reconnect failed after ${max} attempts. Use Reconnect to retry.`
      );
      return;
    }
    session.reconnectAttempts += 1;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (session.reconnectAttempts - 1));
    session.reconnecting = true;
    this.setSessionStatus(session, "reconnecting", `Reconnecting (attempt ${session.reconnectAttempts})`);
    session.panel.showOverlay(
      `Connection lost. Reconnecting in ${Math.round(delay / 1000)}s (attempt ${session.reconnectAttempts})...`,
      true
    );
    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = undefined;
      if (this.sessions.has(session.id) && !session.userClosed) {
        void this.reconnect(session, false);
      }
    }, delay);
  }

  private async reconnect(session: ActiveSession, immediate: boolean, overlay?: string): Promise<void> {
    if (!this.sessions.has(session.id)) {
      return;
    }
    if (immediate) {
      session.reconnecting = true;
    }
    try {
      session.proxy.removeAllListeners();
      session.proxy.stop();
    } catch {
      /* ignore */
    }
    const proxy = this.createProxy(session.options);
    session.proxy = proxy;
    proxy.on("event", (event: ProxyEvent) => this.handleProxyEvent(session, event));
    try {
      const endpoint = await proxy.start();
      // A newer reconnect replaced this proxy while it was starting.
      if (session.proxy !== proxy) {
        return;
      }
      session.viewerStarted = true;
      session.panel.reconnect(endpoint.url, overlay);
    } catch (err) {
      if (session.proxy !== proxy) {
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Reconnect failed: ${message}`);
      session.reconnecting = false;
      this.maybeReconnect(session);
    }
  }

  private startIdleWatchdog(session: ActiveSession): void {
    const minutes = vscode.workspace.getConfiguration("vncStudio").get<number>("idleDisconnectMinutes", 0);
    if (minutes <= 0) {
      return;
    }
    const limit = minutes * 60000;
    session.idleTimer = setInterval(() => {
      if (!this.sessions.has(session.id)) {
        return;
      }
      if (Date.now() - session.lastActivity > limit) {
        logger.info(`Disconnecting after ${minutes} minutes of inactivity`);
        session.panel.stop(`Disconnected after ${minutes} minutes of inactivity.`);
        void this.disconnectSession(session.id);
      }
    }, IDLE_CHECK_INTERVAL_MS);
  }

  private async saveScreenshot(session: ActiveSession, dataUrl: string): Promise<void> {
    const match = /^data:image\/png;base64,(.+)$/.exec(dataUrl);
    if (!match) {
      logger.warn("Received malformed screenshot data");
      return;
    }
    const buffer = Buffer.from(match[1], "base64");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const target = await vscode.window.showSaveDialog({
      saveLabel: "Save screenshot",
      filters: { Images: ["png"] },
      defaultUri: vscode.Uri.file(`vnc-${session.options.host}-${stamp}.png`),
    });
    if (!target) {
      return;
    }
    await vscode.workspace.fs.writeFile(target, buffer);
    vscode.window.showInformationMessage(`Screenshot saved to ${target.fsPath}`);
  }

  private writeViewerLog(level: string, message: string): void {
    switch (level) {
      case "error":
        logger.error(message);
        break;
      case "warn":
        logger.warn(message);
        break;
      default:
        logger.info(message);
        break;
    }
  }

  private handlePanelDisposed(session: ActiveSession): void {
    if (this.sessions.has(session.id)) {
      session.userClosed = true;
      this.cleanupSession(session);
    }
  }

  // --- Teardown ------------------------------------------------------------

  /** Disconnect the currently focused session (used by status bar / command). */
  async disconnect(): Promise<void> {
    const session = this.focusedSession();
    if (session) {
      await this.disconnectSession(session.id);
    } else {
      const first = [...this.sessions.values()][0];
      if (first) {
        await this.disconnectSession(first.id);
      }
    }
  }

  /** Disconnect a specific session by id. */
  async disconnectSession(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) {
      return;
    }
    session.userClosed = true;
    session.panel.dispose();
    this.cleanupSession(session);
  }

  /** Disconnect every active session (used on deactivate). */
  async disconnectAll(): Promise<void> {
    for (const id of [...this.sessions.keys()]) {
      await this.disconnectSession(id);
    }
  }

  private cleanupSession(session: ActiveSession): void {
    if (session.idleTimer) {
      clearInterval(session.idleTimer);
    }
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
    }
    try {
      session.proxy.removeAllListeners();
      session.proxy.stop();
    } catch {
      /* ignore */
    }
    if (session.sshAlias) {
      this.tunnel.releaseTunnel(session.sshAlias);
    }
    if (this.sessions.delete(session.id)) {
      if (this.focusedId === session.id) {
        this.focusedId = undefined;
      }
    }
    if (session.sshAlias) {
      this.sshStatusEmitter.fire();
    }
    if (this.sessions.size === 0) {
      // Safe to scrub redaction secrets only once nothing else is connected.
      logger.clearSecrets();
      this.setStatus("$(vm) VNC: idle", "No active session", "vncStudio.connect");
    } else {
      const next = this.focusedSession() ?? [...this.sessions.values()][0];
      this.focusedId = next.id;
      this.renderStatus(next);
    }
  }

  hasActiveSession(): boolean {
    return this.sessions.size > 0;
  }

  /** Lifecycle state of a host's SSH session, for the SSH Connect tree. */
  getSshConnectStatus(alias: string): SshConnectStatus {
    const session = [...this.sessions.values()].find((s) => s.sshAlias === alias);
    if (session) {
      switch (session.status) {
        case "connecting":
        case "authenticating":
          return "connecting";
        case "connected":
          return "connected";
        case "reconnecting":
          return "reconnecting";
        case "error":
          return "interrupted";
        default:
          return "idle";
      }
    }
    return this.tunnel.getStatus(alias) === "connecting" ? "connecting" : "idle";
  }

  /** Disconnect the session bound to an SSH host alias, if any. */
  async disconnectSshAlias(alias: string): Promise<void> {
    const session = [...this.sessions.values()].find((s) => s.sshAlias === alias);
    if (session) {
      await this.disconnectSession(session.id);
    }
  }

  /** Snapshot of active sessions for the switcher quick pick. */
  listSessions(): { id: string; label: string; status: string; host: string; port: number }[] {
    return [...this.sessions.values()].map((s) => ({
      id: s.id,
      label: s.label,
      status: s.status,
      host: s.options.host,
      port: s.options.port,
    }));
  }

  /** Bring a session's panel to the foreground. */
  revealSession(id: string): void {
    this.sessions.get(id)?.panel.reveal();
  }

  // --- Status bar ----------------------------------------------------------

  private focusedSession(): ActiveSession | undefined {
    return this.focusedId ? this.sessions.get(this.focusedId) : undefined;
  }

  private setSessionStatus(session: ActiveSession, status: string, tooltip: string): void {
    session.status = status;
    if (this.focusedId === session.id || this.sessions.size === 1) {
      this.renderStatus(session, tooltip);
    }
    if (session.sshAlias) {
      this.sshStatusEmitter.fire();
    }
  }

  private renderStatus(session: ActiveSession, tooltip?: string): void {
    const count = this.sessions.size;
    const suffix = count > 1 ? ` (+${count - 1})` : "";
    const command = count > 1 ? "vncStudio.switchSession" : undefined;
    let icon = "$(vm)";
    switch (session.status) {
      case "connecting":
      case "authenticating":
      case "reconnecting":
        icon = "$(sync~spin)";
        break;
      case "connected":
        icon = "$(vm-active)";
        break;
      case "error":
        icon = "$(error)";
        break;
      case "disconnected":
        icon = "$(debug-disconnect)";
        break;
    }
    this.setStatus(`${icon} VNC: ${session.label}${suffix}`, tooltip ?? `${session.label} - ${session.status}`, command);
  }

  private setStatus(text: string, tooltip: string, command?: string): void {
    this.statusBar.text = text;
    this.statusBar.tooltip = tooltip;
    this.statusBar.command = command;
    this.statusBar.show();
  }

  // --- Prompts -------------------------------------------------------------

  private async promptForInput(prefill?: Partial<ConnectionInput>): Promise<ConnectionInput | undefined> {
    const defaultPort = vscode.workspace.getConfiguration("vncStudio").get<number>("defaultPort", 5900);

    const host = await vscode.window.showInputBox({
      title: "VNC Studio: Host",
      prompt: "Remote host name or IP address",
      value: prefill?.host ?? "",
      ignoreFocusOut: true,
      validateInput: (v) => (v.trim().length === 0 ? "Host is required" : undefined),
    });
    if (host === undefined) {
      return undefined;
    }

    const portStr = await vscode.window.showInputBox({
      title: "VNC Studio: Port",
      prompt: "VNC port (display :0 is 5900, :1 is 5901)",
      value: String(prefill?.port ?? defaultPort),
      ignoreFocusOut: true,
      validateInput: (v) => {
        const n = Number(v);
        return Number.isInteger(n) && n > 0 && n <= 65535 ? undefined : "Enter a valid port (1-65535)";
      },
    });
    if (portStr === undefined) {
      return undefined;
    }

    const username = await vscode.window.showInputBox({
      title: "VNC Studio: Username (optional)",
      prompt: "Username for VeNCrypt/PAM authentication. Leave blank for password-only servers.",
      value: prefill?.username ?? "",
      ignoreFocusOut: true,
    });
    if (username === undefined) {
      return undefined;
    }

    return {
      host: host.trim(),
      port: Number(portStr),
      username: username.trim().length > 0 ? username.trim() : undefined,
    };
  }

  private async promptForPassword(username?: string, profileName?: string): Promise<string | undefined> {
    const who = profileName ?? username;
    return vscode.window.showInputBox({
      title: profileName ? `VNC password - ${profileName}` : "VNC Studio: VNC display password",
      prompt: who
        ? `Enter the VNC display password for ${who}. This is the VNC server's password, not your SSH login. Held in memory only unless this connection remembers it.`
        : "Enter the VNC display password (the VNC server's password, not your SSH login). Held in memory only and never stored.",
      password: true,
      ignoreFocusOut: true,
    });
  }

  /**
   * Offer (once) to remember a VNC display password the user just typed so
   * future connections to this host skip the prompt. Opt-in; cleared via the
   * "Forget VNC password" command.
   */
  private async offerSaveDisplayPassword(alias: string, password: string): Promise<void> {
    const save = await vscode.window.showQuickPick(
      [
        { label: "Yes, remember it", pick: true },
        { label: "No, ask me next time", pick: false },
      ],
      {
        title: `Save the VNC display password for ${alias}?`,
        placeHolder: "Stored securely in the OS keychain so future connections skip the prompt",
        ignoreFocusOut: true,
      }
    );
    if (save?.pick) {
      await this.sshSecrets.setDisplayPassword(alias, password);
    }
  }

  /**
   * Offer (once) to remember an SSH login password the user just typed through
   * the askpass bridge, so future connects authenticate unattended. Only called
   * when no SSH password was already stored for the host. Opt-in; the value is
   * read back from the askpass flow cache and kept only in the OS keychain.
   */
  private async offerSaveSshPassword(entry: SshHostEntry, host?: string): Promise<void> {
    const typed = this.askpass.getCachedPassword(entry.alias, host);
    if (typed === undefined || typed.length === 0) {
      return;
    }
    const save = await vscode.window.showQuickPick(
      [
        { label: "Yes, remember it", pick: true },
        { label: "No, ask me next time", pick: false },
      ],
      {
        title: `Save the SSH login password for ${entry.alias}?`,
        placeHolder: "Stored securely in the OS keychain so future connections skip the SSH prompt",
        ignoreFocusOut: true,
      }
    );
    if (save?.pick) {
      await this.sshSecrets.setHostPassword(entry.alias, typed);
    }
  }

  dispose(): void {
    this.sshStatusEmitter.dispose();
    this.displays.dispose();
    void this.disconnectAll();
  }
}
