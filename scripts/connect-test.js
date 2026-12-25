// One-off connection diagnostic. Runs the real server-side RFB handshake
// (including VeNCrypt TLS and authentication) and reports where it fails.
// Usage: node scripts/connect-test.js <host> <port> <username> <password>
const net = require("node:net");
const { serverHandshake, securityTypeName } = require("../out-test/src/proxy/rfbHandshake.js");
const { veNCryptSubTypeName } = require("../out-test/src/proxy/auth/venCrypt.js");

const [host, portStr, username, password] = process.argv.slice(2);
const port = Number(portStr);

const options = {
  host,
  port,
  credentials: { username: username || undefined, password: password || undefined },
  allowInsecure: true,
  tlsRejectUnauthorized: false,
  connectTimeoutMs: 15000,
};

console.log(`Connecting to ${host}:${port} as user='${username || "(none)"}'`);

const socket = net.connect({ host, port });
const timer = setTimeout(() => {
  console.error("TIMEOUT: handshake did not complete in 15s");
  socket.destroy();
  process.exit(3);
}, 15000);

socket.once("connect", async () => {
  console.log("TCP connected. Starting handshake...");
  try {
    const result = await serverHandshake(socket, options);
    clearTimeout(timer);
    const label = result.negotiation.chosenSubType
      ? `${securityTypeName(result.negotiation.chosenSecurity)} / ${veNCryptSubTypeName(result.negotiation.chosenSubType)}`
      : securityTypeName(result.negotiation.chosenSecurity);
    console.log("HANDSHAKE OK");
    console.log("  Security:  ", label);
    console.log("  Encrypted: ", result.negotiation.encrypted);
    console.log("  Leftover bytes after SecurityResult:", result.leftover.length);
    socket.destroy();
    process.exit(0);
  } catch (err) {
    clearTimeout(timer);
    console.error("HANDSHAKE FAILED:", err && err.message ? err.message : err);
    if (err && err.stack) {
      console.error(err.stack);
    }
    socket.destroy();
    process.exit(1);
  }
});

socket.once("error", (err) => {
  clearTimeout(timer);
  console.error("SOCKET ERROR:", err.message);
  process.exit(2);
});
