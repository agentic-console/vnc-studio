// Standalone diagnostic runner. Reuses the compiled probe logic to report what
// a VNC server offers, without authenticating. Usage:
//   node scripts/probe.js <host> <port> [timeoutMs]
const { probe, formatProbeReport } = require("../out-test/src/diagnostics/doctor.js");

const host = process.argv[2] || "127.0.0.1";
const port = Number(process.argv[3] || 5900);
const timeout = Number(process.argv[4] || 15000);

probe(host, port, timeout)
  .then((result) => {
    console.log(formatProbeReport(result));
    process.exit(result.errors.length === 0 ? 0 : 1);
  })
  .catch((err) => {
    console.error("Probe crashed:", err);
    process.exit(2);
  });
