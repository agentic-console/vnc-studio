import * as assert from "node:assert";
import {
  categorizeSshHosts,
  hostTarget,
  isIpLiteral,
  portDisplay,
  relativeTime,
  escapeHtml,
  SshHostLike,
} from "../../src/sidebar/sidebarModel";

function host(alias: string, extra: Partial<SshHostLike> = {}): SshHostLike {
  return { alias, ...extra };
}

describe("sidebarModel.isIpLiteral", () => {
  it("accepts valid IPv4 literals", () => {
    assert.strictEqual(isIpLiteral("192.0.2.37"), true);
    assert.strictEqual(isIpLiteral("0.0.0.0"), true);
    assert.strictEqual(isIpLiteral("255.255.255.255"), true);
  });

  it("rejects out-of-range octets and non-literals", () => {
    assert.strictEqual(isIpLiteral("256.1.1.1"), false);
    assert.strictEqual(isIpLiteral("192.0.2"), false);
    assert.strictEqual(isIpLiteral("labhost1"), false);
    assert.strictEqual(isIpLiteral(undefined), false);
    assert.strictEqual(isIpLiteral(""), false);
  });
});

describe("sidebarModel.hostTarget", () => {
  it("prefers HostName, falls back to alias", () => {
    assert.strictEqual(hostTarget(host("a", { hostName: "1.2.3.4" })), "1.2.3.4");
    assert.strictEqual(hostTarget(host("just-alias")), "just-alias");
  });
});

describe("sidebarModel.portDisplay", () => {
  it("shows display number for the 59xx range", () => {
    assert.strictEqual(portDisplay(5900), ":0");
    assert.strictEqual(portDisplay(5995), ":95");
    assert.strictEqual(portDisplay(5999), ":99");
  });

  it("shows the raw port outside the range", () => {
    assert.strictEqual(portDisplay(6000), ":6000");
    assert.strictEqual(portDisplay(22), ":22");
  });
});

describe("sidebarModel.relativeTime", () => {
  const now = 1_000_000_000_000;
  it("returns empty for missing timestamps", () => {
    assert.strictEqual(relativeTime(undefined, now), "");
    assert.strictEqual(relativeTime(0, now), "");
  });

  it("formats recent and older times", () => {
    assert.strictEqual(relativeTime(now - 10 * 1000, now), "just now");
    assert.strictEqual(relativeTime(now - 5 * 60 * 1000, now), "5m ago");
    assert.strictEqual(relativeTime(now - 2 * 60 * 60 * 1000, now), "2h ago");
    assert.strictEqual(relativeTime(now - 3 * 24 * 60 * 60 * 1000, now), "3d ago");
    assert.strictEqual(relativeTime(now - 45 * 24 * 60 * 60 * 1000, now), "1mo ago");
    assert.strictEqual(relativeTime(now - 400 * 24 * 60 * 60 * 1000, now), "1y ago");
  });
});

describe("sidebarModel.escapeHtml", () => {
  it("escapes HTML-significant characters", () => {
    assert.strictEqual(escapeHtml('<a href="x">&\'</a>'), "&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
  });
});

describe("sidebarModel.categorizeSshHosts", () => {
  it("returns no groups for an empty list", () => {
    assert.deepStrictEqual(categorizeSshHosts([], new Set()), []);
  });

  it("puts pinned hosts first regardless of type", () => {
    const hosts = [
      host("ip-host", { hostName: "10.0.0.1" }),
      host("named-host", { hostName: "server1" }),
    ];
    const groups = categorizeSshHosts(hosts, new Set(["named-host"]));
    assert.strictEqual(groups[0].label, "Pinned");
    assert.strictEqual(groups[0].icon, "pinned");
    assert.deepStrictEqual(groups[0].hosts.map((h) => h.alias), ["named-host"]);
  });

  it("orders explicit config groups alphabetically after Pinned", () => {
    const hosts = [
      host("z", { hostName: "z", group: "Zeta" }),
      host("a", { hostName: "a", group: "Alpha" }),
      host("m", { hostName: "m", group: "Mu" }),
    ];
    const groups = categorizeSshHosts(hosts, new Set());
    assert.deepStrictEqual(groups.map((g) => g.label), ["Alpha", "Mu", "Zeta"]);
    assert.strictEqual(groups[0].icon, "folder");
  });

  it("buckets ungrouped hosts into Network, Hosts and Others", () => {
    const hosts = [
      host("ipbox", { hostName: "192.0.2.37" }),
      host("namedbox", { hostName: "server-a" }),
      host("bare"),
    ];
    const groups = categorizeSshHosts(hosts, new Set());
    const byLabel = new Map(groups.map((g) => [g.label, g]));
    assert.deepStrictEqual(byLabel.get("Network")!.hosts.map((h) => h.alias), ["ipbox"]);
    assert.strictEqual(byLabel.get("Network")!.icon, "globe");
    assert.deepStrictEqual(byLabel.get("Hosts")!.hosts.map((h) => h.alias), ["namedbox"]);
    assert.strictEqual(byLabel.get("Hosts")!.icon, "server");
    assert.deepStrictEqual(byLabel.get("Others")!.hosts.map((h) => h.alias), ["bare"]);
  });

  it("omits empty groups and orders Pinned, config, Network, Hosts, Others", () => {
    const hosts = [
      host("pinme", { hostName: "pinme" }),
      host("grpd", { hostName: "grpd", group: "Lab" }),
      host("ipbox", { hostName: "10.0.0.5" }),
      host("namedbox", { hostName: "server-b" }),
      host("bare"),
    ];
    const groups = categorizeSshHosts(hosts, new Set(["pinme"]));
    assert.deepStrictEqual(groups.map((g) => g.label), [
      "Pinned",
      "Lab",
      "Network",
      "Hosts",
      "Others",
    ]);
  });

  it("treats whitespace-only group as ungrouped", () => {
    const hosts = [host("x", { hostName: "server-x", group: "   " })];
    const groups = categorizeSshHosts(hosts, new Set());
    assert.deepStrictEqual(groups.map((g) => g.label), ["Hosts"]);
  });
});
