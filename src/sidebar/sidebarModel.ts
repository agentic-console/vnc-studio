// Pure, dependency-free helpers for the Vnc Studio sidebar webview. Kept free of
// any VS Code imports so the grouping and formatting logic can be unit-tested.

export interface SshHostLike {
  alias: string;
  hostName?: string;
  proxyJump?: string;
  group?: string;
}

export interface SshGroupView<T extends SshHostLike> {
  /** Group label shown in the section header. */
  label: string;
  /** One of the known icon keys the webview knows how to draw. */
  icon: "pinned" | "globe" | "server" | "folder";
  hosts: T[];
}

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/** True when the string looks like a bare IPv4 literal (e.g. 192.0.2.37). */
export function isIpLiteral(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  if (!IPV4_RE.test(value)) {
    return false;
  }
  return value.split(".").every((part) => {
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

/** The address shown as a host's subtitle: its HostName, else the alias. */
export function hostTarget<T extends SshHostLike>(entry: T): string {
  return entry.hostName ?? entry.alias;
}

/**
 * Groups SSH hosts for display. Ordering: a "Pinned" group first (for aliases
 * the user pinned), then any explicit config groups (sorted), then the
 * address-type fallbacks for ungrouped hosts: "Network" (IPv4 target),
 * "Hosts" (named target) and "Others" (anything else). Empty groups are
 * omitted.
 */
export function categorizeSshHosts<T extends SshHostLike>(
  hosts: T[],
  pinned: ReadonlySet<string>
): SshGroupView<T>[] {
  const pinnedHosts: T[] = [];
  const configGroups = new Map<string, T[]>();
  const network: T[] = [];
  const named: T[] = [];
  const others: T[] = [];

  for (const h of hosts) {
    if (pinned.has(h.alias)) {
      pinnedHosts.push(h);
      continue;
    }
    const group = h.group && h.group.trim() ? h.group.trim() : undefined;
    if (group) {
      const list = configGroups.get(group) ?? [];
      list.push(h);
      configGroups.set(group, list);
      continue;
    }
    const target = hostTarget(h);
    if (isIpLiteral(target)) {
      network.push(h);
    } else if (h.hostName) {
      named.push(h);
    } else {
      others.push(h);
    }
  }

  const result: SshGroupView<T>[] = [];
  if (pinnedHosts.length) {
    result.push({ label: "Pinned", icon: "pinned", hosts: pinnedHosts });
  }
  for (const label of [...configGroups.keys()].sort((a, b) => a.localeCompare(b))) {
    result.push({ label, icon: "folder", hosts: configGroups.get(label) as T[] });
  }
  if (network.length) {
    result.push({ label: "Network", icon: "globe", hosts: network });
  }
  if (named.length) {
    result.push({ label: "Hosts", icon: "server", hosts: named });
  }
  if (others.length) {
    result.push({ label: "Others", icon: "folder", hosts: others });
  }
  return result;
}

/** A VNC port in the 59xx range is shown as its display number (":95"). */
export function portDisplay(port: number): string {
  return port >= 5900 && port < 6000 ? `:${port - 5900}` : `:${port}`;
}

/** Compact relative time such as "just now", "2h ago", "1d ago". */
export function relativeTime(then: number | undefined, now: number = Date.now()): string {
  if (!then) {
    return "";
  }
  const secs = Math.max(0, Math.floor((now - then) / 1000));
  if (secs < 45) {
    return "just now";
  }
  const mins = Math.floor(secs / 60);
  if (mins < 60) {
    return `${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  if (days < 30) {
    return `${days}d ago`;
  }
  const months = Math.floor(days / 30);
  if (months < 12) {
    return `${months}mo ago`;
  }
  return `${Math.floor(months / 12)}y ago`;
}

/** Escapes text for safe interpolation into HTML (also used for attributes). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
