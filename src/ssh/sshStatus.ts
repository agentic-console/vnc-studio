// Shared SSH session status types. Kept in a dependency-free module so both the
// connection manager and the sidebar view can use them without importing any
// tree/webview code.

/**
 * Lifecycle state of a host's SSH session:
 *   idle          - no session; click to connect
 *   connecting    - establishing SSH/tunnel/VNC
 *   connected     - live session; offer disconnect
 *   reconnecting  - connection dropped, retrying automatically
 *   interrupted   - reconnection failed/stopped; offer reconnect or close
 */
export type SshConnectStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "interrupted";

export type SshConnectStatusLookup = (alias: string) => SshConnectStatus;

export function sshStatusLabel(status: SshConnectStatus): string {
  switch (status) {
    case "connecting":
      return "connecting";
    case "connected":
      return "connected";
    case "reconnecting":
      return "reconnecting";
    case "interrupted":
      return "interrupted";
    default:
      return "idle";
  }
}
