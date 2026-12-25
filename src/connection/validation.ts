/**
 * Pure input-validation helpers shared by dialogs and command handlers. Kept
 * free of any VS Code dependency so they can be unit tested directly.
 */

/** Validate a host name or IP address. Returns an error string or undefined. */
export function validateHost(value: string): string | undefined {
  const v = value.trim();
  if (v.length === 0) {
    return "Host is required";
  }
  if (/\s/.test(v)) {
    return "Host cannot contain spaces";
  }
  // Accept IPv4, bracketed IPv6, or a DNS host name.
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  const hostname = /^(?=.{1,253}$)([a-zA-Z0-9_](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9_])?)(\.[a-zA-Z0-9_](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9_])?)*$/;
  const ipv6 = /^\[?[0-9a-fA-F:]+\]?$/;
  const m = ipv4.exec(v);
  if (m) {
    if (m.slice(1).every((o) => Number(o) >= 0 && Number(o) <= 255)) {
      return undefined;
    }
    return "Each IPv4 octet must be between 0 and 255";
  }
  if (ipv6.test(v) && v.includes(":")) {
    return undefined;
  }
  if (hostname.test(v)) {
    return undefined;
  }
  return "Enter a valid host name or IP address";
}

/** Validate a TCP port. Returns an error string or undefined. */
export function validatePort(value: string): string | undefined {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0 || n > 65535) {
    return "Enter a valid port (1-65535)";
  }
  return undefined;
}

/** Validate a profile name. */
export function validateProfileName(value: string): string | undefined {
  const v = value.trim();
  if (v.length === 0) {
    return "Name is required";
  }
  if (v.length > 60) {
    return "Name must be 60 characters or fewer";
  }
  return undefined;
}

/**
 * Map a VNC display number to its conventional TCP port (5900 + display) when
 * the user types a small number, otherwise return the value unchanged. Helps
 * users who think in displays (":95") rather than ports.
 */
export function displayToPort(value: string): number {
  const n = Number(value);
  if (Number.isInteger(n) && n >= 0 && n < 100) {
    return 5900 + n;
  }
  return n;
}
