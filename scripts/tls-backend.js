// Quick probe of the TLS backend and anonymous-cipher support in whatever
// runtime executes this (system Node = OpenSSL, VS Code = Electron/BoringSSL).
const tls = require("node:tls");
const fs = require("node:fs");

const out = [];
out.push("node: " + process.versions.node);
out.push("openssl: " + (process.versions.openssl || "(none / BoringSSL)"));

let anonCiphers = [];
try {
  anonCiphers = tls.getCiphers().filter((c) => c.includes("adh") || c.includes("aecdh"));
} catch (e) {
  out.push("getCiphers error: " + e.message);
}
out.push("anonymous ciphers available: " + (anonCiphers.length ? anonCiphers.join(",") : "NONE"));

// Try to create a client context with the anonymous cipher string.
try {
  tls.createSecureContext({ ciphers: "AECDH:ADH:@SECLEVEL=0", maxVersion: "TLSv1.2" });
  out.push("createSecureContext(AECDH:ADH:@SECLEVEL=0): OK");
} catch (e) {
  out.push("createSecureContext FAILED: " + e.message);
}

fs.writeFileSync(process.argv[2] || "tls-probe-out.txt", out.join("\n") + "\n");
console.log(out.join("\n"));
