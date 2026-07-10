import * as vscode from "vscode";
import * as readline from "node:readline";
import { spawn, ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { ProxyEndpoint } from "./vncProxy";
import { ProxyEvent, ProxySessionOptions } from "./types";
import { logger } from "../log/logger";

/**
 * Drives a standalone proxy host process and exposes the same event surface as
 * the in-process VncProxy. The host runs under the user's system Node so that
 * OpenSSL (and therefore anonymous VeNCrypt TLS) is available, which the VS Code
 * extension host's BoringSSL runtime cannot provide.
 */
export class ProxyHostClient extends EventEmitter {
  private child: ChildProcessWithoutNullStreams | undefined;
  private closed = false;
  private started = false;

  constructor(
    private readonly options: ProxySessionOptions,
    private readonly hostScriptPath: string,
    private readonly nodePath: string
  ) {
    super();
  }

  start(): Promise<ProxyEndpoint> {
    return new Promise<ProxyEndpoint>((resolve, reject) => {
      let child: ChildProcessWithoutNullStreams;
      try {
        child = spawn(this.nodePath, [this.hostScriptPath], {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        });
      } catch (err) {
        reject(this.describeSpawnError(err));
        return;
      }
      this.child = child;

      let settled = false;

      child.on("error", (err) => {
        if (!settled) {
          settled = true;
          reject(this.describeSpawnError(err));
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

  private describeSpawnError(err: unknown): Error {
    const e = err as NodeJS.ErrnoException;
    if (e && e.code === "ENOENT") {
      return new Error(
        `Could not launch Node.js at "${this.nodePath}". Install Node.js and ensure it is on PATH, ` +
          `or set the "vncStudio.nodePath" setting to its full path.`
      );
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

/** Resolve the Node.js executable to use for the proxy host. */
export function resolveNodePath(): string {
  const configured = vscode.workspace.getConfiguration("vncStudio").get<string>("nodePath", "");
  return configured && configured.trim().length > 0 ? configured.trim() : "node";
}
