/**
 * Shared types for the Vnc Studio proxy and connection layer.
 */

/**
 * Connection parameters required to reach a remote VNC server.
 * Credentials are held only in memory for the lifetime of a single
 * connection attempt and are never written to disk.
 */
export interface VncCredentials {
  /** Optional username, used by VeNCrypt Plain / PAM style authentication. */
  username?: string;
  /** Password used by VNC authentication and VeNCrypt Plain. */
  password?: string;
}

export interface VncTarget {
  host: string;
  port: number;
}

export interface ProxySessionOptions extends VncTarget {
  credentials: VncCredentials;
  /** Allow connecting when the server offers no auth / no encryption. */
  allowInsecure: boolean;
  /** Reject TLS certificates that cannot be verified. */
  tlsRejectUnauthorized: boolean;
  /**
   * Require the server to present a verifiable X509 certificate (no anonymous
   * TLS, no self-signed). When false the proxy permits anonymous/self-signed
   * TLS, which is encrypted but does not authenticate the server identity.
   */
  verifyServerCert?: boolean;
  /** Connection timeout in milliseconds. */
  connectTimeoutMs: number;
}

/**
 * The RFB security types defined by the protocol and the common extensions
 * used by enterprise X11 VNC servers.
 */
export enum SecurityType {
  Invalid = 0,
  None = 1,
  VncAuth = 2,
  Tight = 16,
  VeNCrypt = 19,
}

/**
 * VeNCrypt sub-types negotiated after the VeNCrypt security type is selected.
 */
export enum VeNCryptSubType {
  Plain = 256,
  TLSNone = 257,
  TLSVnc = 258,
  TLSPlain = 259,
  X509None = 260,
  X509Vnc = 261,
  X509Plain = 262,
}

export interface NegotiationResult {
  /** Security type chosen on the server connection. */
  chosenSecurity: SecurityType;
  /** VeNCrypt sub-type, when VeNCrypt was used. */
  chosenSubType?: VeNCryptSubType;
  /** Whether the established server link is encrypted (TLS). */
  encrypted: boolean;
}

export type ProxyStatus =
  | "idle"
  | "connecting"
  | "authenticating"
  | "connected"
  | "reconnecting"
  | "error"
  | "closed";

export interface ProxyEvent {
  status: ProxyStatus;
  message?: string;
  negotiation?: NegotiationResult;
}

/**
 * Result of a non-destructive probe against a VNC server, used by Doctor.
 */
export interface ProbeResult {
  host: string;
  port: number;
  reachable: boolean;
  tcpLatencyMs?: number;
  protocolVersion?: string;
  offeredSecurityTypes?: number[];
  offeredSecurityNames?: string[];
  veNCryptSubTypes?: number[];
  veNCryptSubTypeNames?: string[];
  encryptionAvailable?: boolean;
  authRequired?: boolean;
  warnings: string[];
  errors: string[];
}
