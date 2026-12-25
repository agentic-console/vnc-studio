// SSH tunnel error types and stderr-to-message mapping. Kept free of any
// vscode imports so it can be unit tested in a plain Node context.

export type TunnelErrorKind =
  | "auth"
  | "handshake"
  | "dns"
  | "unreachable"
  | "portInUse"
  | "noForward"
  | "forwardFailed"
  | "jumpFailed"
  | "spawn"
  | "unknown";

export class SshTunnelError extends Error {
  constructor(message: string, public readonly kind: TunnelErrorKind) {
    super(message);
    this.name = "SshTunnelError";
  }
}

/** Translate ssh stderr into a friendly, actionable error. */
export function mapSshError(alias: string, stderr: string, exitCode: number | null): SshTunnelError {
  const who = alias ? ` for '${alias}'` : "";
  const text = stderr.trim();
  const lastLine = text.split(/\r?\n/).filter(Boolean).pop() || "";

  if (/permission denied|publickey|password|authentication failed/i.test(text)) {
    return new SshTunnelError(
      `SSH authentication failed${who}. Ensure your key is loaded (ssh-add) and authorized on the target and every ` +
        `ProxyJump hop, or use the interactive terminal to enter a password/passphrase. (${lastLine})`,
      "auth"
    );
  }
  if (/could not resolve hostname|name or service not known|nodename nor servname/i.test(text)) {
    return new SshTunnelError(
      `Could not resolve a host in the SSH path${who}. Check the HostName/ProxyJump entries. (${lastLine})`,
      "dns"
    );
  }
  // Banner exchange / key exchange never completed: TCP connected, but the peer
  // did not send its SSH identification string in time. On a multi-hop
  // ProxyJump/ProxyCommand chain this is almost always a slow or overloaded
  // jump host, or a jump host that needs a password we could not supply while
  // running non-interactively (BatchMode). The handshake through the bastions
  // did not finish inside the window. Checked before the generic timeout branch
  // because the text also contains "timed out". Note: our ConnectTimeout only
  // applies to the outer ssh; nested ProxyCommand hops keep their own timeouts,
  // so raising the extension timeout helps only the final leg.
  if (/banner exchange|kex_exchange_identification|remote host identification/i.test(text)) {
    return new SshTunnelError(
      `The SSH handshake${who} did not finish in time (banner exchange timed out). This usually means a ` +
        `jump host in your ProxyJump chain is slow, overloaded, briefly unreachable, or needs a password. ` +
        `Try again, raise "vncStudio.sshConnectTimeoutMs", store the jump-host password in Edit Host, and verify ` +
        `the chain from a terminal (e.g. run 'ssh ${alias || "<host>"}') to see how long it takes. (${lastLine})`,
      "handshake"
    );
  }
  if (
    /operation timed out|connection timed out|timed out|no route to host|network is unreachable|connection refused/i.test(
      text
    )
  ) {
    return new SshTunnelError(
      `A host in the SSH path${who} is unreachable. A jump host may be down or you may be off the network. (${lastLine})`,
      "unreachable"
    );
  }
  if (/bind|address already in use|forwarding/i.test(text)) {
    return new SshTunnelError(`A local forward port${who} is already in use. (${lastLine})`, "portInUse");
  }
  const detail = lastLine || (exitCode !== null ? `ssh exited with code ${exitCode}` : "the SSH process ended");
  return new SshTunnelError(`Could not establish the SSH tunnel${who}. ${detail}`, "unknown");
}

/**
 * Detect a port-forwarding failure in ssh's stderr. This is distinct from an
 * authentication or reachability problem: the SSH login itself succeeded (so the
 * local listener is bound), but the forwarded channel to the remote VNC port
 * could not be opened. OpenSSH reports these on its standard error even at the
 * default log level, so we can turn them into an accurate, actionable message
 * instead of wrongly blaming the remote vncserver.
 *
 * Returns undefined when no forwarding-specific marker is present, so callers can
 * fall back to their existing handling.
 */
export function mapForwardError(
  alias: string,
  stderr: string,
  remotePort?: number
): SshTunnelError | undefined {
  const who = alias ? ` to '${alias}'` : "";
  const portText = remotePort ? ` (remote port ${remotePort})` : "";
  const text = stderr.trim();
  const lastLine = text.split(/\r?\n/).filter(Boolean).pop() || "";

  // A ProxyJump hop itself could not be reached or authenticated, so the SSH
  // path never completed. This is distinct from a forward being refused at the
  // final host: here an intermediate bastion is the problem.
  if (/proxyjump|stdio forward(ing)? failed|jump host|hostname .* could not be resolved|bastion/i.test(text)) {
    return new SshTunnelError(
      `Could not reach the jump host on the way${who}. A bastion in your ProxyJump chain is down, ` +
        `unreachable, or refused the login. Verify the jump host is online and your key is authorized on it, ` +
        `or use Open SSH Terminal to test the path. (${lastLine})`,
      "jumpFailed"
    );
  }

  // The remote sshd (or a jump host) forbids TCP forwarding outright.
  if (/administratively prohibited|forwarding not permitted|forwarding is disabled|open failed: administratively/i.test(text)) {
    return new SshTunnelError(
      `Connected over SSH${who}, but TCP port forwarding is not allowed. A host in the path has ` +
        `AllowTcpForwarding disabled in its sshd configuration, so the VNC port cannot be tunnelled. ` +
        `Ask the administrator to permit forwarding, or use Open SSH Terminal to work on the host directly. (${lastLine})`,
      "forwardFailed"
    );
  }

  // The forward reached the remote, but nothing accepted the connection on the
  // target loopback port: the VNC server is not listening where expected.
  if (/open failed: connect failed|connect_to .* port .*: failed|channel \d+: open failed|connection refused/i.test(text)) {
    return new SshTunnelError(
      `Connected over SSH${who}, but the forward to the VNC port${portText} was refused. ` +
        `The VNC server may be bound to a different interface, or that display is not running. ` +
        `Confirm the display number and that the server listens on the remote's localhost. (${lastLine})`,
      "forwardFailed"
    );
  }

  return undefined;
}
