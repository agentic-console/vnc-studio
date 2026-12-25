import * as tls from "node:tls";
import { Duplex } from "node:stream";
import { ByteStream } from "../byteStream";
import { vncAuthResponse } from "./vncDesAuth";
import { VeNCryptSubType, VncCredentials } from "../types";

export interface VeNCryptOptions {
  credentials: VncCredentials;
  allowInsecure: boolean;
  tlsRejectUnauthorized: boolean;
  /**
   * Require a verifiable X509 server certificate. When true, anonymous TLS
   * sub-types are refused and certificate verification is enforced.
   */
  verifyServerCert?: boolean;
}

/**
 * Sentinel prefix on the error thrown when the current runtime cannot perform
 * anonymous VeNCrypt TLS (BoringSSL / VS Code's bundled runtime). The extension
 * host matches on this marker to offer a one-time "Install Node.js" prompt.
 */
export const ANON_TLS_UNSUPPORTED_MARKER = "[ANON_TLS_UNSUPPORTED]";

export interface VeNCryptOutcome {
  subType: VeNCryptSubType;
  encrypted: boolean;
  /** The stream to continue reading from after negotiation (TLS-wrapped when applicable). */
  stream: ByteStream;
  /** The duplex to pipe once the handshake completes (TLS socket or raw socket). */
  pipeSocket: Duplex;
}

const SUBTYPE_NAMES: Record<number, string> = {
  [VeNCryptSubType.Plain]: "Plain",
  [VeNCryptSubType.TLSNone]: "TLS+None",
  [VeNCryptSubType.TLSVnc]: "TLS+VNC",
  [VeNCryptSubType.TLSPlain]: "TLS+Plain",
  [VeNCryptSubType.X509None]: "X509+None",
  [VeNCryptSubType.X509Vnc]: "X509+VNC",
  [VeNCryptSubType.X509Plain]: "X509+Plain",
};

export function veNCryptSubTypeName(subType: number): string {
  return SUBTYPE_NAMES[subType] ?? `Unknown(${subType})`;
}

function isTls(subType: VeNCryptSubType): boolean {
  return subType !== VeNCryptSubType.Plain;
}

function usesPlain(subType: VeNCryptSubType): boolean {
  return (
    subType === VeNCryptSubType.Plain ||
    subType === VeNCryptSubType.TLSPlain ||
    subType === VeNCryptSubType.X509Plain
  );
}

function usesVncAuth(subType: VeNCryptSubType): boolean {
  return subType === VeNCryptSubType.TLSVnc || subType === VeNCryptSubType.X509Vnc;
}

/**
 * Choose the strongest sub-type we can satisfy from those the server offers.
 * Preference order favours encryption, then matches the credentials we have.
 */
export function chooseSubType(
  offered: number[],
  options: VeNCryptOptions
): VeNCryptSubType | undefined {
  const hasUser = !!options.credentials.username;
  const hasPass = !!options.credentials.password;

  // When the user requires a verified certificate, only X509 sub-types are
  // acceptable; anonymous TLS does not authenticate the server.
  const x509Only = !!options.verifyServerCert;

  // Encrypted options first. Within encryption, prefer the auth flavour that
  // matches the credentials supplied by the user.
  const encryptedPreference: VeNCryptSubType[] = [];
  if (hasUser) {
    encryptedPreference.push(VeNCryptSubType.X509Plain);
    if (!x509Only) {
      encryptedPreference.push(VeNCryptSubType.TLSPlain);
    }
  }
  if (hasPass) {
    encryptedPreference.push(VeNCryptSubType.X509Vnc);
    if (!x509Only) {
      encryptedPreference.push(VeNCryptSubType.TLSVnc);
    }
  }
  encryptedPreference.push(VeNCryptSubType.X509None, VeNCryptSubType.X509Plain, VeNCryptSubType.X509Vnc);
  if (!x509Only) {
    encryptedPreference.push(VeNCryptSubType.TLSNone, VeNCryptSubType.TLSPlain, VeNCryptSubType.TLSVnc);
  }

  for (const candidate of encryptedPreference) {
    if (offered.includes(candidate)) {
      return candidate;
    }
  }

  // Unencrypted Plain is only acceptable with an explicit insecure opt-in and
  // never when certificate verification is required.
  if (!x509Only && options.allowInsecure && offered.includes(VeNCryptSubType.Plain)) {
    return VeNCryptSubType.Plain;
  }

  return undefined;
}

/**
 * Run the VeNCrypt negotiation after the outer security type 19 has been
 * selected. On success the returned stream is positioned immediately before the
 * RFB SecurityResult, with TLS already established when applicable.
 */
export async function negotiateVeNCrypt(
  stream: ByteStream,
  rawSocket: Duplex,
  host: string,
  options: VeNCryptOptions
): Promise<VeNCryptOutcome> {
  // Step 1: server VeNCrypt version (major, minor).
  const version = await stream.read(2);
  if (version[0] !== 0 || version[1] !== 2) {
    throw new Error(`Unsupported VeNCrypt version ${version[0]}.${version[1]}`);
  }
  // Step 2: agree on version 0.2.
  stream.write(Buffer.from([0, 2]));
  // Step 3: server acknowledges the version (0 = ok).
  const versionAck = await stream.readU8();
  if (versionAck !== 0) {
    throw new Error("Server rejected the VeNCrypt version");
  }
  // Step 4: list of available sub-types.
  const count = await stream.readU8();
  if (count < 1) {
    throw new Error("Server offered no VeNCrypt sub-types");
  }
  const listBuf = await stream.read(count * 4);
  const offered: number[] = [];
  for (let i = 0; i < count; i++) {
    offered.push(listBuf.readUInt32BE(i * 4));
  }

  const chosen = chooseSubType(offered, options);
  if (chosen === undefined) {
    const names = offered.map(veNCryptSubTypeName).join(", ");
    throw new Error(
      `No supported VeNCrypt sub-type. Server offered: ${names}. ` +
        `Provide matching credentials or enable insecure mode if appropriate.`
    );
  }

  // Step 5: select the sub-type.
  const sel = Buffer.alloc(4);
  sel.writeUInt32BE(chosen, 0);
  stream.write(sel);

  // Step 6: server acknowledges the sub-type (1 = continue).
  const subAck = await stream.readU8();
  if (subAck !== 1) {
    throw new Error(`Server rejected VeNCrypt sub-type ${veNCryptSubTypeName(chosen)}`);
  }

  let activeStream = stream;
  let pipeSocket: Duplex = rawSocket;
  let encrypted = false;

  if (isTls(chosen)) {
    const tlsSocket = await upgradeToTls(stream, rawSocket, host, chosen, options);
    activeStream = new ByteStream(tlsSocket);
    pipeSocket = tlsSocket;
    encrypted = true;
  }

  // Step 7: inner authentication carried over the (optionally encrypted) link.
  if (usesPlain(chosen)) {
    await sendPlainCredentials(activeStream, options.credentials);
  } else if (usesVncAuth(chosen)) {
    await performVncAuth(activeStream, options.credentials);
  }
  // "None" sub-types require no further exchange before the SecurityResult.

  return { subType: chosen, encrypted, stream: activeStream, pipeSocket };
}

/** Upgrade the raw connection to TLS, bridging any buffered bytes. */
function upgradeToTls(
  stream: ByteStream,
  rawSocket: Duplex,
  host: string,
  subType: VeNCryptSubType,
  options: VeNCryptOptions
): Promise<tls.TLSSocket> {
  // Stop the byte reader and recover anything already buffered so it can be
  // replayed into the TLS layer.
  const leftover = stream.release();

  // A bridge duplex lets us re-inject buffered bytes and then continue
  // streaming from the underlying socket into the TLS engine.
  const bridge = new Duplex({
    read() {
      /* data is pushed from the socket listener */
    },
    write(chunk, _enc, cb) {
      rawSocket.write(chunk as Buffer, cb);
    },
  });
  rawSocket.on("data", (d: Buffer) => bridge.push(d));
  rawSocket.on("end", () => bridge.push(null));
  rawSocket.on("error", (e: Error) => bridge.destroy(e));
  if (leftover.length > 0) {
    bridge.push(leftover);
  }

  const anonymous =
    subType === VeNCryptSubType.TLSNone ||
    subType === VeNCryptSubType.TLSVnc ||
    subType === VeNCryptSubType.TLSPlain;

  // Defensive: anonymous TLS can never satisfy certificate verification.
  if (anonymous && options.verifyServerCert) {
    return Promise.reject(
      new Error(
        "Certificate verification is required but the server only offers anonymous TLS. " +
          "Disable 'Require verified server certificate' for this connection to proceed."
      )
    );
  }

  // Only send SNI for real host names. RFC 6066 forbids IP literals as SNI and
  // Node ignores them with a deprecation warning.
  const isIpLiteral = /^[0-9.]+$/.test(host) || host.includes(":");

  const enforceCert = !!options.verifyServerCert || options.tlsRejectUnauthorized;

  const tlsOptions: tls.ConnectionOptions = {
    socket: bridge,
    rejectUnauthorized: enforceCert,
    minVersion: "TLSv1.2",
  };
  if (!isIpLiteral) {
    tlsOptions.servername = host;
  }

  if (anonymous) {
    // Anonymous TLS (no server certificate) uses ADH / AECDH cipher suites.
    // These are excluded from OpenSSL's "ALL" set and only exist in TLS 1.2 and
    // earlier, so they must be requested explicitly and the version capped at
    // 1.2 (TLS 1.3 has no anonymous suites). Certificate verification cannot
    // apply when the server presents no certificate.
    //
    // BoringSSL (VS Code's bundled runtime) lacks these anonymous suites
    // entirely, so fail fast with a recognizable marker. The extension host
    // detects the marker and offers to install a system Node.js (OpenSSL),
    // which is the only runtime that can negotiate anonymous VeNCrypt TLS.
    const opensslMajor = parseInt((process.versions.openssl ?? "0").split(".")[0] ?? "0", 10);
    if (!(opensslMajor >= 1)) {
      return Promise.reject(
        new Error(
          `${ANON_TLS_UNSUPPORTED_MARKER} This server uses anonymous VeNCrypt TLS, which requires a ` +
            "system Node.js runtime with OpenSSL. VS Code's bundled runtime cannot negotiate " +
            "anonymous TLS ciphers. Install Node.js (or set vncStudio.nodePath) and reconnect."
        )
      );
    }
    tlsOptions.ciphers = "AECDH:ADH:@SECLEVEL=0";
    tlsOptions.maxVersion = "TLSv1.2";
    tlsOptions.rejectUnauthorized = false;
    (tlsOptions as tls.ConnectionOptions).checkServerIdentity = () => undefined;
  } else {
    // X509: a server certificate is presented. Self-signed certificates are
    // common, so identity checking is relaxed unless the user opts in to
    // verification (verifyServerCert or tlsRejectUnauthorized).
    tlsOptions.checkServerIdentity = enforceCert ? tls.checkServerIdentity : () => undefined;
  }

  return new Promise<tls.TLSSocket>((resolve, reject) => {
    const socket = tls.connect(tlsOptions, () => {
      socket.removeListener("error", reject);
      resolve(socket);
    });
    socket.once("error", reject);
  });
}

/** Send VeNCrypt Plain credentials (username and password, length-prefixed). */
async function sendPlainCredentials(stream: ByteStream, creds: VncCredentials): Promise<void> {
  const user = Buffer.from(creds.username ?? "", "utf8");
  const pass = Buffer.from(creds.password ?? "", "utf8");
  const header = Buffer.alloc(8);
  header.writeUInt32BE(user.length, 0);
  header.writeUInt32BE(pass.length, 4);
  stream.write(Buffer.concat([header, user, pass]));
}

/** Perform a standard VNC DES challenge inside the tunnel. */
async function performVncAuth(stream: ByteStream, creds: VncCredentials): Promise<void> {
  const challenge = await stream.read(16);
  const response = vncAuthResponse(creds.password ?? "", challenge);
  stream.write(Buffer.from(response));
}
