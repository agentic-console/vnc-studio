// Validates the spawned proxy-host path used by the extension: spawns
// `node dist/proxyHost.js`, sends options on stdin, reads the endpoint from
// stdout, connects a WebSocket emulating noVNC, and confirms ServerInit.
// Usage: node scripts/host-e2e.js <host> <port> <username> <password>
const { spawn } = require("node:child_process");
const readline = require("node:readline");
const WebSocket = require("ws");

const [host, portStr, username, password] = process.argv.slice(2);
const options = {
  host,
  port: Number(portStr),
  credentials: { username: username || undefined, password: password || undefined },
  allowInsecure: true,
  tlsRejectUnauthorized: false,
  connectTimeoutMs: 15000,
};

const child = spawn(process.execPath, ["dist/proxyHost.js"], { stdio: ["pipe", "pipe", "pipe"] });
readline.createInterface({ input: child.stderr }).on("line", (l) => console.log("[host stderr]", l));

const overall = setTimeout(() => { console.error("TIMEOUT"); child.kill(); process.exit(1); }, 20000);

readline.createInterface({ input: child.stdout }).on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { console.log("[host stdout raw]", line); return; }
  if (msg.type === "endpoint") {
    console.log("endpoint:", msg.url);
    runViewer(msg.url);
  } else if (msg.type === "event") {
    console.log("[event]", msg.status, msg.message || (msg.negotiation ? JSON.stringify(msg.negotiation) : ""));
  } else if (msg.type === "fatal") {
    console.error("FATAL from host:", msg.message);
    clearTimeout(overall); child.kill(); process.exit(1);
  }
});

child.stdin.write(JSON.stringify(options) + "\n");

function runViewer(url) {
  const ws = new WebSocket(url, ["binary"]);
  ws.binaryType = "nodebuffer";
  let buf = Buffer.alloc(0);
  const waiters = [];
  const drain = () => { while (waiters.length && buf.length >= waiters[0].n) { const w = waiters.shift(); const o = buf.subarray(0, w.n); buf = buf.subarray(w.n); w.resolve(Buffer.from(o)); } };
  ws.on("message", (c) => { buf = Buffer.concat([buf, c]); drain(); });
  ws.on("error", (e) => { console.error("ws error", e.message); });
  const read = (n) => new Promise((res) => { waiters.push({ n, resolve: res }); drain(); });
  ws.on("open", async () => {
    await read(12); ws.send(Buffer.from("RFB 003.008\n", "ascii"));
    const count = (await read(1))[0]; await read(count); ws.send(Buffer.from([1]));
    const sec = (await read(4)).readUInt32BE(0); if (sec !== 0) { console.error("sec result", sec); }
    ws.send(Buffer.from([1]));
    const head = await read(24);
    const w = head.readUInt16BE(0), h = head.readUInt16BE(2), nl = head.readUInt32BE(20);
    const name = (await read(nl)).toString("utf8");
    clearTimeout(overall);
    console.log("HOST E2E OK -> framebuffer", w + "x" + h, "name", JSON.stringify(name));
    ws.close(); child.kill(); process.exit(0);
  });
}
