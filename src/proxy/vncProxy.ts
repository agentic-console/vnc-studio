import * as net from "node:net";
import * as crypto from "node:crypto";
import { AddressInfo } from "node:net";
import { Duplex } from "node:stream";
import { EventEmitter } from "node:events";
import { WebSocketServer, WebSocket, createWebSocketStream } from "ws";
import { serverHandshake, clientHandshake, securityTypeName, veNCryptSubTypeName } from "./rfbHandshake";
import { ProxyEvent, ProxySessionOptions } from "./types";
import { logger } from "../log/logger";

export interface ProxyEndpoint {
  /** Loopback WebSocket URL the viewer should connect to. */
  url: string;
  /** One-time token that authorizes the viewer connection. */
  token: string;
  /** Ephemeral loopback port. */
  port: number;
}

/**
 * Auth-terminating VNC proxy. It accepts a single loopback WebSocket connection
 * from the viewer, performs the real (and possibly encrypted) authentication
 * against the remote server, then transparently pipes the RFB stream between
 * the two. The viewer never sees credentials and never speaks TLS itself.
 */
export class VncProxy extends EventEmitter {
  private wss: WebSocketServer | undefined;
  private serverSocket: Duplex | undefined;
  private viewerSocket: Duplex | undefined;
  private rawServerSocket: net.Socket | undefined;
  private token = "";
  private closed = false;
  private viewerConnected = false;

  constructor(private readonly options: ProxySessionOptions) {
    super();
  }

  private emitEvent(event: ProxyEvent): void {
    this.emit("event", event);
  }

  /** Start the loopback WebSocket server and return its endpoint. */
  start(): Promise<ProxyEndpoint> {
    this.token = crypto.randomBytes(24).toString("hex");
    return new Promise<ProxyEndpoint>((resolve, reject) => {
      const wss = new WebSocketServer({
        host: "127.0.0.1",
        port: 0,
        perMessageDeflate: false,
        // Accept the legacy "binary" sub-protocol that some viewers request.
        handleProtocols: (protocols: Set<string>) =>
          protocols.has("binary") ? "binary" : false,
        maxPayload: 64 * 1024 * 1024,
      });
      this.wss = wss;

      wss.on("listening", () => {
        const address = wss.address() as AddressInfo;
        resolve({
          url: `ws://127.0.0.1:${address.port}/?token=${this.token}`,
          token: this.token,
          port: address.port,
        });
      });

      wss.on("error", (err) => {
        logger.error("Proxy server error", err);
        reject(err);
      });

      wss.on("connection", (ws, req) => this.handleViewer(ws, req.url ?? ""));
    });
  }

  private validateToken(url: string): boolean {
    try {
      const parsed = new URL(url, "http://127.0.0.1");
      const supplied = parsed.searchParams.get("token") ?? "";
      // Constant-time comparison to avoid token guessing via timing.
      const a = Buffer.from(supplied);
      const b = Buffer.from(this.token);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {
      return false;
    }
  }

  private async handleViewer(ws: WebSocket, url: string): Promise<void> {
    if (this.closed) {
      ws.close();
      return;
    }
    if (!this.validateToken(url)) {
      logger.warn("Rejected viewer connection with an invalid token");
      ws.close(1008, "unauthorized");
      return;
    }
    if (this.viewerConnected) {
      // Only one viewer per session.
      ws.close(1013, "session in use");
      return;
    }
    this.viewerConnected = true;

    const viewerStream = createWebSocketStream(ws, { decodeStrings: false });
    this.viewerSocket = viewerStream;
    viewerStream.on("error", (err) => {
      logger.error("Viewer stream error", err);
      this.teardown("viewer stream error");
    });

    try {
      await this.connectAndPipe(viewerStream);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger.error(`Connection failed: ${message}`);
      this.emitEvent({ status: "error", message });
      this.teardown(message);
      ws.close();
    }
  }

  private connectAndPipe(viewerStream: Duplex): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.emitEvent({ status: "connecting", message: `Connecting to ${this.options.host}:${this.options.port}` });

      const socket = net.connect({ host: this.options.host, port: this.options.port });
      this.rawServerSocket = socket;

      // A single deadline covers both the TCP connect and the RFB handshake.
      // Through an SSH tunnel the local connect succeeds instantly even when no
      // VNC server is listening on the remote end, so without covering the
      // handshake the negotiation would otherwise hang forever.
      let settled = false;
      const timeout = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        socket.destroy();
        reject(
          new Error(
            `No response from the VNC server at ${this.options.host}:${this.options.port} ` +
              `(timed out after ${this.options.connectTimeoutMs} ms).`
          )
        );
      }, this.options.connectTimeoutMs);

      socket.once("error", (err) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timeout);
        reject(err);
      });

      socket.once("connect", async () => {
        try {
          this.emitEvent({ status: "authenticating", message: "Negotiating security" });

          const result = await serverHandshake(socket, this.options);
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timeout);
          const securityLabel = result.negotiation.chosenSubType
            ? `${securityTypeName(result.negotiation.chosenSecurity)} / ${veNCryptSubTypeName(result.negotiation.chosenSubType)}`
            : securityTypeName(result.negotiation.chosenSecurity);
          logger.info(
            `Authenticated using ${securityLabel}` +
              (result.negotiation.encrypted ? " (encrypted)" : " (not encrypted)")
          );

          // Emulate the server toward the viewer with security None.
          const viewerLeftover = await clientHandshake(viewerStream);

          this.serverSocket = result.pipeSocket;

          // Forward any bytes buffered during the handshakes, then pipe.
          if (result.leftover.length > 0) {
            viewerStream.write(result.leftover);
          }
          if (viewerLeftover.length > 0) {
            result.pipeSocket.write(viewerLeftover);
          }

          this.pipe(viewerStream, result.pipeSocket);

          this.emitEvent({ status: "connected", negotiation: result.negotiation });
          resolve();
        } catch (err) {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timeout);
          reject(err);
        }
      });
    });
  }

  /** Bidirectional raw forwarding between the viewer and the server. */
  private pipe(viewer: Duplex, server: Duplex): void {
    viewer.pipe(server);
    server.pipe(viewer);

    const onClose = (reason: string) => () => this.teardown(reason);
    server.on("close", onClose("remote server closed the connection"));
    server.on("error", (err) => {
      logger.error("Server stream error", err);
      this.teardown("server stream error");
    });
    viewer.on("close", onClose("viewer disconnected"));
  }

  private teardown(reason: string): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    logger.info(`Session closing: ${reason}`);
    try {
      this.serverSocket?.destroy();
    } catch {
      /* ignore */
    }
    try {
      this.rawServerSocket?.destroy();
    } catch {
      /* ignore */
    }
    try {
      this.viewerSocket?.destroy();
    } catch {
      /* ignore */
    }
    try {
      this.wss?.close();
    } catch {
      /* ignore */
    }
    this.emitEvent({ status: "closed", message: reason });
  }

  /** Stop the proxy and release all resources. */
  stop(): void {
    this.teardown("stopped by user");
  }

  isClosed(): boolean {
    return this.closed;
  }
}
