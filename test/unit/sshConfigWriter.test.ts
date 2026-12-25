import * as assert from "node:assert";
import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  parseSshConfig,
  parseHostsForEdit,
  listGroups,
  globalDefaults,
  listSshKeys,
  splitLocalForward,
  joinLocalForward,
  validateAlias,
  upsertHostBlock,
  deleteHostBlock,
  parseProxyJump,
  serializeProxyJump,
  SshHostEdit,
} from "../../src/ssh/sshConfig";

// A realistic block that mixes directives the editor surfaces as fields with
// ones it does not specially understand (ProxyCommand, DynamicForward).
const BASE = `# VncStudio-Group: Tester
Host alpha
    HostName 10.0.0.1
    User dee
    DynamicForward 5985
    ProxyCommand ssh -W %h:%p jump
    LocalForward 5901 localhost:5901

# keep this comment
Host beta
    HostName 10.0.0.2
    ProxyJump bastion
`;

function edit(text: string, alias: string): SshHostEdit {
  const rec = parseHostsForEdit(text).find((h) => h.alias === alias);
  assert.ok(rec, `host ${alias} should parse`);
  return rec!;
}

describe("ssh config writer (surgical, lossless)", () => {
  it("preserves directives it does not specially understand on round-trip", () => {
    const rec = edit(BASE, "alpha");
    const out = upsertHostBlock(BASE, rec);
    assert.ok(/ProxyCommand ssh -W %h:%p jump/.test(out), "ProxyCommand kept");
    assert.ok(/DynamicForward 5985/.test(out), "DynamicForward kept");
    assert.ok(/LocalForward 5901 localhost:5901/.test(out), "LocalForward kept");
    assert.ok(out.includes("# keep this comment"), "following comment kept");
    assert.ok(/Host beta/.test(out), "other host kept");
  });

  it("reads and writes a group label as a marker comment", () => {
    assert.deepStrictEqual(listGroups(BASE), ["Tester"]);
    const rec = edit(BASE, "beta");
    rec.group = "Cloud";
    const out = upsertHostBlock(BASE, rec);
    assert.ok(/# VncStudio-Group: Cloud\s+Host beta/.test(out), "group marker written above host");
    assert.ok(listGroups(out).includes("Cloud"));
  });

  it("changes a group in place without duplicating markers", () => {
    const rec = edit(BASE, "alpha");
    rec.group = "Local";
    const out = upsertHostBlock(BASE, rec);
    const markers = (out.match(/VncStudio-Group:/g) || []).length;
    assert.strictEqual(markers, 1, "exactly one marker for alpha remains");
    assert.ok(/# VncStudio-Group: Local\s+Host alpha/.test(out));
  });

  it("appends a new host with directives when absent", () => {
    const rec: SshHostEdit = {
      alias: "gamma",
      group: "Local",
      directives: [
        { keyword: "HostName", value: "10.0.0.3" },
        { keyword: "ProxyJump", value: "alpha" },
      ],
    };
    const out = upsertHostBlock(BASE, rec);
    const cfg = parseSshConfig(out);
    const gamma = cfg.hosts.find((h) => h.alias === "gamma");
    assert.strictEqual(gamma?.proxyJump, "alpha");
    assert.ok(cfg.hosts.some((h) => h.alias === "alpha"), "existing hosts kept");
  });

  it("deletes a host block and its group marker, keeping the rest", () => {
    const out = deleteHostBlock(BASE, "alpha");
    assert.ok(!/Host alpha/.test(out));
    assert.ok(!/VncStudio-Group: Tester/.test(out), "alpha's group marker removed");
    assert.ok(/Host beta/.test(out), "beta kept");
  });

  it("is a no-op when deleting an unknown alias", () => {
    assert.strictEqual(deleteHostBlock(BASE, "nope"), BASE);
  });
});

describe("proxy jump hop parsing", () => {
  it("parses a multi-hop chain with users and ports", () => {
    const hops = parseProxyJump("dee@10.0.0.9,dmg@192.0.2.138:2222,target");
    assert.strictEqual(hops.length, 3);
    assert.strictEqual(hops[0].user, "dee");
    assert.strictEqual(hops[0].host, "10.0.0.9");
    assert.strictEqual(hops[0].port, undefined);
    assert.strictEqual(hops[1].user, "dmg");
    assert.strictEqual(hops[1].host, "192.0.2.138");
    assert.strictEqual(hops[1].port, 2222);
    assert.strictEqual(hops[2].user, undefined);
    assert.strictEqual(hops[2].host, "target");
  });

  it("round-trips hops back to a ProxyJump value", () => {
    const value = "dee@10.0.0.9,dmg@192.0.2.138:2222";
    assert.strictEqual(serializeProxyJump(parseProxyJump(value)), value);
  });

  it("drops empty hosts when serializing", () => {
    assert.strictEqual(serializeProxyJump([{ host: "" }, { user: "u", host: "h" }]), "u@h");
  });
});

describe("global defaults (inherited key/user/port)", () => {
  const CFG = `Host *\n    IdentityFile ~/.ssh/id_ed25519-remote-ssh\n    IdentitiesOnly yes\n    User user1\n\nHost box\n    HostName 10.0.0.1\n`;

  it("reads IdentityFile and User from the Host * block", () => {
    const d = globalDefaults(CFG);
    assert.strictEqual(d.identityFiles.length, 1);
    assert.ok(d.identityFiles[0].endsWith("id_ed25519-remote-ssh"));
    assert.strictEqual(d.user, "user1");
  });

  it("keeps the identity path in its raw ~ form (not expanded)", () => {
    const d = globalDefaults(CFG);
    assert.strictEqual(d.identityFiles[0], "~/.ssh/id_ed25519-remote-ssh");
  });

  it("ignores values inside concrete host blocks", () => {
    const d = globalDefaults(CFG);
    assert.strictEqual(d.identityFiles.length, 1, "box's own directives are not defaults");
  });
});

describe("config injection defence (writer refuses line breaks)", () => {
  it("refuses an alias containing a newline", () => {
    const rec: SshHostEdit = { alias: "good\nForwardAgent yes", directives: [] };
    assert.throws(() => upsertHostBlock(BASE, rec), /line break|not allowed/i);
  });

  it("refuses an alias containing whitespace", () => {
    const rec: SshHostEdit = { alias: "two words", directives: [] };
    assert.throws(() => upsertHostBlock(BASE, rec), /not allowed/i);
  });

  it("refuses a directive value containing a newline", () => {
    const rec: SshHostEdit = {
      alias: "safe",
      directives: [{ keyword: "HostName", value: "10.0.0.1\n  ForwardAgent yes" }],
    };
    assert.throws(() => upsertHostBlock(BASE, rec), /line break/i);
  });

  it("refuses an invalid directive keyword", () => {
    const rec: SshHostEdit = {
      alias: "safe",
      directives: [{ keyword: "Bad Keyword", value: "x" }],
    };
    assert.throws(() => upsertHostBlock(BASE, rec), /valid SSH directive/i);
  });

  it("accepts a normal alias and host", () => {
    const rec: SshHostEdit = {
      alias: "web-01.lab",
      directives: [{ keyword: "HostName", value: "10.0.0.5" }],
    };
    assert.ok(/Host web-01\.lab/.test(upsertHostBlock(BASE, rec)));
  });
});

describe("validateAlias", () => {
  it("accepts valid aliases", () => {
    assert.strictEqual(validateAlias("box"), undefined);
    assert.strictEqual(validateAlias("web-01.lab"), undefined);
    assert.strictEqual(validateAlias("user@host"), undefined);
  });

  it("rejects empty, spaced or multiline aliases", () => {
    assert.ok(validateAlias(""));
    assert.ok(validateAlias("two words"));
    assert.ok(validateAlias("a\nb"));
  });
});

describe("local forward split / join", () => {
  it("splits a bare-port forward into three parts", () => {
    const p = splitLocalForward("5917 localhost:5995");
    assert.strictEqual(p.localPort, "5917");
    assert.strictEqual(p.bindAddress, "localhost");
    assert.strictEqual(p.remotePort, "localhost:5995");
  });

  it("splits a bound forward and normalises 127.0.0.1 to localhost", () => {
    const p = splitLocalForward("127.0.0.1:5901 10.0.0.1:5901");
    assert.strictEqual(p.localPort, "5901");
    assert.strictEqual(p.bindAddress, "localhost");
    assert.strictEqual(p.remotePort, "10.0.0.1:5901");
  });

  it("joins three parts back, leaving a loopback bind implicit", () => {
    assert.strictEqual(
      joinLocalForward({ localPort: "5917", bindAddress: "localhost", remotePort: "5995" }),
      "5917 localhost:5995"
    );
  });

  it("keeps a non-loopback bind address explicit", () => {
    assert.strictEqual(
      joinLocalForward({ localPort: "5917", bindAddress: "0.0.0.0", remotePort: "localhost:5995" }),
      "0.0.0.0:5917 localhost:5995"
    );
  });

  it("returns empty when the local port is blank", () => {
    assert.strictEqual(joinLocalForward({ localPort: "", bindAddress: "localhost", remotePort: "5995" }), "");
  });

  it("round-trips a typical value", () => {
    const value = "5917 localhost:5995";
    assert.strictEqual(joinLocalForward(splitLocalForward(value)), value);
  });
});

describe("listSshKeys (private keys with a .pub sibling)", () => {
  let dir: string;
  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "vncStudio-keys-"));
    await fs.writeFile(path.join(dir, "id_ed25519-remote-ssh"), "priv");
    await fs.writeFile(path.join(dir, "id_ed25519-remote-ssh.pub"), "pub");
    await fs.writeFile(path.join(dir, "id_rsa"), "priv");
    await fs.writeFile(path.join(dir, "id_rsa.pub"), "pub");
    await fs.writeFile(path.join(dir, "config"), "Host x");
    await fs.writeFile(path.join(dir, "known_hosts"), "");
    await fs.writeFile(path.join(dir, "authorized_keys"), "");
    await fs.writeFile(path.join(dir, "orphan.pub"), "pub-only"); // no private sibling
  });
  after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("returns only private keys that have a matching .pub, in ~ form", async () => {
    const keys = await listSshKeys(dir);
    assert.deepStrictEqual(keys, ["~/.ssh/id_ed25519-remote-ssh", "~/.ssh/id_rsa"]);
  });

  it("excludes config, known_hosts, authorized_keys and lone .pub files", async () => {
    const keys = await listSshKeys(dir);
    assert.ok(!keys.some((k) => /config|known_hosts|authorized_keys|\.pub/.test(k)));
  });

  it("returns an empty list for a missing directory", async () => {
    assert.deepStrictEqual(await listSshKeys(path.join(dir, "does-not-exist")), []);
  });
});
