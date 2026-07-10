// Full end-to-end proxy test. Starts the real VncProxy, connects a WebSocket
// client that emulates the noVNC viewer side of the RFB handshake, and verifies
// that ServerInit (framebuffer geometry + desktop name) is received through the
// pipe. This exercises the same path the extension uses.
// Usage: node scripts/proxy-e2e.js <host> <port> <username> <password>
const WebSocket = require("ws");
const { VncProxy } = require("../out-test/src/proxy/vncProxy.js");
const { logger } = require("../out-test/src/log/logger.js");

// The proxy logs through the shared logger; give it a console sink.
logger.initialize({ appendLine: (l) => console.log("[log]", l), show: () => {} });

const [host, portStr, username, password] = process.argv.slice(2);

const options = {
  host,
  port: Number(portStr),
  credentials: { username: username || undefined, password: password || undefined },
  allowInsecure: true,
  tlsRejectUnauthorized: false,
  connectTimeoutMs: 15000,
};

function fail(msg) {
  console.error("E2E FAILED:", msg);
  process.exit(1);
}

(async () => {
  const proxy = new VncProxy(options);
  proxy.on("event", (e) => console.log("[event]", e.status, e.message || (e.negotiation ? JSON.stringify(e.negotiation) : "")));

  const endpoint = await proxy.start();
  console.log("proxy endpoint:", endpoint.url);

  const ws = new WebSocket(endpoint.url, ["binary"]);
  ws.binaryType = "nodebuffer";

  let buf = Buffer.alloc(0);
  const waiters = [];
  function feed(chunk) {
    buf = Buffer.concat([buf, chunk]);
    drain();
  }
  function drain() {
    while (waiters.length && buf.length >= waiters[0].n) {
      const w = waiters.shift();
      const out = buf.subarray(0, w.n);
      buf = buf.subarray(w.n);
      w.resolve(Buffer.from(out));
    }
  }
  function read(n) {
    return new Promise((resolve) => {
      waiters.push({ n, resolve });
      drain();
    });
  }
  const send = (b) => ws.send(b);

  const overall = setTimeout(() => fail("timed out waiting for ServerInit"), 20000);

  ws.on("message", feed);
  ws.on("error", (e) => fail("ws error: " + e.message));
  ws.on("close", () => console.log("[ws] closed"));

  ws.on("open", async () => {
    try {
      // 1. ProtocolVersion from proxy.
      const version = await read(12);
      console.log("server version:", JSON.stringify(version.toString("ascii")));
      // 2. Send our version.
      send(Buffer.from("RFB 003.008\n", "ascii"));
      // 3. Security types: count + list.
      const count = (await read(1))[0];
      const types = await read(count);
      console.log("security types offered to viewer:", Array.from(types.values()));
      // 4. Select None (1).
      send(Buffer.from([1]));
      // 5. SecurityResult (4 bytes, expect 0).
      const secResult = (await read(4)).readUInt32BE(0);
      if (secResult !== 0) fail("viewer SecurityResult not zero: " + secResult);
      // 6. ClientInit: shared flag = 1.
      send(Buffer.from([1]));
      // 7. ServerInit: width(2) height(2) pixelformat(16) nameLen(4) name.
      const head = await read(24);
      const width = head.readUInt16BE(0);
      const height = head.readUInt16BE(2);
      const nameLen = head.readUInt32BE(20);
      const name = (await read(nameLen)).toString("utf8");
      clearTimeout(overall);
      console.log("SERVERINIT OK");
      console.log("  framebuffer:", width + "x" + height);
      console.log("  desktop name:", JSON.stringify(name));
      proxy.stop();
      ws.close();
      process.exit(0);
    } catch (e) {
      fail("handshake exception: " + (e && e.message ? e.message : e));
    }
  });
})().catch((e) => fail("startup: " + (e && e.message ? e.message : e)));
