// Bridges OpenSSH's SSH_ASKPASS mechanism to the extension UI. When ssh needs a
// password, key passphrase or a host-key confirmation and has no terminal, it
// runs our askpass helper (dist/askpass.js via a small per-platform launcher).
// That helper connects back here over a loopback socket; this server shows the
// appropriate VS Code prompt and returns the answer.
//
// Answers for a given host are cached in memory for the duration of a connect
// flow so the user is asked only once even though ssh may prompt several times
// (each ProxyJump hop, then the tunnel). Secrets are never written to disk.
import * as vscode from "vscode";
import * as net from "net";
import { promises as fs } from "fs";
import * as path from "path";
import * as crypto from "crypto";
import { spawn } from "child_process";
import { askpassCacheKey, hostFromPrompt } from "./passwordPolicy";
import { resolveNodeLaunchers, type NodeLauncher } from "../proxy/proxyHostClient";

/** Upper bound on a single askpass request line. A real request is a short JSON
 * object (token + prompt), so anything larger is treated as abuse. */
const MAX_REQUEST_BYTES = 8 * 1024;

/** Classify an ssh prompt so we can show the right UI and cache appropriately. */
type PromptKind = "password" | "passphrase" | "hostkey" | "other";

function classifyPrompt(prompt: string): PromptKind {
  const p = prompt.toLowerCase();
  if (/passphrase/.test(p)) {
    return "passphrase";
  }
  if (/password/.test(p)) {
    return "password";
  }
  if (/\(yes\/no|fingerprint|continue connecting|host key/.test(p)) {
    return "hostkey";
  }
  return "other";
}

export interface AskpassHandle {
  /** Environment variables to merge into the ssh child process. */
  env: NodeJS.ProcessEnv;
}

/** Per-connect-flow state, isolated so concurrent flows never share secrets. */
interface FlowState {
  alias: string;
  autoAcceptHostKey: boolean;
  /** Answer cache keyed by host+kind (see askpassCacheKey). */
  cache: Map<string, string>;
}

/**
 * Looks up a stored password for an automated answer. Called before prompting
 * the user. `alias` is the target host being connected; `host` is the specific
 * machine ssh is asking about (a ProxyJump hop, or the target itself), parsed
 * from the prompt text when available.
 */
export type SecretLookup = (ctx: {
  alias?: string;
  host?: string;
  kind: "password" | "passphrase";
}) => Promise<string | undefined>;

/**
 * A loopback askpass endpoint. One server instance is shared by the extension;
 * each connect flow calls {@link beginFlow} to scope a per-host answer cache and
 * obtain the environment to pass to ssh.
 */
export class AskpassServer implements vscode.Disposable {
  private server: net.Server | undefined;
  private port = 0;
  private readonly token = crypto.randomBytes(24).toString("hex");
  private launcherPath: string | undefined;

  /**
   * Active connect flows, keyed by a per-flow id passed to ssh in the
   * environment. Keying by flow (rather than a single shared slot) keeps
   * concurrent connections - e.g. two terminals or a discovery plus a tunnel -
   * from crossing each other's cached secrets or host-key policy.
   */
  private readonly flows = new Map<string, FlowState>();
  /** Reverse lookup so callers can end/query a flow by its host alias. */
  private readonly flowByAlias = new Map<string, string>();
  /** Optional source of stored passwords, consulted before prompting. */
  private secretLookup: SecretLookup | undefined;

  constructor(
    private readonly storageDir: vscode.Uri,
    private readonly askpassScript: vscode.Uri,
    private readonly log: (m: string) => void
  ) {}

  /** Register a stored-password provider used to answer prompts unattended. */
  setSecretLookup(lookup: SecretLookup | undefined): void {
    this.secretLookup = lookup;
  }

  /** Start listening on a random loopback port and write the launcher script. */
  async start(): Promise<void> {
    if (this.server) {
      return;
    }
    await fs.mkdir(this.storageDir.fsPath, { recursive: true });

    this.server = net.createServer((socket) => this.handleConnection(socket));
    this.server.on("error", (err) => this.log(`Askpass server error: ${err.message}`));
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(0, "127.0.0.1", () => {
        const addr = this.server!.address();
        if (addr && typeof addr === "object") {
          this.port = addr.port;
        }
        resolve();
      });
    });

    this.launcherPath = await this.writeLauncher();
  }

  /**
   * Begin a connect flow for a host. Returns the environment to pass to ssh so
   * it routes prompts here, plus host-key behaviour. Each flow gets a unique id
   * (passed to ssh in the environment) so concurrent flows keep separate answer
   * caches and never reuse another host's password.
   */
  beginFlow(alias: string, autoAcceptHostKey: boolean): AskpassHandle {
    const flowId = crypto.randomBytes(12).toString("hex");
    this.flows.set(flowId, { alias, autoAcceptHostKey, cache: new Map() });
    // Retire any previous flow for the same alias so a stale one is not queried.
    const previous = this.flowByAlias.get(alias);
    if (previous && previous !== flowId) {
      this.flows.delete(previous);
    }
    this.flowByAlias.set(alias, flowId);

    const env: NodeJS.ProcessEnv = {
      SSH_ASKPASS: this.launcherPath,
      // Force ssh to use askpass even when a terminal is attached.
      SSH_ASKPASS_REQUIRE: "force",
      // Some ssh builds only consult askpass when DISPLAY is set.
      DISPLAY: process.env.DISPLAY || "localhost:0",
      VNCSTUDIO_ASKPASS_ENDPOINT: `127.0.0.1:${this.port}`,
      VNCSTUDIO_ASKPASS_TOKEN: this.token,
      VNCSTUDIO_ASKPASS_FLOW: flowId,
    };
    return { env };
  }

  /** Forget cached secrets for a host (call when a flow ends or fails auth). */
  endFlow(alias: string): void {
    const flowId = this.flowByAlias.get(alias);
    if (flowId) {
      this.flows.delete(flowId);
      this.flowByAlias.delete(alias);
    }
  }

  /**
   * Return the password answer cached during the active flow for a host, so a
   * caller can offer to save a password the user just typed. Prefers the answer
   * scoped to the given host/alias, then falls back to any password answer from
   * the flow. Returns undefined when only a passphrase (or nothing) was entered.
   */
  getCachedPassword(alias: string, host?: string): string | undefined {
    const flowId = this.flowByAlias.get(alias);
    const cache = flowId ? this.flows.get(flowId)?.cache : undefined;
    if (!cache) {
      return undefined;
    }
    const preferred = cache.get(askpassCacheKey(host, alias, "password"));
    if (preferred !== undefined) {
      return preferred;
    }
    const aliasScoped = cache.get(askpassCacheKey(alias, alias, "password"));
    if (aliasScoped !== undefined) {
      return aliasScoped;
    }
    for (const [k, v] of cache) {
      if (k.endsWith("::password")) {
        return v;
      }
    }
    return undefined;
  }

  private async handleConnection(socket: net.Socket): Promise<void> {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", async (chunk: string) => {
      buffer += chunk;
      // Guard against an unbounded read: a legitimate request is a short JSON
      // line, so cap the buffer and drop any local client that floods us.
      if (buffer.length > MAX_REQUEST_BYTES) {
        socket.end(`${JSON.stringify({ ok: false })}\n`);
        socket.destroy();
        return;
      }
      const nl = buffer.indexOf("\n");
      if (nl === -1) {
        return;
      }
      let request: { token?: string; prompt?: string; flow?: string } = {};
      try {
        request = JSON.parse(buffer.slice(0, nl));
      } catch {
        socket.end(`${JSON.stringify({ ok: false })}\n`);
        return;
      }
      if (!this.tokenMatches(request.token)) {
        // Reject anything that does not present the shared secret.
        socket.end(`${JSON.stringify({ ok: false })}\n`);
        return;
      }
      const answer = await this.resolvePrompt(request.prompt ?? "", request.flow);
      const ok = answer !== undefined;
      socket.end(`${JSON.stringify({ ok, answer })}\n`);
    });
    socket.on("error", () => socket.destroy());
  }

  /**
   * Constant-time comparison of a presented token against the shared secret, so
   * a caller cannot learn the token byte-by-byte from response timing. Lengths
   * must match first (timingSafeEqual throws on unequal-length buffers).
   */
  private tokenMatches(presented: string | undefined): boolean {
    if (typeof presented !== "string") {
      return false;
    }
    const a = Buffer.from(presented);
    const b = Buffer.from(this.token);
    if (a.length !== b.length) {
      return false;
    }
    return crypto.timingSafeEqual(a, b);
  }

  private async resolvePrompt(prompt: string, flowId?: string): Promise<string | undefined> {
    // Resolve the flow this prompt belongs to. When ssh did not echo the flow id
    // (an older launcher, or an env-stripping wrapper) fall back to the only
    // active flow if there is exactly one, so a single connection still works.
    let flow = flowId ? this.flows.get(flowId) : undefined;
    if (!flow && this.flows.size === 1) {
      flow = this.flows.values().next().value;
    }
    const alias = flow?.alias;
    const autoAcceptHostKey = flow?.autoAcceptHostKey ?? true;
    const kind = classifyPrompt(prompt);

    // Host-key confirmation: auto-answer per policy so the user is not nagged
    // for jump hosts, matching the StrictHostKeyChecking=accept-new behaviour.
    if (kind === "hostkey") {
      return autoAcceptHostKey ? "yes" : "no";
    }

    const cache = flow?.cache;
    const host = hostFromPrompt(prompt);
    const key = askpassCacheKey(host, alias, kind);
    const cached = cache?.get(key);
    if (cached !== undefined) {
      return cached;
    }

    // Try a stored password (keychain) before asking the user, so a machine
    // without a shared key can connect unattended. Match the specific host ssh
    // is prompting about (a ProxyJump hop, or the target) parsed from the text.
    if ((kind === "password" || kind === "passphrase") && this.secretLookup) {
      try {
        const stored = await this.secretLookup({ alias, host, kind });
        this.log(
          `SSH password lookup for alias='${alias ?? "?"}' host='${host ?? "?"}' kind='${kind}': ${
            stored !== undefined && stored.length ? "found stored secret" : "none stored"
          }`
        );
        if (stored !== undefined && stored.length) {
          cache?.set(key, stored);
          return stored;
        }
      } catch (err) {
        this.log(`Stored SSH password lookup failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const title = alias ? `SSH login - ${alias}` : "SSH login";
    const answer = await vscode.window.showInputBox({
      title,
      prompt:
        prompt ||
        (kind === "passphrase"
          ? "Enter your SSH key passphrase"
          : "Enter your SSH login password (this is your SSH account password, not the VNC display password)"),
      password: true,
      ignoreFocusOut: true,
    });
    if (answer === undefined) {
      return undefined;
    }
    cache?.set(key, answer);
    return answer;
  }

  /**
   * Write the per-platform launcher that ssh executes as SSH_ASKPASS. ssh
   * requires an executable program (not a .js file), so we shell out to the
   * configured Node with the bundled askpass.js.
   */
  private async writeLauncher(): Promise<string> {
    const askpassJs = this.askpassScript.fsPath;
    const launcher = await resolveWorkingNode();
    const useBundled = launcher.env?.ELECTRON_RUN_AS_NODE === "1";

    if (process.platform === "win32") {
      const file = path.join(this.storageDir.fsPath, "askpass.cmd");
      const envLine = useBundled ? "set ELECTRON_RUN_AS_NODE=1\r\n" : "";
      // The SSH prompt (ssh's argv, %*) is attacker-controlled for
      // keyboard-interactive auth. Assigning it with the quoted `set "VAR=%*"`
      // form makes cmd treat &, |, >, <, ^ as literal text, and passing it to
      // node via the environment (not on the command line) prevents a hostile
      // server from injecting commands through cmd re-parsing.
      const body =
        "@echo off\r\n" +
        "setlocal DisableDelayedExpansion\r\n" +
        envLine +
        'set "VNCSTUDIO_ASKPASS_PROMPT=%*"\r\n' +
        `"${launcher.command}" "${askpassJs}"\r\n`;
      await fs.writeFile(file, body, "utf8");
      return file;
    }
    const file = path.join(this.storageDir.fsPath, "askpass.sh");
    const envPrefix = useBundled ? "ELECTRON_RUN_AS_NODE=1 " : "";
    // POSIX word-splitting already keeps "$@" intact, but forward the prompt via
    // the environment for parity with the Windows launcher and the helper.
    const body =
      "#!/bin/sh\n" +
      'VNCSTUDIO_ASKPASS_PROMPT="$*"\n' +
      "export VNCSTUDIO_ASKPASS_PROMPT\n" +
      `${envPrefix}exec "${launcher.command}" "${askpassJs}"\n`;
    await fs.writeFile(file, body, { encoding: "utf8", mode: 0o755 });
    await fs.chmod(file, 0o755).catch(() => undefined);
    return file;
  }

  dispose(): void {
    this.flows.clear();
    this.flowByAlias.clear();
    this.server?.close();
    this.server = undefined;
    // Best-effort cleanup of the launcher script.
    if (this.launcherPath) {
      fs.rm(this.launcherPath, { force: true }).catch(() => undefined);
    }
  }
}

/**
 * Resolve a runtime that can actually run the askpass helper. Prefers system
 * Node (or vncStudio.nodePath) and falls back to VS Code's bundled runtime so
 * the SSH askpass prompt works without a separate Node.js install.
 */
async function resolveWorkingNode(): Promise<NodeLauncher> {
  const launchers = resolveNodeLaunchers();
  for (const launcher of launchers) {
    if (await canRun(launcher)) {
      return launcher;
    }
  }
  // Last resort: return the final candidate (bundled runtime), which is the
  // most likely to exist even if the probe was inconclusive.
  return launchers[launchers.length - 1];
}

/** Probe whether a runtime candidate can be spawned and exits cleanly. */
function canRun(launcher: NodeLauncher): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let child;
    try {
      child = spawn(launcher.command, ["-e", "process.exit(0)"], {
        stdio: "ignore",
        env: launcher.env ? { ...process.env, ...launcher.env } : process.env,
        windowsHide: true,
      });
    } catch {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, 3000);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}
