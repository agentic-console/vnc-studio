// Drives the system OpenSSH client to open the LocalForward tunnels declared in
// the user's SSH config. Using the real `ssh` binary means multi-hop ProxyJump
// chains, agent/key auth and known_hosts all work exactly as they do on the
// command line, with no re-implementation.
import * as vscode from "vscode";
import { spawn, ChildProcess } from "child_process";
import * as net from "net";
import { SshForward, SshHostEntry, primaryForward } from "./sshConfig";
import { SshTunnelError, mapSshError, mapForwardError } from "./sshErrors";
import { HostKeyPolicy, buildCommonSshOptions } from "./sshOptions";

export { SshTunnelError } from "./sshErrors";
export type { TunnelErrorKind } from "./sshErrors";

export type TunnelStatus = "down" | "connecting" | "up";

interface ActiveTunnel {
  alias: string;
  forward: SshForward;
  /** Set for background (spawned) tunnels. */
  proc?: ChildProcess;
  /** Set for interactive terminal tunnels (where the user answers prompts). */
  terminal?: vscode.Terminal;
  refCount: number;
  status: TunnelStatus;
}

interface TunnelSettings {
  sshPath: string;
  configPath: string;
  timeoutMs: number;
  hostKeyPolicy: HostKeyPolicy;
  verbose: boolean;
}

const POLL_INTERVAL_MS = 250;
const KILL_GRACE_MS = 2000;

export class TunnelManager {
  private readonly tunnels = new Map<string, ActiveTunnel>();
  private statusListener: (() => void) | undefined;
  /**
   * Per-alias SSH_ASKPASS environment, set by the connect flow so tunnel spawns
   * can answer password/passphrase/host-key prompts through the UI instead of
   * failing. Cleared when the flow ends.
   */
  private readonly askpassEnv = new Map<string, NodeJS.ProcessEnv>();

  /**
   * Last port-forwarding failure observed on a host's tunnel, derived from the
   * ssh process stderr. Lets the connection layer explain a runtime forward
   * failure accurately ("forwarding prohibited" / "refused") instead of wrongly
   * blaming the remote VNC server. Cleared when the tunnel is torn down.
   */
  private readonly forwardError = new Map<string, SshTunnelError>();

  constructor(private readonly log: (message: string) => void) {}

  onDidChangeStatus(listener: () => void): void {
    this.statusListener = listener;
  }

  /** Register (or clear) the askpass environment used for a host's tunnels. */
  setAskpassEnv(alias: string, env: NodeJS.ProcessEnv | undefined): void {
    if (env) {
      this.askpassEnv.set(alias, env);
    } else {
      this.askpassEnv.delete(alias);
    }
  }

  /**
   * The most recent port-forwarding failure for a host, if ssh reported one on
   * its stderr (e.g. forwarding administratively prohibited, or the remote VNC
   * port refused the connection). Undefined when no such failure was seen.
   */
  getForwardError(alias: string): SshTunnelError | undefined {
    return this.forwardError.get(alias);
  }

  getStatus(alias: string): TunnelStatus {
    return this.tunnels.get(alias)?.status ?? "down";
  }

  /**
   * The live local forward for a host when a tunnel is currently up, or
   * undefined otherwise. Used by the Edit Host view to show only "alive"
   * connection details (the randomly allocated local forward port and the
   * remote display it points at). The data is not persisted anywhere; it
   * disappears as soon as the tunnel is torn down.
   */
  getActiveForward(
    alias: string
  ): { localPort: number; remotePort: number; bindAddress: string } | undefined {
    const t = this.tunnels.get(alias);
    if (t && t.status === "up" && (t.proc?.exitCode === null || t.terminal)) {
      return {
        localPort: t.forward.bindPort,
        remotePort: t.forward.remotePort,
        bindAddress: t.forward.bindAddress || "127.0.0.1",
      };
    }
    return undefined;
  }

  /** True if one of our own live tunnels is already bound to this local port. */
  private heldPort(port: number): boolean {
    for (const t of this.tunnels.values()) {
      if (t.forward.bindPort === port && t.proc?.exitCode === null) {
        return true;
      }
    }
    return false;
  }

  /** The set of local ports currently held by our own live tunnels. */
  private heldPorts(): Set<number> {
    const held = new Set<number>();
    for (const t of this.tunnels.values()) {
      if (t.proc?.exitCode === null) {
        held.add(t.forward.bindPort);
      }
    }
    return held;
  }

  /**
   * Ensure a tunnel for the host is up and return the local forward the VNC
   * proxy should connect to. Reference counted: repeated calls reuse the same
   * tunnel.
   *
   * Each host gets its own unique local port: the configured LocalForward port
   * is used when it is free, otherwise a free port is chosen automatically.
   * This lets several hosts that share the same configured port (a common copy
   * paste pattern) all connect at once without colliding on one another.
   */
  async ensureTunnel(entry: SshHostEntry): Promise<SshForward> {
    const forward = primaryForward(entry);
    if (!forward) {
      throw new SshTunnelError(
        `SSH host '${entry.alias}' does not declare a LocalForward, so there is no port to connect to.`,
        "noForward"
      );
    }
    return this.ensureTunnelFor(entry, forward);
  }

  /**
   * Like {@link ensureTunnel} but for an explicitly chosen remote target (used
   * by VNC display discovery, where the remote port is found at runtime rather
   * than read from a LocalForward line).
   */
  async ensureTunnelTo(
    entry: SshHostEntry,
    remoteHost: string,
    remotePort: number,
    opts?: { dynamicLocalPort?: boolean }
  ): Promise<SshForward> {
    const forward: SshForward = {
      bindAddress: "127.0.0.1",
      bindPort: remotePort,
      remoteHost,
      remotePort,
    };
    return this.ensureTunnelFor(entry, forward, opts);
  }

  private async ensureTunnelFor(
    entry: SshHostEntry,
    forward: SshForward,
    opts?: { dynamicLocalPort?: boolean }
  ): Promise<SshForward> {
    const existing = this.tunnels.get(entry.alias);
    // Reuse an existing tunnel only when its ssh process is alive AND the local
    // port still accepts connections. A stale port (process gone, or the
    // listener wedged after a jump-host blip) is the exact failure the user
    // hits; verify before reusing instead of handing back a dead forward.
    if (existing && existing.status === "up" && existing.proc?.exitCode === null) {
      if (await tryConnect(existing.forward.bindAddress, existing.forward.bindPort)) {
        existing.refCount += 1;
        return existing.forward;
      }
      this.log(`Local forward ${existing.forward.bindPort} for '${entry.alias}' is stale; rebuilding it.`);
    }
    if (existing) {
      this.teardown(entry.alias);
    }

    const settings = this.readSettings();
    const bindAddress = forward.bindAddress || "127.0.0.1";

    // Always bind a unique local port that we own, so the readiness probe can
    // never be satisfied by another host's tunnel listening on the same port.
    // Skip any port still held by one of our own live tunnels.
    let bindPort = forward.bindPort;
    if (opts?.dynamicLocalPort) {
      // The discovery/connect flow allocates a fresh random 4-digit local
      // forward port for every session. The port lives only while the tunnel
      // is up (it is not persisted to the SSH config), so the next connect
      // picks another free one. This is what makes a fixed LocalForward in the
      // host config optional for the connect flow.
      bindPort = await getFreeFourDigitPort(bindAddress, this.heldPorts());
      this.log(`Allocated local forward port ${bindPort} for '${entry.alias}'.`);
    } else if (this.heldPort(bindPort) || !(await isPortFree(bindAddress, bindPort))) {
      const freePort = await getFreePort(bindAddress);
      this.log(`Local port ${bindPort} is busy; using ${freePort} for '${entry.alias}'.`);
      bindPort = freePort;
    }

    const resolved: SshForward = { ...forward, bindAddress, bindPort };
    try {
      const active = await this.openTunnel(entry, resolved, settings);
      return active.forward;
    } catch (err) {
      // If ssh still reports the port as taken (a race), retry once on a fresh
      // free port rather than failing the whole connection.
      if (err instanceof SshTunnelError && err.kind === "portInUse") {
        const freePort = await getFreePort(bindAddress);
        this.log(`Local port ${bindPort} was taken; retrying '${entry.alias}' on ${freePort}.`);
        const active = await this.openTunnel(entry, { ...resolved, bindPort: freePort }, settings);
        return active.forward;
      }
      throw err;
    }
  }

  /**
   * Open a tunnel through an interactive integrated terminal so the user can
   * answer password/passphrase/2FA prompts exactly as they would on the command
   * line (matching the behaviour of the editor's own Remote-SSH). Used as the
   * fallback when the background (non-interactive) tunnel cannot authenticate.
   *
   * The terminal runs `ssh -N -L <local>:<remoteHost>:<remotePort> <alias>` and
   * stays open to hold the tunnel; closing the session disposes it. We poll the
   * local port until it accepts connections, allowing generous time for typing.
   */
  async ensureTunnelViaTerminal(
    entry: SshHostEntry,
    remoteHost: string,
    remotePort: number
  ): Promise<SshForward> {
    const existing = this.tunnels.get(entry.alias);
    if (existing && existing.status === "up") {
      existing.refCount += 1;
      return existing.forward;
    }
    if (existing) {
      this.teardown(entry.alias);
    }

    const settings = this.readSettings();
    const bindAddress = "127.0.0.1";
    const bindPort = await getFreePort(bindAddress);
    const forward: SshForward = { bindAddress, bindPort, remoteHost, remotePort };

    const sshArgs: string[] = ["-N", "-T"];
    if (settings.configPath) {
      sshArgs.push("-F", settings.configPath);
    }
    sshArgs.push(
      ...buildCommonSshOptions({
        hostKeyPolicy: settings.hostKeyPolicy,
        connectTimeoutMs: settings.timeoutMs,
        verbose: settings.verbose,
        // Interactive: the user can answer prompts in the terminal.
        batchMode: false,
      }),
      // See openTunnel: ClearAllForwardings would also clear our "-L" (OpenSSH
      // applies it after parsing), and ExitOnForwardFailure lets the user's own
      // config forwards tear down our tunnel. Neither is used here.
      "-L",
      `${bindAddress}:${bindPort}:${remoteHost}:${remotePort}`,
      entry.alias
    );

    const commandLine = quoteCommand(settings.sshPath, sshArgs);
    this.log(`Opening SSH tunnel in terminal: ${commandLine}`);

    const terminal = vscode.window.createTerminal({ name: `Vnc Studio SSH: ${entry.alias}` });
    terminal.show(true);
    terminal.sendText(commandLine, true);

    const tunnel: ActiveTunnel = {
      alias: entry.alias,
      forward,
      terminal,
      refCount: 1,
      status: "connecting",
    };
    this.tunnels.set(entry.alias, tunnel);
    this.notify();

    // Allow generous time for the user to type a password/passphrase and any
    // second-factor code before the local forward starts listening.
    const deadline = Date.now() + Math.max(settings.timeoutMs, 90000);
    try {
      for (;;) {
        if (terminal.exitStatus !== undefined) {
          throw new SshTunnelError(
            `The SSH terminal for '${entry.alias}' closed before the tunnel was ready.`,
            "unknown"
          );
        }
        if (await tryConnect(bindAddress, bindPort)) {
          break;
        }
        if (Date.now() > deadline) {
          throw new SshTunnelError(
            `Timed out waiting for the SSH tunnel to '${entry.alias}'. Check the terminal for a prompt or error.`,
            "unreachable"
          );
        }
        await delay(POLL_INTERVAL_MS);
      }
    } catch (err) {
      this.teardown(entry.alias);
      throw err;
    }

    tunnel.status = "up";
    this.notify();
    return tunnel.forward;
  }

  releaseTunnel(alias: string): void {
    const tunnel = this.tunnels.get(alias);
    if (!tunnel) {
      return;
    }
    tunnel.refCount -= 1;
    if (tunnel.refCount <= 0) {
      this.teardown(alias);
    }
  }

  dispose(): void {
    for (const alias of Array.from(this.tunnels.keys())) {
      this.teardown(alias);
    }
  }

  private readSettings(): TunnelSettings {
    const cfg = vscode.workspace.getConfiguration("vncStudio");
    return {
      sshPath: cfg.get<string>("sshPath", "ssh") || "ssh",
      configPath: cfg.get<string>("sshConfigPath", "") || "",
      timeoutMs: cfg.get<number>("sshConnectTimeoutMs", 45000),
      hostKeyPolicy: cfg.get<HostKeyPolicy>("sshStrictHostKey", "accept-new"),
      verbose: cfg.get<boolean>("sshVerbose", false),
    };
  }

  private async openTunnel(
    entry: SshHostEntry,
    forward: SshForward,
    settings: TunnelSettings
  ): Promise<ActiveTunnel> {
    // Start clean: any forwarding failure from a previous attempt is stale.
    this.forwardError.delete(entry.alias);
    const args: string[] = ["-N", "-T"];
    if (settings.configPath) {
      args.push("-F", settings.configPath);
    }
    const askpass = this.askpassEnv.get(entry.alias);
    args.push(
      ...buildCommonSshOptions({
        hostKeyPolicy: settings.hostKeyPolicy,
        connectTimeoutMs: settings.timeoutMs,
        verbose: settings.verbose,
        // With the askpass bridge active, prompts are answered through the UI so
        // batch mode must be off. Otherwise this is a background spawn with no
        // console: fail fast rather than hang on a password prompt.
        batchMode: !askpass,
      })
    );
    // NOTE: We deliberately do NOT pass ClearAllForwardings here. OpenSSH applies
    // that option after the whole command line is parsed, which also clears the
    // explicit "-L" below, so the local port would never bind (the tunnel
    // connects but forwards nothing). We also avoid ExitOnForwardFailure: the
    // user's config may declare its own LocalForward/DynamicForward (and several
    // hosts can share the same DynamicForward port), so a clash on one of those
    // must not tear down our independent forward. Our "-L" uses a pre-picked
    // free local port and is validated by the readiness poll below.
    args.push(
      "-L",
      `${forward.bindAddress}:${forward.bindPort}:${forward.remoteHost}:${forward.remotePort}`
    );
    args.push(entry.alias);

    this.log(`Opening SSH tunnel: ${settings.sshPath} ${args.join(" ")}`);

    let proc: ChildProcess;
    try {
      proc = spawn(settings.sshPath, args, {
        stdio: ["ignore", "ignore", "pipe"],
        env: askpass ? { ...process.env, ...askpass } : process.env,
      });
    } catch (err) {
      throw new SshTunnelError(
        `Could not start the SSH client ('${settings.sshPath}'). Is OpenSSH installed and on PATH? (${
          err instanceof Error ? err.message : String(err)
        })`,
        "spawn"
      );
    }

    let stderr = "";
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
      if (stderr.length > 8192) {
        stderr = stderr.slice(-8192);
      }
      // Watch for forwarding-specific failures throughout the tunnel's life, not
      // only at startup: OpenSSH reports "administratively prohibited" or
      // "connect failed" on the channel when the viewer first uses the forward,
      // which can happen after the local listener is already up.
      const fwd = mapForwardError(entry.alias, stderr, forward.remotePort);
      if (fwd) {
        this.forwardError.set(entry.alias, fwd);
      }
    });

    const tunnel: ActiveTunnel = {
      alias: entry.alias,
      forward,
      proc,
      refCount: 1,
      status: "connecting",
    };
    this.tunnels.set(entry.alias, tunnel);
    this.notify();

    let exited = false;
    let exitCode: number | null = null;
    proc.on("exit", (code) => {
      exited = true;
      exitCode = code;
    });
    proc.on("error", (err) => {
      stderr += `\n${err.message}`;
    });

    try {
      await this.waitForReady(forward, settings.timeoutMs, () => exited, () => stderr);
    } catch (err) {
      this.teardown(entry.alias);
      if (err instanceof SshTunnelError) {
        throw err;
      }
      throw mapSshError(entry.alias, stderr, exitCode);
    }

    // The local listener is bound, but OpenSSH binds it the moment it
    // authenticates - before any forwarded channel is opened. Actively probe the
    // forward so a broken jump/forward is caught here with an accurate message,
    // instead of later looking like a dead VNC server. We open one connection
    // through the tunnel and wait briefly for the VNC server's banner (the
    // server always speaks first). If ssh reports a forwarding failure on stderr
    // we surface that; otherwise we proceed (ambiguous cases are left to the
    // viewer, which is no worse than before).
    await this.probeForward(entry.alias, forward, () => stderr);

    // If ssh dies after the listener comes up, mark the tunnel down so the next
    // connect attempt rebuilds it.
    proc.on("exit", () => {
      const current = this.tunnels.get(entry.alias);
      if (current === tunnel) {
        current.status = "down";
        this.tunnels.delete(entry.alias);
        this.notify();
      }
    });

    tunnel.status = "up";
    this.notify();
    return tunnel;
  }

  private async waitForReady(
    forward: SshForward,
    timeoutMs: number,
    hasExited: () => boolean,
    getStderr: () => string
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (hasExited()) {
        const stderr = getStderr();
        if (/bind|address already in use|forwarding/i.test(stderr)) {
          throw new SshTunnelError(`Local port ${forward.bindPort} is unavailable.`, "portInUse");
        }
        throw mapSshError("", stderr, null);
      }
      const ok = await tryConnect(forward.bindAddress, forward.bindPort);
      if (ok) {
        return;
      }
      if (Date.now() > deadline) {
        throw new SshTunnelError(
          `Timed out waiting for the SSH tunnel to become ready on ${forward.bindAddress}:${forward.bindPort}.`,
          "unreachable"
        );
      }
      await delay(POLL_INTERVAL_MS);
    }
  }

  /**
   * Verify that the forwarded channel actually works by connecting through the
   * tunnel and waiting for the remote VNC server's opening banner. If the
   * forward is broken, OpenSSH writes a diagnostic to stderr ("administratively
   * prohibited", "open failed: connect failed", ...) which we translate into a
   * precise error and throw (tearing the tunnel down). When the probe is
   * inconclusive - the socket stays open with no data and ssh said nothing - we
   * return without error and let the viewer proceed, so this can only add
   * clarity, never block a working connection.
   */
  private async probeForward(
    alias: string,
    forward: SshForward,
    getStderr: () => string
  ): Promise<void> {
    const host = forward.bindAddress || "127.0.0.1";
    const gotData = await probeBanner(host, forward.bindPort);
    if (gotData) {
      // The remote VNC server answered through the tunnel: the path is good.
      this.forwardError.delete(alias);
      return;
    }

    // No banner. Give ssh a moment to flush a channel-failure line, then check.
    await delay(400);
    const existing = this.forwardError.get(alias);
    const mapped = existing ?? mapForwardError(alias, getStderr(), forward.remotePort);
    if (mapped) {
      this.teardown(alias);
      throw mapped;
    }
    // Inconclusive (e.g. a server that waits): leave the tunnel up.
  }

  private teardown(alias: string): void {
    const tunnel = this.tunnels.get(alias);
    if (!tunnel) {
      return;
    }
    this.forwardError.delete(alias);
    this.tunnels.delete(alias);
    if (tunnel.terminal) {
      try {
        tunnel.terminal.dispose();
      } catch {
        /* ignore */
      }
      this.notify();
      return;
    }
    const proc = tunnel.proc;
    if (proc && proc.exitCode === null && !proc.killed) {
      try {
        proc.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      const timer = setTimeout(() => {
        try {
          proc.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }, KILL_GRACE_MS);
      if (typeof timer.unref === "function") {
        timer.unref();
      }
    }
    this.notify();
  }

  private notify(): void {
    this.statusListener?.();
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t.unref === "function") {
      t.unref();
    }
  });
}

function tryConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: host || "127.0.0.1", port });
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(2000);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

/**
 * Connect through the tunnel and resolve true if the peer sends any data within
 * a short window (the VNC server always greets first with its RFB banner).
 * Resolves false if the connection is refused, reset or closed with no data, or
 * if nothing arrives before the timeout. Used to prove a forwarded channel
 * actually reaches a live server rather than merely binding a local port.
 */
function probeBanner(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: host || "127.0.0.1", port });
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(4000);
    socket.once("data", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.once("close", () => done(false));
  });
}

function getFreePort(bindAddress: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen({ host: bindAddress || "127.0.0.1", port: 0 }, () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        const port = addr.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error("Could not determine a free local port.")));
      }
    });
  });
}

/**
 * Pick a free, random 4-digit local port for a forward. The connect flow uses
 * this so every VNC session gets its own short-lived local port (not persisted
 * to the SSH config). The range is 1024-9999 (unprivileged) and deliberately
 * excludes the VNC RFB range 5900-5999 so a local forward can never collide
 * with a local VNC server. Ports held by our own live tunnels are skipped. If
 * no random pick is free after a bounded number of tries, fall back to an
 * ephemeral port so a connection is never blocked purely on port selection.
 */
async function getFreeFourDigitPort(bindAddress: string, avoid: Set<number>): Promise<number> {
  const min = 1024;
  const max = 9999;
  const attempts = 40;
  for (let i = 0; i < attempts; i++) {
    const port = min + Math.floor(Math.random() * (max - min + 1));
    if (port >= 5900 && port <= 5999) {
      continue;
    }
    if (avoid.has(port)) {
      continue;
    }
    if (await isPortFree(bindAddress, port)) {
      return port;
    }
  }
  return getFreePort(bindAddress);
}

/** Whether a local TCP port can currently be bound (i.e. is free) for us. */
function isPortFree(bindAddress: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.listen({ host: bindAddress || "127.0.0.1", port }, () => {
      server.close(() => resolve(true));
    });
  });
}

/**
 * Build a single shell command line from an executable and its arguments,
 * quoting any token that contains whitespace. Used to send the ssh command into
 * an integrated terminal. The tokens here are extension-controlled (paths,
 * fixed options, the host alias and numeric ports), not arbitrary user text.
 */
function quoteCommand(command: string, args: string[]): string {
  const quote = (token: string): string => (/\s/.test(token) ? `"${token}"` : token);
  return [command, ...args].map(quote).join(" ");
}
