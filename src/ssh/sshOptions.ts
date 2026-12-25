// Shared builders for the common OpenSSH command-line options used by both the
// tunnel manager and the VNC display discovery. Keeping these in one place means
// host-key policy, keep-alive and timeout behaviour stay consistent across every
// ssh invocation the extension makes.
//
// This module is intentionally free of vscode and child_process imports so it
// can be unit tested in isolation.

/** How unknown/changed host keys are handled. Mirrors OpenSSH's option values. */
export type HostKeyPolicy = "accept-new" | "yes" | "accept-all";

export interface CommonSshOptions {
  /** Host-key acceptance policy. Defaults to "accept-new". */
  hostKeyPolicy?: HostKeyPolicy;
  /** Per-connection timeout in milliseconds (converted to ssh ConnectTimeout). */
  connectTimeoutMs?: number;
  /** Add "-v" for verbose ssh diagnostics. */
  verbose?: boolean;
  /**
   * Forbid every interactive prompt (BatchMode=yes). Used for background spawns
   * that have no console: a password prompt there would hang forever, so we fail
   * fast instead and fall back to an interactive terminal. Set false for the
   * terminal path where the user can actually answer prompts.
   */
  batchMode?: boolean;
  /** Keep-alive interval in seconds. Defaults to 30. */
  serverAliveIntervalSec?: number;
  /** Keep-alive count before disconnect. Defaults to 3. */
  serverAliveCountMax?: number;
}

/** Translate the friendly host-key policy to OpenSSH's StrictHostKeyChecking value. */
function strictHostKeyValue(policy: HostKeyPolicy): string {
  switch (policy) {
    case "yes":
      // Refuse anything not already in known_hosts (most strict).
      return "yes";
    case "accept-all":
      // Trust on first use and silently accept changed keys (least strict).
      return "accept-new";
    case "accept-new":
    default:
      // Trust unknown hosts on first use, but still reject changed keys.
      return "accept-new";
  }
}

/**
 * Build the array of "-o KEY=VALUE" (and "-v") options common to every ssh call.
 * The caller appends connection-specific arguments (-N/-T, -F, -L, the alias and
 * any remote command) around these.
 */
export function buildCommonSshOptions(options: CommonSshOptions = {}): string[] {
  const policy = options.hostKeyPolicy ?? "accept-new";
  const connectTimeoutSec = Math.max(1, Math.round((options.connectTimeoutMs ?? 20000) / 1000));
  const aliveInterval = options.serverAliveIntervalSec ?? 30;
  const aliveCount = options.serverAliveCountMax ?? 3;

  const args: string[] = [];
  if (options.verbose) {
    args.push("-v");
  }
  if (options.batchMode) {
    args.push("-o", "BatchMode=yes");
  }
  args.push(
    "-o",
    `StrictHostKeyChecking=${strictHostKeyValue(policy)}`,
    "-o",
    `ConnectTimeout=${connectTimeoutSec}`,
    "-o",
    `ServerAliveInterval=${aliveInterval}`,
    "-o",
    `ServerAliveCountMax=${aliveCount}`
  );
  // "accept-all" additionally tolerates a changed key without aborting. We keep
  // this opt-in because it weakens MITM protection.
  if (policy === "accept-all") {
    args.push("-o", "UpdateHostKeys=yes");
  }
  return args;
}
