import { Duplex } from "node:stream";
import { ByteStream } from "./byteStream";
import { vncAuthResponse } from "./auth/vncDesAuth";
import { negotiateVeNCrypt, veNCryptSubTypeName } from "./auth/venCrypt";
import { NegotiationResult, ProxySessionOptions, SecurityType } from "./types";

const RFB_VERSION_38 = "RFB 003.008\n";

const SECURITY_NAMES: Record<number, string> = {
  [SecurityType.Invalid]: "Invalid",
  [SecurityType.None]: "None",
  [SecurityType.VncAuth]: "VNC Authentication",
  [SecurityType.Tight]: "Tight",
  [SecurityType.VeNCrypt]: "VeNCrypt",
};

export function securityTypeName(type: number): string {
  return SECURITY_NAMES[type] ?? `Unknown(${type})`;
}

export interface ServerHandshakeResult {
  negotiation: NegotiationResult;
  /** The duplex to pipe to the viewer; TLS-wrapped when encryption was used. */
  pipeSocket: Duplex;
  /** Bytes buffered after the SecurityResult that must be forwarded first. */
  leftover: Buffer;
}

/** Parse the textual protocol version, e.g. "RFB 003.008". */
function parseVersion(buf: Buffer): { major: number; minor: number } {
  const text = buf.toString("ascii");
  const match = /RFB (\d{3})\.(\d{3})/.exec(text);
  if (!match) {
    throw new Error("Server did not send a valid RFB protocol version");
  }
  return { major: parseInt(match[1], 10), minor: parseInt(match[2], 10) };
}

/** Read and interpret the RFB SecurityResult, throwing on failure. */
async function readSecurityResult(stream: ByteStream): Promise<void> {
  const result = await stream.readU32();
  if (result === 0) {
    return;
  }
  // RFB 3.8 includes a human-readable reason string on failure.
  let reason = "authentication failed";
  try {
    const len = await stream.readU32();
    if (len > 0 && len < 4096) {
      reason = (await stream.read(len)).toString("utf8");
    }
  } catch {
    /* reason string is optional */
  }
  throw new Error(`Server rejected authentication: ${reason}`);
}

/**
 * Perform the full client-side RFB handshake against the remote VNC server:
 * protocol version, security negotiation, authentication, and SecurityResult.
 * Stops immediately before ClientInit so the viewer's own ClientInit can be
 * forwarded transparently.
 */
export async function serverHandshake(
  rawSocket: Duplex,
  options: ProxySessionOptions
): Promise<ServerHandshakeResult> {
  let stream = new ByteStream(rawSocket);
  let pipeSocket: Duplex = rawSocket;

  // 1. Protocol version.
  const versionBuf = await stream.read(12);
  const version = parseVersion(versionBuf);
  if (version.major !== 3) {
    throw new Error(`Unsupported RFB major version ${version.major}`);
  }
  // Offer 3.8 when the server is 3.7+, otherwise mirror the server.
  const useModern = version.minor >= 7;
  stream.write(useModern ? Buffer.from(RFB_VERSION_38, "ascii") : versionBuf);

  let chosen: SecurityType;

  if (useModern) {
    // 2. Server lists supported security types.
    const count = await stream.readU8();
    if (count === 0) {
      // Failure: a reason string follows. Bound the length so a hostile server
      // cannot force a huge allocation via the length prefix.
      let reason = "no security types offered";
      try {
        const len = await stream.readU32();
        if (len > 0 && len < 4096) {
          reason = (await stream.read(len)).toString("utf8");
        }
      } catch {
        /* optional */
      }
      throw new Error(`Server refused the connection: ${reason}`);
    }
    const typesBuf = await stream.read(count);
    const offered = Array.from(typesBuf.values());
    chosen = selectSecurityType(offered, options);
    stream.write(Buffer.from([chosen]));
  } else {
    // RFB 3.3: the server dictates a single security type as a U32.
    const type = await stream.readU32();
    chosen = type as SecurityType;
    if (chosen === SecurityType.Invalid) {
      throw new Error("Server reported an invalid security type");
    }
  }

  const negotiation: NegotiationResult = {
    chosenSecurity: chosen,
    encrypted: false,
  };

  switch (chosen) {
    case SecurityType.None:
      // No authentication exchange. Modern protocols still send SecurityResult.
      if (useModern) {
        await readSecurityResult(stream);
      }
      break;

    case SecurityType.VncAuth: {
      const challenge = await stream.read(16);
      const response = vncAuthResponse(options.credentials.password ?? "", challenge);
      stream.write(Buffer.from(response));
      await readSecurityResult(stream);
      break;
    }

    case SecurityType.VeNCrypt: {
      const outcome = await negotiateVeNCrypt(stream, rawSocket, options.host, {
        credentials: options.credentials,
        allowInsecure: options.allowInsecure,
        tlsRejectUnauthorized: options.tlsRejectUnauthorized,
        verifyServerCert: options.verifyServerCert,
      });
      stream = outcome.stream;
      pipeSocket = outcome.pipeSocket;
      negotiation.chosenSubType = outcome.subType;
      negotiation.encrypted = outcome.encrypted;
      await readSecurityResult(stream);
      break;
    }

    case SecurityType.Tight:
      throw new Error(
        "Tight security is not supported in this version. " +
          "Configure the server to offer VNC Authentication or VeNCrypt."
      );

    default:
      throw new Error(`Unsupported security type ${securityTypeName(chosen)}`);
  }

  const leftover = stream.release();
  return { negotiation, pipeSocket, leftover };
}

/** Choose the security type to use from those the server offers. */
function selectSecurityType(offered: number[], options: ProxySessionOptions): SecurityType {
  // Prefer encrypted, credential-matching VeNCrypt where available.
  if (offered.includes(SecurityType.VeNCrypt)) {
    return SecurityType.VeNCrypt;
  }
  if (offered.includes(SecurityType.VncAuth) && options.credentials.password) {
    return SecurityType.VncAuth;
  }
  if (offered.includes(SecurityType.None)) {
    if (!options.allowInsecure) {
      throw new Error(
        "Server offers no authentication. Enable insecure mode explicitly to connect."
      );
    }
    return SecurityType.None;
  }
  if (offered.includes(SecurityType.VncAuth)) {
    // Password is required but was not provided.
    return SecurityType.VncAuth;
  }
  const names = offered.map(securityTypeName).join(", ");
  throw new Error(`No supported security type. Server offered: ${names}`);
}

/**
 * Emulate an RFB 3.8 server toward the viewer (noVNC) using security type None.
 * Real authentication has already happened against the remote server, so the
 * viewer connects without ever seeing credentials.
 */
export async function clientHandshake(viewerSocket: Duplex): Promise<Buffer> {
  const stream = new ByteStream(viewerSocket);
  // 1. Announce protocol version.
  stream.write(Buffer.from(RFB_VERSION_38, "ascii"));
  // 2. Read the viewer's version (12 bytes).
  await stream.read(12);
  // 3. Offer a single security type: None.
  stream.write(Buffer.from([1, SecurityType.None]));
  // 4. Read the viewer's selection.
  const selected = await stream.readU8();
  if (selected !== SecurityType.None) {
    throw new Error("Viewer selected an unexpected security type");
  }
  // 5. SecurityResult: success.
  stream.write(Buffer.from([0, 0, 0, 0]));
  // Hand back any bytes (e.g. an early ClientInit) for forwarding.
  return stream.release();
}

export { veNCryptSubTypeName };
