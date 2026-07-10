import * as assert from "node:assert";
import * as Module from "node:module";
import * as net from "node:net";
import { AddressInfo } from "node:net";
import { WebSocket } from "ws";

// The proxy pulls in the logger, which imports the "vscode" module that only
// exists inside the extension host. Shim it so the real proxy code can run in a
// plain Node/mocha process for this loopback security test.
type RequireFn = (this: unknown, id: string) => unknown;
const proto = (Module as unknown as { prototype: { require: RequireFn } }).prototype;
const originalRequire = proto.require;
proto.require = function (this: unknown, id: string): unknown {
  if (id === "vscode") {
    return {};
  }
  return originalRequire.call(this, id);
};

// Imported after the shim is installed so the transitive "vscode" require resolves.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { VncProxy } = require("../../src/proxy/vncProxy") as typeof import("../../src/proxy/vncProxy");

function makeProxy(): InstanceType<typeof VncProxy> {
  return new VncProxy({
    host: "127.0.0.1",
    // Port 1 is never a real VNC server; the security checks here complete
    // before any server connection is attempted, so it is never dialled.
    port: 1,
    credentials: {},
    allowInsecure: false,
    tlsRejectUnauthorized: false,
    connectTimeoutMs: 500,
  });
}

/** A loopback TCP server that accepts a connection and holds it open without
 * sending any bytes, so the proxy's upstream handshake stays pending and the
 * single-viewer lock can be observed deterministically. */
function holdingServer(): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const held: net.Socket[] = [];
    const server = net.createServer((s) => held.push(s));
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        port,
        close: () => {
          held.forEach((s) => s.destroy());
          server.close();
        },
      });
    });
  });
}

describe("VncProxy loopback security", () => {
  it("binds only to loopback (127.0.0.1)", async () => {
    const proxy = makeProxy();
    const endpoint = await proxy.start();
    try {
      assert.ok(endpoint.url.startsWith("ws://127.0.0.1:"), `bound to ${endpoint.url}`);
      assert.ok(endpoint.token.length >= 32, "token should be a long random hex string");
    } finally {
      proxy.stop();
    }
  });

  it("closes a viewer that presents the wrong token (1008)", async () => {
    const proxy = makeProxy();
    const endpoint = await proxy.start();
    const port = (endpoint.port as unknown as AddressInfo["port"]) ?? 0;
    try {
      const code = await new Promise<number>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=deadbeef`);
        ws.on("close", (c) => resolve(c));
        ws.on("error", () => {
          /* close event still fires */
        });
      });
      assert.strictEqual(code, 1008, "wrong token must be rejected with policy-violation close");
    } finally {
      proxy.stop();
    }
  });

  it("rejects a second viewer while one is already connected (1013)", async () => {
    const upstream = await holdingServer();
    const proxy = new VncProxy({
      host: "127.0.0.1",
      port: upstream.port,
      credentials: {},
      allowInsecure: false,
      tlsRejectUnauthorized: false,
      connectTimeoutMs: 5000,
    });
    const endpoint = await proxy.start();
    const port = (endpoint.port as unknown as AddressInfo["port"]) ?? 0;
    const url = `ws://127.0.0.1:${port}/?token=${endpoint.token}`;
    try {
      const first = new WebSocket(url);
      await new Promise<void>((resolve, reject) => {
        first.on("open", () => resolve());
        first.on("error", reject);
      });
      const secondCode = await new Promise<number>((resolve) => {
        const second = new WebSocket(url);
        second.on("close", (c) => resolve(c));
        second.on("error", () => {
          /* close event still fires */
        });
      });
      assert.strictEqual(secondCode, 1013, "second viewer must be refused (session in use)");
      first.close();
    } finally {
      proxy.stop();
      upstream.close();
    }
  });
});
