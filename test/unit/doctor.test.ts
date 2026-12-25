import * as assert from "node:assert";
import { formatProbeReport } from "../../src/diagnostics/doctor";
import { ProbeResult } from "../../src/proxy/types";

describe("Doctor report formatting", () => {
  it("renders a healthy report with security details", () => {
    const result: ProbeResult = {
      host: "10.0.0.5",
      port: 5900,
      reachable: true,
      tcpLatencyMs: 12,
      protocolVersion: "RFB 003.008",
      offeredSecurityTypes: [19, 2],
      offeredSecurityNames: ["VeNCrypt", "VNC Authentication"],
      veNCryptSubTypes: [262],
      veNCryptSubTypeNames: ["X509+Plain"],
      encryptionAvailable: true,
      authRequired: true,
      warnings: [],
      errors: [],
    };
    const report = formatProbeReport(result);
    assert.match(report, /Reachable:\s+yes/);
    assert.match(report, /VeNCrypt, VNC Authentication/);
    assert.match(report, /X509\+Plain/);
    assert.match(report, /ready for a connection attempt/);
  });

  it("renders errors and a failure conclusion when unreachable", () => {
    const result: ProbeResult = {
      host: "10.0.0.9",
      port: 5900,
      reachable: false,
      warnings: [],
      errors: ["Could not reach 10.0.0.9:5900 - ECONNREFUSED"],
    };
    const report = formatProbeReport(result);
    assert.match(report, /Reachable:\s+no/);
    assert.match(report, /ECONNREFUSED/);
    assert.match(report, /issues detected/);
  });

  it("includes warnings when present", () => {
    const result: ProbeResult = {
      host: "h",
      port: 5900,
      reachable: true,
      warnings: ["Server allows connections with no authentication."],
      errors: [],
    };
    const report = formatProbeReport(result);
    assert.match(report, /Warnings:/);
    assert.match(report, /no authentication/);
  });
});
