import * as assert from "node:assert";
import {
  parseSshConfig,
  tunnelHosts,
  primaryForward,
} from "../../src/ssh/sshConfig";

const SAMPLE = `
Host *
    ServerAliveInterval 300
    IdentityFile ~/.ssh/id_ed25519-remote-ssh
    IdentitiesOnly yes

Host 203.0.113.9
    HostName 203.0.113.9
    User user1
    DynamicForward 5985

Host labhost1t
    HostName labhost1
    User user2
    ProxyJump user1@203.0.113.9,user2@192.0.2.138
    DynamicForward 5995
    LocalForward 5995 localhost:5995

# A wildcard block should not be listed as a concrete host.
Host lab-*
    User someone

Host bracketed
    HostName example
    LocalForward 127.0.0.1:6000 [::1]:5901
`;

describe("ssh config parser", () => {
  it("lists concrete hosts and skips wildcard-only blocks", () => {
    const cfg = parseSshConfig(SAMPLE);
    const aliases = cfg.hosts.map((h) => h.alias);
    assert.ok(aliases.includes("203.0.113.9"));
    assert.ok(aliases.includes("labhost1t"));
    assert.ok(aliases.includes("bracketed"));
    assert.ok(!aliases.includes("lab-*"));
    assert.ok(!aliases.includes("*"));
  });

  it("parses host fields including ProxyJump", () => {
    const cfg = parseSshConfig(SAMPLE);
    const host = cfg.hosts.find((h) => h.alias === "labhost1t");
    assert.ok(host);
    assert.strictEqual(host?.hostName, "labhost1");
    assert.strictEqual(host?.user, "user2");
    assert.strictEqual(host?.proxyJump, "user1@203.0.113.9,user2@192.0.2.138");
    assert.deepStrictEqual(host?.dynamicForwards, [5995]);
  });

  it("parses a LocalForward with a bare local port (loopback bind)", () => {
    const cfg = parseSshConfig(SAMPLE);
    const host = cfg.hosts.find((h) => h.alias === "labhost1t");
    const fwd = primaryForward(host!);
    assert.ok(fwd);
    assert.strictEqual(fwd?.bindAddress, "127.0.0.1");
    assert.strictEqual(fwd?.bindPort, 5995);
    assert.strictEqual(fwd?.remoteHost, "localhost");
    assert.strictEqual(fwd?.remotePort, 5995);
  });

  it("parses a LocalForward with an explicit bind and IPv6 target", () => {
    const cfg = parseSshConfig(SAMPLE);
    const host = cfg.hosts.find((h) => h.alias === "bracketed");
    const fwd = primaryForward(host!);
    assert.ok(fwd);
    assert.strictEqual(fwd?.bindAddress, "127.0.0.1");
    assert.strictEqual(fwd?.bindPort, 6000);
    assert.strictEqual(fwd?.remoteHost, "::1");
    assert.strictEqual(fwd?.remotePort, 5901);
  });

  it("inherits IdentityFile from the Host * defaults", () => {
    const cfg = parseSshConfig(SAMPLE);
    const host = cfg.hosts.find((h) => h.alias === "labhost1t");
    assert.ok(host?.identityFiles.some((f) => f.includes("id_ed25519-remote-ssh")));
  });

  it("tunnelHosts returns only hosts with a LocalForward", () => {
    const cfg = parseSshConfig(SAMPLE);
    const tunnels = tunnelHosts(cfg).map((h) => h.alias);
    assert.ok(tunnels.includes("labhost1t"));
    assert.ok(tunnels.includes("bracketed"));
    assert.ok(!tunnels.includes("203.0.113.9"));
  });

  it("supports key=value syntax", () => {
    const cfg = parseSshConfig("Host kv\n  HostName=example.com\n  Port=2222\n  LocalForward=5000 localhost:5900\n");
    const host = cfg.hosts.find((h) => h.alias === "kv");
    assert.strictEqual(host?.hostName, "example.com");
    assert.strictEqual(host?.port, 2222);
    assert.strictEqual(primaryForward(host!)?.bindPort, 5000);
  });

  it("returns no hosts for empty input", () => {
    assert.deepStrictEqual(parseSshConfig("").hosts, []);
  });
});
