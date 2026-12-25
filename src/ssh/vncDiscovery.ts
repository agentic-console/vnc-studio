// Discovers active VNC displays on a remote host over SSH. The SSH runner uses
// the system ssh client (so ProxyJump/keys/agent all work), and the output
// parser is kept free of vscode and child_process imports so it can be unit
// tested in isolation.
import { spawn } from "child_process";
import { SshHostEntry } from "./sshConfig";
import { HostKeyPolicy, buildCommonSshOptions } from "./sshOptions";
import { SshTunnelError, mapSshError } from "./sshErrors";

/** A VNC display found on the remote host. */
export interface RemoteDisplay {
  /** X display number, e.g. 1 for ":1". */
  display: number;
  /** RFB/VNC TCP port (always 5900 + display). */
  port: number;
  /** Process id of the session, when known. */
  pid?: number;
  /** How the display was discovered (for diagnostics). */
  source: "list" | "pidfile";
}

/** Marker before the remote hostname line of the discovery output. */
export const HOST_MARKER = "---VNCSTUDIO-HOST---";
/** Marker before the OS identification line of the discovery output. */
export const OS_MARKER = "---VNCSTUDIO-OS---";
/** Marker before the VNC session-list section of the discovery output. */
export const LIST_MARKER = "---VNCSTUDIO-LIST---";
/** Marker before the per-display pid-file section of the discovery output. */
export const PIDFILE_MARKER = "---VNCSTUDIO-PIDFILES---";
/** Marker before the remote hostname line of the create-display output. */
export const CREATE_HOST_MARKER = "---VNCSTUDIO-CREATE-HOST---";
/** Marker before the result line of the create-display output. */
export const CREATE_RESULT_MARKER = "---VNCSTUDIO-CREATE-RESULT---";
/**
 * The shell command run on the remote host. It is deliberately narrow for
 * privacy: it reports only this host's identity, OS and its own VNC displays. It
 * never enumerates listening ports or services. Sections, in order:
 *   1. the remote hostname,
 *   2. the OS id + version (for the RHEL7 advisory),
 *   3. this host's VNC session list (display + pid, no port column), and
 *   4. the per-display pid files that belong to THIS host only.
 *
 * The pid-file fallback is scoped to "~/.vnc/<hostname>:*.pid" so a shared
 * (e.g. NFS-mounted) ~/.vnc does not leak other machines' sessions, and each
 * pid file is emitted ONLY when its process is still alive ("kill -0"). On
 * modern hosts where "vncserver -list" is deprecated/limited (so the pid-file
 * path dominates), this stops a stale pid file left by a crashed or rebooted
 * session from being reported as a phantom display that has no server behind
 * it - which otherwise leads the user to a dead port.
 */
export function discoveryCommand(): string {
  // The list step is tolerant of the VNC flavour in use: classic TigerVNC/
  // TightVNC ship "vncserver", while modern TigerVNC (RHEL 8/9) may only ship
  // "tigervncserver". Either binary's "-list" output is parsed identically, and
  // on hosts where "-list" is deprecated/limited the pid-file section below is
  // the authoritative source of live displays.
  return (
    `echo ${HOST_MARKER}; hostname; ` +
    `echo ${OS_MARKER}; (. /etc/os-release 2>/dev/null; echo "$ID $VERSION_ID"); ` +
    `echo ${LIST_MARKER}; ` +
    `{ vncserver -list 2>/dev/null || tigervncserver -list 2>/dev/null; }; ` +
    `echo ${PIDFILE_MARKER}; ` +
    `for f in ~/.vnc/"$(hostname)":*.pid; do ` +
    `[ -e "$f" ] || continue; ` +
    `p=$(cat "$f" 2>/dev/null); ` +
    `[ -n "$p" ] && kill -0 "$p" 2>/dev/null && echo "$f"; ` +
    `done`
  );
}

/** Convert a display number to its conventional RFB port. */
function portForDisplay(display: number): number {
  return 5900 + display;
}

/**
 * Parse the VNC session-list section. The server prints a header followed by one
 * line per session. Depending on the server build the columns are either:
 *   :1            5901           12345       (display, RFB port, pid)
 * or, as seen on the target hosts:
 *   :1            12345                       (display, pid only - no port)
 * The RFB port is ALWAYS derived as 5900 + display (never read from the table,
 * because the second column there can be a process id). Header and decorative
 * lines that do not start with ":<n>" are ignored.
 */
function parseListSection(text: string): RemoteDisplay[] {
  const out: RemoteDisplay[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const m = /^:(\d+)\b(?:\s+(\d+))?/.exec(line);
    if (!m) {
      continue;
    }
    const display = Number(m[1]);
    if (!Number.isInteger(display) || display < 0 || display > 99) {
      continue;
    }
    // The trailing number, when present, is the process id.
    const pid = m[2] !== undefined ? Number(m[2]) : undefined;
    out.push({
      display,
      port: portForDisplay(display),
      pid: Number.isInteger(pid) ? pid : undefined,
      source: "list",
    });
  }
  return out;
}

/**
 * Parse the pid-file section. Each line is a path like:
 *   /home/user/.vnc/hostname:1.pid
 * The display number is taken from the ":N" before ".pid". The remote command
 * already scopes these to the current host AND filters out stale sessions
 * (only pid files whose process is alive are emitted), so no extra filtering is
 * needed here.
 */
function parsePidfileSection(text: string): RemoteDisplay[] {
  const out: RemoteDisplay[] = [];
  const seen = new Set<number>();
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const m = /:(\d+)\.pid\s*$/.exec(line);
    if (!m) {
      continue;
    }
    const display = Number(m[1]);
    if (!Number.isInteger(display) || display < 0 || display > 99 || seen.has(display)) {
      continue;
    }
    seen.add(display);
    out.push({ display, port: portForDisplay(display), source: "pidfile" });
  }
  return out;
}

/** Extract the single non-empty line in a marker-delimited section. */
function sectionLine(text: string, startMarker: string, endMarker?: string): string | undefined {
  const startIdx = text.indexOf(startMarker);
  if (startIdx === -1) {
    return undefined;
  }
  const from = startIdx + startMarker.length;
  const to = endMarker ? text.indexOf(endMarker, from) : -1;
  const slice = text.slice(from, to === -1 ? undefined : to);
  for (const raw of slice.split(/\r?\n/)) {
    const line = raw.trim();
    if (line) {
      return line;
    }
  }
  return undefined;
}

/** The remote hostname and OS, parsed from the discovery output. */
export interface RemoteHostInfo {
  hostname?: string;
  /** OS id, e.g. "rhel", "centos", "ubuntu". */
  osId?: string;
  /** OS major version, e.g. "7". */
  osVersion?: string;
}

/** Parse the host/OS preamble of the discovery output. */
export function parseHostInfo(text: string): RemoteHostInfo {
  const hostname = sectionLine(text, HOST_MARKER, OS_MARKER);
  const osLine = sectionLine(text, OS_MARKER, LIST_MARKER);
  let osId: string | undefined;
  let osVersion: string | undefined;
  if (osLine) {
    const parts = osLine.split(/\s+/).filter(Boolean);
    osId = parts[0]?.replace(/^"|"$/g, "") || undefined;
    osVersion = parts[1]?.replace(/^"|"$/g, "") || undefined;
  }
  return { hostname, osId, osVersion };
}

/**
 * Parse the discovery output into a sorted, de-duplicated list of displays. The
 * session list takes precedence over pid files for the same display (it proves a
 * live session and carries the pid); pid files are the fallback.
 */
export function parseDiscoveryOutput(text: string): RemoteDisplay[] {
  const listIdx = text.indexOf(LIST_MARKER);
  const pidIdx = text.indexOf(PIDFILE_MARKER);

  const listText =
    listIdx === -1
      ? ""
      : text.slice(listIdx + LIST_MARKER.length, pidIdx === -1 ? undefined : pidIdx);
  const pidText = pidIdx === -1 ? "" : text.slice(pidIdx + PIDFILE_MARKER.length);

  const byDisplay = new Map<number, RemoteDisplay>();
  for (const d of parsePidfileSection(pidText)) {
    byDisplay.set(d.display, d);
  }
  // List entries override pid-file entries (live session + real pid).
  for (const d of parseListSection(listText)) {
    byDisplay.set(d.display, d);
  }
  return [...byDisplay.values()].sort((a, b) => a.display - b.display);
}

export interface DiscoverySettings {
  sshPath: string;
  configPath: string;
  timeoutMs: number;
  hostKeyPolicy?: HostKeyPolicy;
  verbose?: boolean;
  /**
   * When set, SSH prompts (password/passphrase/host-key) are answered through
   * this environment via the SSH_ASKPASS bridge instead of failing fast. The
   * spawn keeps a hard timeout so a stuck prompt cannot hang forever.
   */
  askpassEnv?: NodeJS.ProcessEnv;
}

export interface DiscoveryResult {
  displays: RemoteDisplay[];
  /** The remote hostname and OS, when reported. */
  host: RemoteHostInfo;
  /** Raw combined stdout/stderr, for the diagnostics log. */
  log: string;
}

/**
 * Run the discovery command on the remote host over SSH and parse the result.
 * Rejects with a friendly message when SSH itself fails.
 */
export async function discoverDisplays(
  entry: SshHostEntry,
  settings: DiscoverySettings,
  onLog?: (line: string) => void
): Promise<DiscoveryResult> {
  try {
    return await discoverDisplaysOnce(entry, settings, onLog);
  } catch (err) {
    // A banner-exchange / handshake timeout on a multi-hop ProxyJump chain is
    // frequently transient (a jump host was momentarily busy). Retry exactly
    // once before surfacing the error, but only for that transient class so a
    // real auth/DNS failure still fails fast. Authentication errors are never
    // retried (a wrong password must not be replayed).
    //
    // Skip this retry when the host has a ProxyJump chain and we are still on
    // the key-only (BatchMode) probe: a password-based jump host cannot
    // authenticate unattended, so the probe will stall for the full connect
    // timeout again. The caller falls straight through to the askpass password
    // path instead, which is both faster and the only one that can succeed.
    const willFallBackToPassword = !settings.askpassEnv && !!entry.proxyJump;
    if (isTransientHandshakeError(err) && !willFallBackToPassword) {
      onLog?.("  Handshake did not complete in time; retrying once...");
      return discoverDisplaysOnce(entry, settings, onLog);
    }
    throw err;
  }
}

/** True for a transient SSH handshake failure worth one automatic retry. */
function isTransientHandshakeError(err: unknown): boolean {
  if (!(err instanceof SshTunnelError) || err.kind !== "handshake") {
    return false;
  }
  return /banner exchange|kex_exchange_identification|handshake .* did not finish|timed out/i.test(err.message);
}
function discoverDisplaysOnce(
  entry: SshHostEntry,
  settings: DiscoverySettings,
  onLog?: (line: string) => void
): Promise<DiscoveryResult> {
  return new Promise<DiscoveryResult>((resolve, reject) => {
    const args: string[] = [];
    if (settings.configPath) {
      args.push("-F", settings.configPath);
    }
    args.push(
      ...buildCommonSshOptions({
        hostKeyPolicy: settings.hostKeyPolicy,
        connectTimeoutMs: settings.timeoutMs,
        verbose: settings.verbose,
        // When the askpass bridge is active, SSH prompts are answered through
        // the UI, so batch mode must be OFF (otherwise ssh never calls askpass).
        // Without the bridge there is no console attached to this background
        // spawn, so a password prompt would hang forever; fail fast instead and
        // let the caller fall back to an interactive terminal.
        batchMode: !settings.askpassEnv,
      }),
      entry.alias,
      discoveryCommand()
    );

    onLog?.(`$ ${settings.sshPath} ${args.slice(0, -1).join(" ")} <discovery>`);

    let proc;
    try {
      proc = spawn(settings.sshPath, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: settings.askpassEnv ? { ...process.env, ...settings.askpassEnv } : process.env,
        // Detach from any controlling tty so ssh prefers SSH_ASKPASS.
        detached: false,
      });
    } catch (err) {
      reject(
        new SshTunnelError(
          `Could not start the SSH client ('${settings.sshPath}'). ${err instanceof Error ? err.message : String(err)}`,
          "spawn"
        )
      );
      return;
    }

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new SshTunnelError(`Timed out discovering VNC displays on '${entry.alias}'.`, "unreachable"));
    }, settings.timeoutMs + 5000);

    proc.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stdout += text;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) {
          onLog?.(line);
        }
      }
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) {
          onLog?.(line);
        }
      }
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(new SshTunnelError(`SSH failed for '${entry.alias}': ${err.message}`, "spawn"));
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      const log = stdout + (stderr ? `\n${stderr}` : "");
      if (code !== 0 && stdout.trim() === "") {
        reject(mapSshError(entry.alias, stderr, code));
        return;
      }
      resolve({ displays: parseDiscoveryOutput(stdout), host: parseHostInfo(stdout), log });
    });
  });
}

/** Outcome of a create-display attempt. */
export type CreateDisplayStatus = "created" | "exists" | "nopass" | "novncserver" | "error";

/** Parsed result of running the create-display command on the remote host. */
export interface CreateDisplayResult {
  status: CreateDisplayStatus;
  /** The display number that was created or found in use, when known. */
  display?: number;
  /** RFB/VNC TCP port (5900 + display), present when a display number is known. */
  port?: number;
  /** The remote hostname the command ran on (used to verify the right box). */
  hostname?: string;
  /** A human-readable detail for the error/status. */
  message?: string;
  /** Raw combined stdout/stderr, for the diagnostics log. */
  log?: string;
}

/**
 * The shell command that creates (or reports on) a VNC display on the remote
 * host. It runs on the SAME final host as discovery (ProxyJump resolves the
 * alias to the last hop), so a display is always created on the intended box.
 *
 * Behaviour, in order:
 *   1. If neither "vncserver" nor "tigervncserver" is on PATH -> report
 *      "novncserver" (nothing created).
 *   2. If "~/.vnc/passwd" is missing -> report "nopass" (a VNC password must be
 *      set first with "vncpasswd"; we never create one automatically).
 *   3. Choose a display: the requested one, or the lowest free number when none
 *      is given. "Free" means no live pid file for this host AND no /tmp X lock
 *      (the lock catches displays owned by OTHER users too).
 *   4. If the chosen display is already running (live pid file, or an X lock
 *      held by anyone) -> report "exists:N" without touching it.
 *   5. Otherwise run "<vncserver> :N"; on success report "created:N", else
 *      "error:<sanitised server output>".
 *
 * The pid-file glob is scoped to "~/.vnc/<hostname>:*.pid" for the same privacy
 * reasons as discovery.
 */
export function createDisplayCommand(display?: number): string {
  const req = Number.isInteger(display) ? String(display) : "";
  return (
    `echo ${CREATE_HOST_MARKER}; hostname; ` +
    `echo ${CREATE_RESULT_MARKER}; ` +
    // Resolve the VNC server binary in an OS-agnostic way: classic TigerVNC/
    // TightVNC provide "vncserver"; modern TigerVNC (RHEL 8/9) may only provide
    // "tigervncserver". Both accept the classic ":N" form used below.
    `vnc="$(command -v vncserver 2>/dev/null || command -v tigervncserver 2>/dev/null)"; ` +
    `if [ -z "$vnc" ]; then echo "novncserver"; exit 0; fi; ` +
    `if [ ! -f ~/.vnc/passwd ]; then echo "nopass"; exit 0; fi; ` +
    `hn="$(hostname)"; d="${req}"; ` +
    `if [ -z "$d" ]; then n=1; ` +
    `while { [ -e ~/.vnc/"$hn":$n.pid ] && kill -0 "$(cat ~/.vnc/"$hn":$n.pid 2>/dev/null)" 2>/dev/null; } || [ -e /tmp/.X$n-lock ]; do n=$((n+1)); done; ` +
    `d=$n; fi; ` +
    `if { [ -e ~/.vnc/"$hn":$d.pid ] && kill -0 "$(cat ~/.vnc/"$hn":$d.pid 2>/dev/null)" 2>/dev/null; } || [ -e /tmp/.X$d-lock ]; then echo "exists:$d"; exit 0; fi; ` +
    `o="$("$vnc" :$d 2>&1)"; rc=$?; ` +
    `if [ $rc -eq 0 ]; then echo "created:$d"; else echo "error:$(echo "$o" | tr '\\n\\t' '  ' | sed 's/[^ -~]//g')"; fi`
  );
}

/** Parse the output of {@link createDisplayCommand} into a structured result. */
export function parseCreateDisplayOutput(text: string): CreateDisplayResult {
  const hostname = sectionLine(text, CREATE_HOST_MARKER, CREATE_RESULT_MARKER);
  const line = sectionLine(text, CREATE_RESULT_MARKER);
  if (!line) {
    return { status: "error", hostname, message: "The remote host did not report a result." };
  }
  if (line === "novncserver") {
    return {
      status: "novncserver",
      hostname,
      message:
        "No VNC server ('vncserver' or 'tigervncserver') is installed on the remote host. Ask your administrator to install it.",
    };
  }
  if (line === "nopass") {
    return {
      status: "nopass",
      hostname,
      message: "No VNC password is set on the remote host. Run 'vncpasswd' there first, then try again.",
    };
  }
  const createdOrExists = /^(created|exists):(\d+)$/.exec(line);
  if (createdOrExists) {
    const status = createdOrExists[1] as "created" | "exists";
    const display = Number(createdOrExists[2]);
    return { status, display, port: portForDisplay(display), hostname };
  }
  const err = /^error:(.*)$/.exec(line);
  if (err) {
    return { status: "error", hostname, message: err[1].trim() || "vncserver failed to start the display." };
  }
  return { status: "error", hostname, message: line };
}

/**
 * Create (or report on) a VNC display on the remote host over SSH, reusing the
 * same spawn/askpass pattern as discovery. The command targets "entry.alias" so
 * ProxyJump resolves to the final host and the display is created there.
 */
export function createRemoteDisplay(
  entry: SshHostEntry,
  settings: DiscoverySettings,
  display?: number,
  onLog?: (line: string) => void
): Promise<CreateDisplayResult> {
  return new Promise<CreateDisplayResult>((resolve, reject) => {
    const args: string[] = [];
    if (settings.configPath) {
      args.push("-F", settings.configPath);
    }
    args.push(
      ...buildCommonSshOptions({
        hostKeyPolicy: settings.hostKeyPolicy,
        connectTimeoutMs: settings.timeoutMs,
        verbose: settings.verbose,
        batchMode: !settings.askpassEnv,
      }),
      entry.alias,
      createDisplayCommand(display)
    );

    onLog?.(`$ ${settings.sshPath} ${args.slice(0, -1).join(" ")} <create-display>`);

    let proc;
    try {
      proc = spawn(settings.sshPath, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: settings.askpassEnv ? { ...process.env, ...settings.askpassEnv } : process.env,
        detached: false,
      });
    } catch (err) {
      reject(
        new SshTunnelError(
          `Could not start the SSH client ('${settings.sshPath}'). ${err instanceof Error ? err.message : String(err)}`,
          "spawn"
        )
      );
      return;
    }

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new SshTunnelError(`Timed out creating a VNC display on '${entry.alias}'.`, "unreachable"));
    }, settings.timeoutMs + 5000);

    proc.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stdout += text;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) {
          onLog?.(line);
        }
      }
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stderr += text;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim()) {
          onLog?.(line);
        }
      }
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(new SshTunnelError(`SSH failed for '${entry.alias}': ${err.message}`, "spawn"));
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      const log = stdout + (stderr ? `\n${stderr}` : "");
      // The remote script always exits 0 and reports status on stdout; a
      // non-zero exit with no stdout means SSH itself failed (auth/network).
      if (code !== 0 && stdout.trim() === "") {
        reject(mapSshError(entry.alias, stderr, code));
        return;
      }
      resolve({ ...parseCreateDisplayOutput(stdout), log });
    });
  });
}
