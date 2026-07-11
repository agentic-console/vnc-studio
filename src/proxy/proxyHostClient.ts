import * as vscode from "vscode";
import * as readline from "node:readline";
import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { ProxyEndpoint } from "./vncProxy";
import { ProxyEvent, ProxySessionOptions } from "./types";
import { logger } from "../log/logger";

/**
 * Drives a standalone proxy host process and exposes the same event surface as
 * the in-process VncProxy. The host prefers the user's system Node so that
 * OpenSSL (and therefore anonymous VeNCrypt TLS) is available, and falls back
 * to VS Code's bundled runtime when no system Node.js is installed so that
 * plain, SSH-tunneled and X509 connections still work out of the box.
 */
export class ProxyHostClient extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | undefined;
  private closed = false;
  private started = false;

  constructor(
    private readonly options: ProxySessionOptions,
    private readonly hostScriptPath: string,
    private readonly launchers: NodeLauncher[]
  ) {
    super();
  }

  /**
   * Start the proxy host, trying each configured runtime in order. When a
   * runtime executable cannot be found we fall through to the next candidate
   * (system Node first, then VS Code's bundled runtime) so the extension works
   * without a separate Node.js install for the common connection types.
   */
  async start(): Promise<ProxyEndpoint> {
    const launchers = this.launchers.length > 0 ? this.launchers : resolveNodeLaunchers();
    let lastError: Error | undefined;
    for (let i = 0; i < launchers.length; i++) {
      const launcher = launchers[i];
      const isLast = i === launchers.length - 1;
      try {
        return await this.spawnWith(launcher);
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (!isLast && isExecutableNotFound(err)) {
          logger.warn(
            `Proxy host: ${launcher.label} not available, falling back to next runtime...`
          );
          continue;
        }
        throw lastError;
      }
    }
    throw lastError ?? new Error("No Node.js runtime available for the proxy host");
  }

  private spawnWith(launcher: NodeLauncher): Promise<ProxyEndpoint> {
    return new Promise<ProxyEndpoint>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(launcher.command, [this.hostScriptPath], {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          env: launcher.env ? { ...process.env, ...launcher.env } : process.env,
        });
      } catch (err) {
        reject(this.describeSpawnError(err, launcher));
        return;
      }
      this.child = child;

      let settled = false;

      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          reject(this.describeSpawnError(err, launcher));
        } else if (!this.closed) {
          logger.error("Proxy host process error", err);
          this.teardown("proxy host process error");
        }
      });

      child.on("exit", (code) => {
        if (!settled) {
          settled = true;
          reject(new Error(`Proxy host exited before starting (code ${code ?? "unknown"})`));
          return;
        }
        if (!this.closed) {
          this.teardown(`proxy host exited (code ${code ?? "unknown"})`);
        }
      });

      // Forward diagnostic output from the host to the log channel.
      const errReader = readline.createInterface({ input: child.stderr });
      errReader.on("line", (line) => {
        if (line.trim().length > 0) {
          logger.info(`[proxy] ${line}`);
        }
      });

      const outReader = readline.createInterface({ input: child.stdout });
      outReader.on("line", (line) => {
        if (line.trim().length === 0) {
          return;
        }
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line);
        } catch {
          logger.warn(`Unparsable message from proxy host: ${line}`);
          return;
        }
        switch (msg.type) {
          case "endpoint":
            if (!settled) {
              settled = true;
              this.started = true;
              resolve({
                url: String(msg.url),
                token: String(msg.token),
                port: Number(msg.port),
              });
            }
            break;
          case "event":
            this.emit("event", msg as unknown as ProxyEvent);
            break;
          case "fatal":
            if (!settled) {
              settled = true;
              reject(new Error(String(msg.message)));
            } else {
              this.emit("event", { status: "error", message: String(msg.message) } as ProxyEvent);
            }
            break;
          default:
            break;
        }
      });

      // Hand the session options to the host over stdin, then keep the pipe
      // open so the host can detect parent shutdown via stdin close.
      child.stdin.write(JSON.stringify(this.options) + "\n");
    });
  }

  private describeSpawnError(err: unknown, launcher: NodeLauncher): Error {
    const e = err as NodeJS.ErrnoException;
    if (e && (e.code === "ENOENT" || e.code === "EACCES")) {
      const tagged = new Error(
        `Could not launch the proxy host via ${launcher.label} ("${launcher.command}"). ` +
          `Install Node.js and ensure it is on PATH, or set the "vncStudio.nodePath" setting.`
      );
      (tagged as NodeJS.ErrnoException).code = e.code;
      return tagged;
    }
    return err instanceof Error ? err : new Error(String(err));
  }

  stop(): void {
    this.teardown("stopped by user");
  }

  private teardown(reason: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    const child = this.child;
    if (child && !child.killed) {
      try {
        child.stdin.end();
      } catch {
        /* ignore */
      }
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      // Force-kill if it does not exit promptly.
      setTimeout(() => {
        if (child && !child.killed) {
          try {
            child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }
      }, 2000);
    }
    this.emit("event", { status: "closed", message: reason } as ProxyEvent);
  }

  isClosed(): boolean {
    return this.closed;
  }

  isStarted(): boolean {
    return this.started;
  }
}

/** A runtime candidate the proxy host can be launched with. */
export interface NodeLauncher {
  /** Executable to spawn (system node, a configured path, or VS Code itself). */
  command: string;
  /** Extra environment variables merged over process.env when spawning. */
  env?: NodeJS.ProcessEnv;
  /** Human-readable label for logs and error messages. */
  label: string;
}

/**
 * Resolve the ordered list of runtimes to try for the proxy host.
 *
 * Preference order:
 *  1. An explicitly configured Node (vncStudio.nodePath), otherwise the "node"
 *     on PATH. A real OpenSSL Node is required for anonymous VeNCrypt TLS, so
 *     system Node is always tried first when present.
 *  2. VS Code's own bundled runtime (Electron run as Node). This lets the
 *     extension work with no separate Node.js install for plain VNC, VNC Auth,
 *     SSH-tunneled and X509 TLS connections. Anonymous VeNCrypt still needs a
 *     system Node because Electron's BoringSSL lacks anonymous ciphers.
 */
export function resolveNodeLaunchers(): NodeLauncher[] {
  const launchers: NodeLauncher[] = [];
  const configured = vscode.workspace.getConfiguration("vncStudio").get<string>("nodePath", "");
  if (configured && configured.trim().length > 0) {
    launchers.push({
      command: configured.trim(),
      label: "configured Node.js (vncStudio.nodePath)",
    });
  } else {
    launchers.push({ command: "node", label: "system Node.js" });
  }
  launchers.push({
    command: process.execPath,
    env: { ELECTRON_RUN_AS_NODE: "1" },
    label: "VS Code bundled runtime",
  });
  return launchers;
}

/** True when a spawn failure means the executable itself was not found. */
function isExecutableNotFound(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "EACCES";
}

/** Resolve the Node.js executable to use for the proxy host (system Node). */
export function resolveNodePath(): string {
  const configured = vscode.workspace.getConfiguration("vncStudio").get<string>("nodePath", "");
  return configured && configured.trim().length > 0 ? configured.trim() : "node";
}
