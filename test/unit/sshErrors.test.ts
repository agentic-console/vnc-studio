import * as assert from "node:assert";
import { mapSshError, mapForwardError } from "../../src/ssh/sshErrors";

describe("ssh error mapping", () => {
  it("maps publickey rejection to an auth error", () => {
    const err = mapSshError("labhost1t", "user1@203.0.113.9: Permission denied (publickey).", 255);
    assert.strictEqual(err.kind, "auth");
    assert.ok(/authentication failed/i.test(err.message));
    assert.ok(err.message.includes("labhost1t"));
  });

  it("maps hostname resolution failure to a dns error", () => {
    const err = mapSshError("lab", "ssh: Could not resolve hostname badhost: Name or service not known", 255);
    assert.strictEqual(err.kind, "dns");
  });

  it("maps timeouts and unreachable networks", () => {
    assert.strictEqual(mapSshError("lab", "ssh: connect to host x port 22: Operation timed out", 255).kind, "unreachable");
    assert.strictEqual(mapSshError("lab", "ssh: connect to host x port 22: No route to host", 255).kind, "unreachable");
    assert.strictEqual(mapSshError("lab", "connect to host x port 22: Connection refused", 255).kind, "unreachable");
  });

  it("maps a banner-exchange timeout to an actionable handshake error", () => {
    const err = mapSshError(
      "labhost2",
      "kex_exchange_identification: Connection closed by remote host\r\nbanner exchange: Connection to UNKNOWN port 65535 timed out",
      255
    );
    assert.strictEqual(err.kind, "handshake");
    assert.ok(/banner exchange/i.test(err.message), "should mention banner exchange");
    assert.ok(/sshConnectTimeoutMs/i.test(err.message), "should suggest raising the timeout");
    assert.ok(err.message.includes("labhost2"), "should name the host");
  });

  it("maps local forward bind failures to a portInUse error", () => {
    const err = mapSshError(
      "lab",
      "bind [127.0.0.1]:5995: Address already in use\nchannel_setup_fwd_listener_tcpip: cannot listen to port: 5995",
      255
    );
    assert.strictEqual(err.kind, "portInUse");
  });

  it("falls back to an unknown error with the last stderr line", () => {
    const err = mapSshError("lab", "some unexpected failure", 1);
    assert.strictEqual(err.kind, "unknown");
    assert.ok(err.message.includes("some unexpected failure"));
  });

  it("uses the exit code when stderr is empty", () => {
    const err = mapSshError("lab", "", 7);
    assert.strictEqual(err.kind, "unknown");
    assert.ok(err.message.includes("code 7"));
  });
});

describe("ssh forward error mapping", () => {
  it("detects forwarding administratively prohibited", () => {
    const err = mapForwardError(
      "labhost1t",
      "channel 2: open failed: administratively prohibited: open failed",
      5995
    );
    assert.ok(err, "expected a forwarding error");
    assert.strictEqual(err!.kind, "forwardFailed");
    assert.ok(/not allowed|AllowTcpForwarding/i.test(err!.message));
    assert.ok(err!.message.includes("labhost1t"));
  });

  it("detects a refused forward to the remote VNC port", () => {
    const err = mapForwardError(
      "labhost1t",
      "channel 3: open failed: connect failed: Connection refused",
      5995
    );
    assert.ok(err, "expected a forwarding error");
    assert.strictEqual(err!.kind, "forwardFailed");
    assert.ok(/refused/i.test(err!.message));
    assert.ok(err!.message.includes("remote port 5995"));
  });

  it("detects a connect_to failure line", () => {
    const err = mapForwardError("lab", "connect_to localhost port 5991: failed.", 5991);
    assert.ok(err, "expected a forwarding error");
    assert.strictEqual(err!.kind, "forwardFailed");
  });

  it("flags a jump host failure distinctly from a final-hop forward refusal", () => {
    const err = mapForwardError("lab", "ssh: stdio forwarding failed via jump host bastion", 5995);
    assert.ok(err, "expected a jump error");
    assert.strictEqual(err!.kind, "jumpFailed");
    assert.ok(/jump/i.test(err!.message));
  });

  it("returns undefined when no forwarding marker is present", () => {
    assert.strictEqual(mapForwardError("lab", "", 5995), undefined);
    assert.strictEqual(
      mapForwardError("lab", "Warning: Permanently added host to known hosts.", 5995),
      undefined
    );
  });
});
