// Minimal OpenSSH client-config parser. It is intentionally narrow: it only
// extracts the information the extension needs to discover and drive tunnel
// hosts (HostName, User, Port, ProxyJump, LocalForward, DynamicForward,
// IdentityFile). The real `ssh` binary remains the source of truth for actually
// establishing connections, so this parser does not need to be exhaustive.
import { promises as fs } from "fs";
import * as os from "os";
import * as path from "path";

/** A single LocalForward declaration (-L bind:port:remote:remotePort). */
export interface SshForward {
  bindAddress: string;
  bindPort: number;
  remoteHost: string;
  remotePort: number;
}

/** A concrete (non-wildcard) Host block from the SSH config. */
export interface SshHostEntry {
  alias: string;
  hostName?: string;
  user?: string;
  port?: number;
  proxyJump?: string;
  identityFiles: string[];
  localForwards: SshForward[];
  dynamicForwards: number[];
}

export interface SshConfig {
  hosts: SshHostEntry[];
}

/** Default location of the user's SSH client config. */
export function defaultSshConfigPath(): string {
  return path.join(os.homedir(), ".ssh", "config");
}

/** Expand a leading ~ to the user's home directory. */
function expandHome(p: string): string {
  if (p === "~") {
    return os.homedir();
  }
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

function hasWildcard(pattern: string): boolean {
  return pattern.includes("*") || pattern.includes("?") || pattern.startsWith("!");
}

/** Split "host:port" (supporting [ipv6]:port) into its two parts. */
function splitHostPort(token: string): { host: string; port: number } | undefined {
  let host: string;
  let portStr: string;
  if (token.startsWith("[")) {
    const end = token.indexOf("]");
    if (end === -1) {
      return undefined;
    }
    host = token.slice(1, end);
    const rest = token.slice(end + 1);
    if (!rest.startsWith(":")) {
      return undefined;
    }
    portStr = rest.slice(1);
  } else {
    const idx = token.lastIndexOf(":");
    if (idx === -1) {
      return undefined;
    }
    host = token.slice(0, idx);
    portStr = token.slice(idx + 1);
  }
  const port = Number(portStr);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return undefined;
  }
  return { host, port };
}

/**
 * Parse a LocalForward value. OpenSSH accepts:
 *   LocalForward [bind:]port host:hostport
 * where the bind side may be just a port (binds to loopback).
 */
function parseLocalForward(value: string): SshForward | undefined {
  const parts = value.split(/\s+/).filter(Boolean);
  if (parts.length < 2) {
    return undefined;
  }
  const left = parts[0];
  const right = parts[1];

  let bindAddress = "127.0.0.1";
  let bindPort: number;
  const leftHostPort = splitHostPort(left);
  if (leftHostPort) {
    bindAddress = leftHostPort.host || "127.0.0.1";
    bindPort = leftHostPort.port;
  } else {
    const p = Number(left);
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      return undefined;
    }
    bindPort = p;
  }

  const target = splitHostPort(right);
  if (!target) {
    return undefined;
  }
  return { bindAddress, bindPort, remoteHost: target.host, remotePort: target.port };
}

interface MutableDefaults {
  user?: string;
  port?: number;
  identityFiles: string[];
}

/** Parse SSH config text into concrete host entries. */
export function parseSshConfig(text: string): SshConfig {
  const hosts: SshHostEntry[] = [];
  const defaults: MutableDefaults = { identityFiles: [] };

  // The entries the current Host block applies to. `null` means "ignore"
  // (a wildcard host pattern we do not list); `defaults` is signalled by
  // currentIsDefault.
  let currentEntries: SshHostEntry[] | null = null;
  let currentIsDefault = true; // lines before the first Host act as defaults

  const applyKeyword = (keyword: string, value: string): void => {
    const key = keyword.toLowerCase();
    const set = (fn: (e: SshHostEntry) => void): void => {
      if (currentIsDefault) {
        return; // handled separately below for the few keywords we track
      }
      if (currentEntries) {
        for (const e of currentEntries) {
          fn(e);
        }
      }
    };

    switch (key) {
      case "hostname":
        set((e) => (e.hostName = value));
        break;
      case "user":
        if (currentIsDefault) {
          defaults.user = value;
        } else {
          set((e) => (e.user = value));
        }
        break;
      case "port": {
        const p = Number(value);
        if (Number.isInteger(p)) {
          if (currentIsDefault) {
            defaults.port = p;
          } else {
            set((e) => (e.port = p));
          }
        }
        break;
      }
      case "proxyjump":
        set((e) => (e.proxyJump = value));
        break;
      case "identityfile":
        if (currentIsDefault) {
          defaults.identityFiles.push(expandHome(value));
        } else {
          set((e) => e.identityFiles.push(expandHome(value)));
        }
        break;
      case "localforward": {
        const fwd = parseLocalForward(value);
        if (fwd) {
          set((e) => e.localForwards.push(fwd));
        }
        break;
      }
      case "dynamicforward": {
        const p = Number(value.split(/\s+/)[0]);
        if (Number.isInteger(p)) {
          set((e) => e.dynamicForwards.push(p));
        }
        break;
      }
      default:
        break;
    }
  };

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    // Keyword and value may be separated by whitespace or '='.
    const eq = line.indexOf("=");
    const sp = line.search(/\s/);
    let keyword: string;
    let value: string;
    if (eq !== -1 && (sp === -1 || eq < sp)) {
      keyword = line.slice(0, eq).trim();
      value = line.slice(eq + 1).trim();
    } else if (sp !== -1) {
      keyword = line.slice(0, sp).trim();
      value = line.slice(sp + 1).trim();
    } else {
      keyword = line;
      value = "";
    }

    const key = keyword.toLowerCase();
    if (key === "host") {
      const patterns = value.split(/\s+/).filter(Boolean);
      if (patterns.includes("*")) {
        currentIsDefault = true;
        currentEntries = null;
        continue;
      }
      const concrete = patterns.filter((p) => !hasWildcard(p));
      if (concrete.length === 0) {
        // Wildcard-only block we do not list.
        currentIsDefault = false;
        currentEntries = null;
        continue;
      }
      currentIsDefault = false;
      currentEntries = concrete.map((alias) => {
        const entry: SshHostEntry = {
          alias,
          identityFiles: [],
          localForwards: [],
          dynamicForwards: [],
        };
        hosts.push(entry);
        return entry;
      });
      continue;
    }

    if (key === "match") {
      // We do not evaluate Match blocks; stop applying to a host until the next
      // Host line.
      currentIsDefault = false;
      currentEntries = null;
      continue;
    }

    applyKeyword(keyword, value);
  }

  // Merge defaults into each entry for the few inherited keywords.
  for (const entry of hosts) {
    if (entry.user === undefined && defaults.user !== undefined) {
      entry.user = defaults.user;
    }
    if (entry.port === undefined && defaults.port !== undefined) {
      entry.port = defaults.port;
    }
    for (const idf of defaults.identityFiles) {
      if (!entry.identityFiles.includes(idf)) {
        entry.identityFiles.push(idf);
      }
    }
  }

  return { hosts };
}

/** Load and parse the SSH config from disk. Missing file yields no hosts. */
export async function loadSshConfig(configPath?: string): Promise<SshConfig> {
  const target = configPath && configPath.trim() ? expandHome(configPath.trim()) : defaultSshConfigPath();
  try {
    const text = await fs.readFile(target, "utf8");
    return parseSshConfig(text);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { hosts: [] };
    }
    throw err;
  }
}

/** Hosts that declare at least one LocalForward (i.e. expose a VNC tunnel). */
export function tunnelHosts(config: SshConfig): SshHostEntry[] {
  return config.hosts.filter((h) => h.localForwards.length > 0);
}

/**
 * Concrete, reachable hosts: those with an explicit HostName or a ProxyJump
 * chain. These are the machines the user can SSH into and discover a VNC
 * display on, regardless of whether they declared a LocalForward.
 */
export function realHosts(config: SshConfig): SshHostEntry[] {
  return config.hosts.filter((h) => !!h.hostName || !!h.proxyJump);
}

/** The primary local forward used to reach the tunneled service. */
export function primaryForward(entry: SshHostEntry): SshForward | undefined {
  return entry.localForwards[0];
}

// ---------------------------------------------------------------------------
// Writing: add / update / delete a single Host block while leaving the rest of
// the config (comments, formatting, other blocks, global defaults) untouched.
// The real ssh binary stays the source of truth; we only edit declared values.
//
// The visual editor round-trips EVERY directive of a host (not a fixed subset),
// so saving never drops keywords it does not specially understand, such as
// ProxyCommand, DynamicForward or ForwardAgent.
// ---------------------------------------------------------------------------

/** One raw "Keyword value" line inside a Host block (value may be empty). */
export interface SshDirective {
  keyword: string;
  value: string;
}

/** A hop in a ProxyJump chain: [user@]host[:port]. */
export interface SshHop {
  user?: string;
  host: string;
  port?: number;
}

/**
 * The full, editable representation of one Host block: its alias, an optional
 * group label (persisted as a leading "# VncStudio-Group:" comment), and the
 * ordered list of every directive it declares.
 */
export interface SshHostEdit {
  alias: string;
  group?: string;
  directives: SshDirective[];
}

const HOST_RE = /^\s*host\b/i;
const GROUP_RE = /^\s*#\s*VncStudio-Group:\s*(.*)$/i;

/** True if a config line opens a Host block matching exactly `alias`. */
function isHostLineFor(line: string, alias: string): boolean {
  if (!HOST_RE.test(line)) {
    return false;
  }
  const value = line.replace(/^\s*host\b/i, "").trim();
  return value.split(/\s+/).filter(Boolean).includes(alias);
}

/** Split a raw config line into its keyword and value (whitespace or '='). */
function splitDirective(raw: string): SshDirective {
  const line = raw.trim();
  const eq = line.indexOf("=");
  const sp = line.search(/\s/);
  if (eq !== -1 && (sp === -1 || eq < sp)) {
    return { keyword: line.slice(0, eq).trim(), value: line.slice(eq + 1).trim() };
  }
  if (sp !== -1) {
    return { keyword: line.slice(0, sp).trim(), value: line.slice(sp + 1).trim() };
  }
  return { keyword: line, value: "" };
}

/**
 * Parse the config into editable host records, including every directive and
 * the Vnc Studio group label. Concrete single-alias hosts only (wildcard-only and
 * the global "Host *" block are skipped, as they are not per-machine entries).
 */
export function parseHostsForEdit(text: string): SshHostEdit[] {
  const result: SshHostEdit[] = [];
  let pendingGroup: string | undefined;
  let current: SshHostEdit | undefined;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const groupMatch = line.match(GROUP_RE);
    if (groupMatch) {
      pendingGroup = groupMatch[1].trim() || undefined;
      continue;
    }
    if (HOST_RE.test(line)) {
      const value = line.replace(/^\s*host\b/i, "").trim();
      const aliases = value.split(/\s+/).filter(Boolean);
      const concrete = aliases.filter((a) => !hasWildcard(a));
      if (concrete.length === 1 && aliases.length === 1) {
        current = { alias: concrete[0], group: pendingGroup, directives: [] };
        result.push(current);
      } else {
        current = undefined;
      }
      pendingGroup = undefined;
      continue;
    }
    if (/^\s*match\b/i.test(line)) {
      current = undefined;
      pendingGroup = undefined;
      continue;
    }
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (current) {
      const directive = splitDirective(raw);
      if (directive.keyword) {
        current.directives.push(directive);
      }
    }
  }
  return result;
}

/** Distinct group labels currently present, sorted, for the editor's picker. */
export function listGroups(text: string): string[] {
  const set = new Set<string>();
  for (const host of parseHostsForEdit(text)) {
    if (host.group && host.group.trim()) {
      set.add(host.group.trim());
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

/** Values inherited by every host from the global "Host *" block (and any
 *  pre-Host lines). The editor shows these so a user sees which key/user a host
 *  actually uses when its own block does not set them. */
export interface SshGlobalDefaults {
  identityFiles: string[];
  user?: string;
  port?: number;
}

export function globalDefaults(text: string): SshGlobalDefaults {
  const out: SshGlobalDefaults = { identityFiles: [] };
  // Lines before the first Host, plus any "Host *" block, act as defaults.
  let inDefault = true;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (HOST_RE.test(line)) {
      const patterns = line.replace(/^\s*host\b/i, "").trim().split(/\s+/).filter(Boolean);
      inDefault = patterns.includes("*");
      continue;
    }
    if (/^\s*match\b/i.test(line)) {
      inDefault = false;
      continue;
    }
    if (!inDefault) {
      continue;
    }
    const { keyword, value } = splitDirective(raw);
    const kl = keyword.toLowerCase();
    if (kl === "identityfile" && value) {
      // Keep the value exactly as written (e.g. "~/.ssh/id_ed25519") so the UI
      // shows the same short path the user has in their config rather than an
      // expanded, machine-specific absolute path.
      out.identityFiles.push(value);
    } else if (kl === "user" && value) {
      out.user = value;
    } else if (kl === "port") {
      const p = Number(value);
      if (Number.isInteger(p)) {
        out.port = p;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Validation, key discovery and forward helpers used by the visual editor.
// ---------------------------------------------------------------------------

/** A Host alias: no whitespace or control characters (ssh treats it as a token).
 *  Wildcards are allowed because a user may legitimately alias with * or ?. */
const ALIAS_RE = /^[A-Za-z0-9._@%*?!:+\-/]+$/;
/** An SSH keyword is a single alphanumeric/hyphen token. */
const KEYWORD_RE = /^[A-Za-z][A-Za-z0-9-]*$/;

/** Throw if a value contains a CR or LF (which would inject config lines). */
function assertNoLineBreak(field: string, value: string): void {
  if (/[\r\n]/.test(value)) {
    throw new Error(`${field} must not contain a line break.`);
  }
}

/** Throw if an alias is empty, contains whitespace, or has a line break. */
function assertNoInjection(field: string, value: string): void {
  const v = (value ?? "").trim();
  if (!v) {
    throw new Error(`${field} is required.`);
  }
  assertNoLineBreak(field, value);
  if (/\s/.test(v) || !ALIAS_RE.test(v)) {
    throw new Error(`${field} "${v}" contains characters that are not allowed.`);
  }
}

/** Throw if a keyword is not a single valid SSH directive token. */
function assertKeyword(keyword: string): void {
  if (!KEYWORD_RE.test(keyword)) {
    throw new Error(`"${keyword}" is not a valid SSH directive name.`);
  }
}

/** Validate a host alias for the editor. Returns a message, or undefined when
 *  the alias is acceptable, so callers can surface it without try/catch. */
export function validateAlias(alias: string): string | undefined {
  try {
    assertNoInjection("Host alias", alias);
    return undefined;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * List the private keys found in the user's ~/.ssh directory: files that have a
 * matching ".pub" sibling, excluding config, known_hosts and backups. Returned
 * in the short "~/.ssh/<name>" form so they can be written to the config as-is.
 * Missing directory or read errors yield an empty list (never throws).
 */
export async function listSshKeys(sshDir?: string): Promise<string[]> {
  const dir = sshDir && sshDir.trim() ? sshDir.trim() : path.join(os.homedir(), ".ssh");
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return [];
  }
  const names = new Set(entries);
  const skip = /^(config|known_hosts|authorized_keys)/i;
  const keys: string[] = [];
  for (const name of entries) {
    if (name.endsWith(".pub") || name.endsWith(".bak") || skip.test(name)) {
      continue;
    }
    // A private key is recognised by having a matching public-key sibling.
    if (names.has(`${name}.pub`)) {
      keys.push(`~/.ssh/${name}`);
    }
  }
  return keys.sort((a, b) => a.localeCompare(b));
}

/** The three user-facing parts of a LocalForward ("<localPort> <bind>:<remotePort>"). */
export interface LocalForwardParts {
  localPort: string;
  bindAddress: string;
  remotePort: string;
}

/** Split a LocalForward value into its three editor fields. Best-effort: an
 *  unparseable value is returned with the whole thing in remotePort so nothing
 *  is silently lost. */
export function splitLocalForward(value: string): LocalForwardParts {
  const empty: LocalForwardParts = { localPort: "", bindAddress: "localhost", remotePort: "" };
  const v = (value || "").trim();
  if (!v) {
    return empty;
  }
  const fwd = parseLocalForward(v);
  if (!fwd) {
    return { localPort: "", bindAddress: "localhost", remotePort: v };
  }
  return {
    localPort: String(fwd.bindPort),
    bindAddress: fwd.bindAddress === "127.0.0.1" ? "localhost" : fwd.bindAddress,
    remotePort: `${fwd.remoteHost}:${fwd.remotePort}`,
  };
}

/** Recombine the three editor fields into a LocalForward value, or "" when the
 *  local port is blank. The remote side may be a bare port (assumed localhost)
 *  or "host:port". */
export function joinLocalForward(parts: LocalForwardParts): string {
  const localPort = (parts.localPort || "").trim();
  if (!localPort) {
    return "";
  }
  const bind = (parts.bindAddress || "").trim() || "localhost";
  let remote = (parts.remotePort || "").trim();
  if (!remote) {
    return "";
  }
  if (!remote.includes(":")) {
    remote = `localhost:${remote}`;
  }
  // A loopback bind is the ssh default, so leave it implicit to keep the value
  // short and readable ("5917 localhost:5995" rather than "localhost:5917 ...").
  const isLoopback = bind === "localhost" || bind === "127.0.0.1";
  const left = isLoopback ? localPort : `${bind}:${localPort}`;
  return `${left} ${remote}`;
}

/** Render an editable host back into config text (group marker + directives). */
function renderHostBlock(edit: SshHostEdit): string {
  // Defence in depth: a value carrying a newline would inject arbitrary config
  // lines when written to ~/.ssh/config. The editor validates on save, but we
  // also refuse it here so no code path can smuggle extra directives in.
  assertNoInjection("Host alias", edit.alias);
  if (edit.group) {
    assertNoLineBreak("Group", edit.group);
  }
  const out: string[] = [];
  if (edit.group && edit.group.trim()) {
    // The group is written inside a comment; strip any '#' games and breaks.
    out.push(`# VncStudio-Group: ${edit.group.trim().replace(/[\r\n]+/g, " ")}`);
  }
  out.push(`Host ${edit.alias.trim()}`);
  for (const d of edit.directives) {
    const keyword = (d.keyword ?? "").trim();
    if (!keyword) {
      continue;
    }
    assertKeyword(keyword);
    const value = (d.value ?? "").trim();
    assertNoLineBreak(`${keyword} value`, value);
    out.push(value ? `  ${keyword} ${value}` : `  ${keyword}`);
  }
  return out.join("\n");
}

/**
 * Split the config text into the lines that belong to a single Host block, so
 * an edit replaces only that block. Returns the start index and the end index
 * (exclusive). A negative start means the alias is not present.
 */
function findHostBlock(lines: string[], alias: string): { start: number; end: number } {
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (isHostLineFor(lines[i], alias)) {
      start = i;
      break;
    }
  }
  if (start === -1) {
    return { start: -1, end: -1 };
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (HOST_RE.test(lines[i]) || /^\s*match\b/i.test(lines[i])) {
      end = i;
      break;
    }
  }
  // Leave trailing blank lines and comments with the following block, not this
  // one, so editing a host never eats a comment that introduces the next host.
  while (end > start + 1 && /^\s*(#|$)/.test(lines[end - 1])) {
    end--;
  }
  return { start, end };
}

/** Add a new Host block, or replace the matching one. Pure string transform. */
export function upsertHostBlock(text: string, edit: SshHostEdit): string {
  const block = renderHostBlock(edit);
  const lines = text.length ? text.split(/\r?\n/) : [];
  const { start, end } = findHostBlock(lines, edit.alias);
  if (start === -1) {
    const sep = text.trim().length ? "\n\n" : "";
    return `${text.replace(/\s*$/, "")}${sep}${block}\n`;
  }
  // Replace any existing group-marker comment(s) directly above the Host line
  // so the host's group can be changed or cleared in place.
  let realStart = start;
  while (realStart > 0 && GROUP_RE.test(lines[realStart - 1])) {
    realStart--;
  }
  const before = lines.slice(0, realStart);
  const after = lines.slice(end);
  return [...before, ...block.split("\n"), ...after].join("\n");
}

/** Remove the Host block for `alias` (and its group marker). Pure transform. */
export function deleteHostBlock(text: string, alias: string): string {
  const lines = text.split(/\r?\n/);
  const { start, end } = findHostBlock(lines, alias);
  if (start === -1) {
    return text;
  }
  let realStart = start;
  while (realStart > 0 && GROUP_RE.test(lines[realStart - 1])) {
    realStart--;
  }
  const out = [...lines.slice(0, realStart), ...lines.slice(end)];
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/** Parse a ProxyJump value ("u1@h1:port,u2@h2") into ordered hops. */
export function parseProxyJump(value: string): SshHop[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((token) => {
      let user: string | undefined;
      let rest = token;
      const at = token.lastIndexOf("@");
      if (at !== -1) {
        user = token.slice(0, at);
        rest = token.slice(at + 1);
      }
      const hp = splitHostPort(rest);
      if (hp) {
        return { user, host: hp.host, port: hp.port };
      }
      return { user, host: rest };
    });
}

/** Serialize ordered hops back into a ProxyJump value. */
export function serializeProxyJump(hops: SshHop[]): string {
  return hops
    .filter((h) => h.host && h.host.trim())
    .map((h) => {
      const user = h.user && h.user.trim() ? `${h.user.trim()}@` : "";
      const port = h.port ? `:${h.port}` : "";
      return `${user}${h.host.trim()}${port}`;
    })
    .join(",");
}

/**
 * Write the SSH config to disk, after copying the previous file to a timestamped
 * .bak. Creates the .ssh directory with 0700 and the file with 0600 if missing.
 */
export async function writeSshConfig(configPath: string | undefined, text: string): Promise<void> {
  const target = configPath && configPath.trim() ? expandHome(configPath.trim()) : defaultSshConfigPath();
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  try {
    const backup = `${target}.${new Date().toISOString().replace(/[:.]/g, "-")}.bak`;
    await fs.copyFile(target, backup);
    // The backup holds the same sensitive data as the config (key paths,
    // ProxyJump hosts). copyFile inherits the umask, so lock it down to 0600 to
    // match the main file and avoid exposing it to other local users.
    try {
      await fs.chmod(backup, 0o600);
    } catch {
      /* chmod may be a no-op / unsupported on some platforms (e.g. Windows) */
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
  const normalized = text.endsWith("\n") ? text : `${text}\n`;
  await fs.writeFile(target, normalized, { mode: 0o600 });
}
