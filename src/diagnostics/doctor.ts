import * as net from "node:net";
import { spawn } from "node:child_process";
import { ByteStream } from "../proxy/byteStream";
import { securityTypeName } from "../proxy/rfbHandshake";
import { veNCryptSubTypeName } from "../proxy/auth/venCrypt";
import { ProbeResult, SecurityType, VeNCryptSubType } from "../proxy/types";

const ENCRYPTED_SUBTYPES = new Set<number>([
  VeNCryptSubType.TLSNone,
  VeNCryptSubType.TLSVnc,
  VeNCryptSubType.TLSPlain,
  VeNCryptSubType.X509None,
  VeNCryptSubType.X509Vnc,
  VeNCryptSubType.X509Plain,
]);

/**
 * Non-destructive diagnostic probe. Connects, reads the protocol version and
 * offered security types (including VeNCrypt sub-types), then disconnects
 * without authenticating. Used by the Doctor command to report readiness.
 */
export async function probe(host: string, port: number, timeoutMs: number): Promise<ProbeResult> {
  const result: ProbeResult = {
    host,
    port,
    reachable: false,
    warnings: [],
    errors: [],
  };

  const started = Date.now();
  let socket: net.Socket | undefined;

  try {
    socket = await connectWithTimeout(host, port, timeoutMs);
    result.reachable = true;
    result.tcpLatencyMs = Date.now() - started;

    const stream = new ByteStream(socket);

    // Protocol version.
    const versionBuf = await stream.read(12);
    const versionText = versionBuf.toString("ascii").trim();
    result.protocolVersion = versionText;
    const match = /RFB (\d{3})\.(\d{3})/.exec(versionText);
    if (!match) {
      result.errors.push("Server did not present a valid RFB version banner.");
      return result;
    }
    const minor = parseInt(match[2], 10);

    if (minor >= 7) {
      stream.write(Buffer.from("RFB 003.008\n", "ascii"));
      const count = await stream.readU8();
      if (count === 0) {
        result.errors.push("Server offered no security types (connection refused).");
        return result;
      }
      const typesBuf = await stream.read(count);
      const offered = Array.from(typesBuf.values());
      result.offeredSecurityTypes = offered;
      result.offeredSecurityNames = offered.map(securityTypeName);
      result.authRequired = !offered.includes(SecurityType.None);
      result.encryptionAvailable = offered.includes(SecurityType.VeNCrypt);

      if (offered.includes(SecurityType.VeNCrypt)) {
        await probeVeNCrypt(stream, result);
      }

      if (offered.includes(SecurityType.None)) {
        result.warnings.push("Server allows connections with no authentication.");
      }
      if (!result.encryptionAvailable) {
        result.warnings.push("Server does not offer encryption (VeNCrypt). Traffic would be unencrypted.");
      }
      if (offered.includes(SecurityType.Tight)) {
        result.warnings.push("Server offers Tight security, which this version does not use for authentication.");
      }
    } else {
      // RFB 3.3: the server dictates a single security type.
      stream.write(Buffer.from(versionBuf));
      const type = await stream.readU32();
      result.offeredSecurityTypes = [type];
      result.offeredSecurityNames = [securityTypeName(type)];
      result.authRequired = type !== SecurityType.None;
      result.encryptionAvailable = false;
      result.warnings.push("Server uses legacy RFB 3.3 with no encryption support.");
    }

    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!result.reachable) {
      result.errors.push(`Could not reach ${host}:${port} - ${message}`);
    } else {
      result.errors.push(`Probe failed after connecting - ${message}`);
    }
    return result;
  } finally {
    socket?.destroy();
  }
}

async function probeVeNCrypt(stream: ByteStream, result: ProbeResult): Promise<void> {
  // Select VeNCrypt and read the sub-type list without authenticating.
  stream.write(Buffer.from([SecurityType.VeNCrypt]));
  const version = await stream.read(2);
  if (version[0] !== 0 || version[1] !== 2) {
    result.warnings.push(`Unexpected VeNCrypt version ${version[0]}.${version[1]}.`);
    return;
  }
  stream.write(Buffer.from([0, 2]));
  const ack = await stream.readU8();
  if (ack !== 0) {
    result.warnings.push("Server rejected VeNCrypt version negotiation during probe.");
    return;
  }
  const count = await stream.readU8();
  if (count < 1) {
    result.warnings.push("Server offered no VeNCrypt sub-types.");
    return;
  }
  const listBuf = await stream.read(count * 4);
  const subTypes: number[] = [];
  for (let i = 0; i < count; i++) {
    subTypes.push(listBuf.readUInt32BE(i * 4));
  }
  result.veNCryptSubTypes = subTypes;
  result.veNCryptSubTypeNames = subTypes.map(veNCryptSubTypeName);
  result.encryptionAvailable = subTypes.some((s) => ENCRYPTED_SUBTYPES.has(s));
  if (!result.encryptionAvailable) {
    result.warnings.push("VeNCrypt is offered but only with unencrypted Plain authentication.");
  }
}

function connectWithTimeout(host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  return new Promise<net.Socket>((resolve, reject) => {
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`timed out after ${timeoutMs} ms`));
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

/** Render a probe result as a readable multi-line report. */
export function formatProbeReport(result: ProbeResult): string {
  const lines: string[] = [];
  lines.push(`Vnc Studio Doctor report for ${result.host}:${result.port}`);
  lines.push("".padEnd(48, "-"));
  lines.push(`Reachable:        ${result.reachable ? "yes" : "no"}`);
  if (result.tcpLatencyMs !== undefined) {
    lines.push(`TCP latency:      ${result.tcpLatencyMs} ms`);
  }
  if (result.protocolVersion) {
    lines.push(`Protocol:         ${result.protocolVersion}`);
  }
  if (result.offeredSecurityNames) {
    lines.push(`Security types:   ${result.offeredSecurityNames.join(", ")}`);
  }
  if (result.veNCryptSubTypeNames) {
    lines.push(`VeNCrypt types:   ${result.veNCryptSubTypeNames.join(", ")}`);
  }
  if (result.authRequired !== undefined) {
    lines.push(`Auth required:    ${result.authRequired ? "yes" : "no"}`);
  }
  if (result.encryptionAvailable !== undefined) {
    lines.push(`Encryption:       ${result.encryptionAvailable ? "available" : "not available"}`);
  }
  if (result.warnings.length > 0) {
    lines.push("");
    lines.push("Warnings:");
    for (const w of result.warnings) {
      lines.push(`  - ${w}`);
    }
  }
  if (result.errors.length > 0) {
    lines.push("");
    lines.push("Errors:");
    for (const e of result.errors) {
      lines.push(`  - ${e}`);
    }
  }
  lines.push("");
  lines.push(
    result.errors.length === 0
      ? "Result: server is reachable and ready for a connection attempt."
      : "Result: issues detected. See errors above for remediation."
  );
  return lines.join("\n");
}

export interface NodeRuntimeReport {
  ok: boolean;
  version?: string;
  opensslSupportsAnonTls: boolean;
  report: string;
}

/**
 * Verify that a usable system Node.js runtime is available for the proxy child
 * process. The extension falls back to VS Code's bundled runtime for plain,
 * SSH-tunneled and X509 connections, so a system Node is only required for
 * anonymous VeNCrypt TLS (Electron / BoringSSL cannot perform anonymous TLS).
 * Returns a human-readable report.
 */
export function checkNodeRuntime(nodePath: string): Promise<NodeRuntimeReport> {
  return new Promise<NodeRuntimeReport>((resolve) => {
    const lines: string[] = [];
    lines.push("Vnc Studio Doctor: Node.js runtime");
    lines.push("".padEnd(48, "-"));

    const script =
      "const v=process.versions;process.stdout.write(JSON.stringify({node:v.node,openssl:v.openssl}));";

    let stdout = "";
    let stderr = "";
    let child;
    try {
      child = spawn(nodePath, ["-e", script], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      lines.push(`Node executable:  ${nodePath}`);
      lines.push(`Status:           NOT FOUND (${err instanceof Error ? err.message : String(err)})`);
      lines.push("");
      lines.push("Plain, SSH-tunneled and X509 connections use VS Code's bundled runtime");
      lines.push("automatically. Only anonymous VeNCrypt TLS needs a system Node.js on PATH");
      lines.push("(or set vncStudio.nodePath to the full path of node(.exe)).");
      resolve({ ok: false, opensslSupportsAnonTls: false, report: lines.join("\n") });
      return;
    }

    const timer = setTimeout(() => {
      child.kill();
    }, 5000);

    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      lines.push(`Node executable:  ${nodePath}`);
      lines.push(`Status:           NOT FOUND (${err.message})`);
      lines.push("");
      lines.push("Plain, SSH-tunneled and X509 connections use VS Code's bundled runtime");
      lines.push("automatically. Only anonymous VeNCrypt TLS needs a system Node.js on PATH");
      lines.push("(or set vncStudio.nodePath to the full path of node(.exe)).");
      resolve({ ok: false, opensslSupportsAnonTls: false, report: lines.join("\n") });
    });
    child.on("close", () => {
      clearTimeout(timer);
      let version: string | undefined;
      let openssl = "";
      try {
        const parsed = JSON.parse(stdout) as { node: string; openssl: string };
        version = parsed.node;
        openssl = parsed.openssl;
      } catch {
        /* fall through */
      }
      if (!version) {
        lines.push(`Node executable:  ${nodePath}`);
        lines.push(`Status:           could not determine version`);
        if (stderr.trim()) {
          lines.push(`Detail:           ${stderr.trim().split("\n")[0]}`);
        }
        resolve({ ok: false, opensslSupportsAnonTls: false, report: lines.join("\n") });
        return;
      }
      // BoringSSL reports openssl as "0.0.0"; real OpenSSL reports e.g. "3.x".
      const major = parseInt(openssl.split(".")[0] ?? "0", 10);
      const anonTls = major >= 1;
      lines.push(`Node executable:  ${nodePath}`);
      lines.push(`Node version:     v${version}`);
      lines.push(`OpenSSL:          ${openssl || "unknown"}`);
      lines.push(`Anonymous TLS:    ${anonTls ? "supported" : "NOT supported"}`);
      if (!anonTls) {
        lines.push("");
        lines.push("This runtime cannot perform anonymous/self-signed TLS handshakes.");
        lines.push("Anonymous VeNCrypt sessions need a standard OpenSSL Node.js build; other");
        lines.push("connection types work with the bundled runtime.");
      }
      resolve({ ok: anonTls, version, opensslSupportsAnonTls: anonTls, report: lines.join("\n") });
    });
  });
}
