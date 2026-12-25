/**
 * Standalone proxy host.
 *
 * This process is spawned by the extension using the user's system Node runtime
 * (OpenSSL) rather than running inside the VS Code extension host
 * (Electron/BoringSSL). Anonymous VeNCrypt TLS relies on ADH/AECDH cipher
 * suites that BoringSSL does not support, so the TLS-terminating proxy must run
 * where OpenSSL is available.
 *
 * Protocol over stdio:
 *   - The parent writes a single JSON line to stdin: the ProxySessionOptions.
 *   - This process writes newline-delimited JSON messages to stdout:
 *       { "type": "endpoint", "url", "port", "token" }
 *       { "type": "event", "status", "message"?, "negotiation"? }
 *       { "type": "fatal", "message" }
 *   - Diagnostic log lines are written to stderr.
 *   - Closing stdin or sending SIGTERM stops the proxy and exits.
 */
import * as readline from "node:readline";
import { VncProxy } from "./vncProxy";
import { ProxyEvent, ProxySessionOptions } from "./types";
import { logger } from "../log/logger";

// Route logger output to stderr so stdout carries only the IPC protocol.
logger.initialize({
  appendLine: (line: string) => process.stderr.write(line + "\n"),
  show: () => undefined,
} as unknown as Parameters<typeof logger.initialize>[0]);

function send(message: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function fatal(message: string): never {
  send({ type: "fatal", message });
  process.exit(1);
}

async function main(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin });
  let options: ProxySessionOptions | undefined;

  for await (const line of rl) {
    if (line.trim().length === 0) {
      continue;
    }
    options = JSON.parse(line) as ProxySessionOptions;
    break;
  }
  rl.close();

  if (!options) {
    fatal("No session options were provided");
  }

  if (options.credentials?.password) {
    logger.registerSecret(options.credentials.password);
  }

  const proxy = new VncProxy(options);
  proxy.on("event", (event: ProxyEvent) => {
    send({ type: "event", ...event });
    if (event.status === "closed" || event.status === "error") {
      // Allow the message to flush, then exit so the parent can clean up.
      setTimeout(() => process.exit(0), 50);
    }
  });

  const shutdown = (): void => {
    try {
      proxy.stop();
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  // When the parent closes the pipe, end the session.
  process.stdin.on("close", shutdown);

  try {
    const endpoint = await proxy.start();
    send({ type: "endpoint", url: endpoint.url, port: endpoint.port, token: endpoint.token });
  } catch (err) {
    fatal(err instanceof Error ? err.message : String(err));
  }
}

main().catch((err) => fatal(err instanceof Error ? err.message : String(err)));
