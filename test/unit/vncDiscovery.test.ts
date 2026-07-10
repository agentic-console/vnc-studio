import * as assert from "node:assert";
import {
  parseDiscoveryOutput,
  parseHostInfo,
  discoveryCommand,
  createDisplayCommand,
  parseCreateDisplayOutput,
  HOST_MARKER,
  OS_MARKER,
  LIST_MARKER,
  PIDFILE_MARKER,
  CREATE_HOST_MARKER,
  CREATE_RESULT_MARKER,
} from "../../src/ssh/vncDiscovery";

/** Build a full discovery output from its sections, mirroring the remote command. */
function output(opts: {
  hostname?: string;
  os?: string;
  list?: string[];
  pidfiles?: string[];
}): string {
  return [
    HOST_MARKER,
    opts.hostname ?? "",
    OS_MARKER,
    opts.os ?? "",
    LIST_MARKER,
    ...(opts.list ?? []),
    PIDFILE_MARKER,
    ...(opts.pidfiles ?? []),
  ].join("\n");
}

describe("vnc display discovery parser", () => {
  it("derives the port from the display, ignoring the pid column (no port column)", () => {
    // Matches the real target host: ":<display><TAB><pid>" with no port column.
    const text = output({
      hostname: "labhost1",
      os: "rhel 7.9",
      list: ["VNC server sessions:", "X DISPLAY #\tPROCESS ID", ":91\t3603271", ":95\t2303189"],
    });
    const displays = parseDiscoveryOutput(text);
    assert.deepStrictEqual(
      displays.map((d) => [d.display, d.port, d.pid, d.source]),
      [
        [91, 5991, 3603271, "list"],
        [95, 5995, 2303189, "list"],
      ]
    );
  });

  it("derives the port from the display even when a port column is present", () => {
    // Some server builds print display, RFB port, then pid. The port is still
    // computed as 5900 + display so a pid in column two is never mistaken for it.
    const text = output({ list: [":1   5901   12345", ":2   5902   12346"] });
    const displays = parseDiscoveryOutput(text);
    assert.deepStrictEqual(
      displays.map((d) => [d.display, d.port]),
      [
        [1, 5901],
        [2, 5902],
      ]
    );
  });

  it("falls back to (host-scoped) pid files when the session list is empty", () => {
    const text = output({
      pidfiles: ["/home/user2/.vnc/labhost1:91.pid", "/home/user2/.vnc/labhost1:95.pid"],
    });
    const displays = parseDiscoveryOutput(text);
    assert.deepStrictEqual(
      displays.map((d) => [d.display, d.port, d.source]),
      [
        [91, 5991, "pidfile"],
        [95, 5995, "pidfile"],
      ]
    );
  });

  it("prefers the session list over a pid file for the same display", () => {
    const text = output({
      list: [":4\t999"],
      pidfiles: ["/home/u/.vnc/host:4.pid"],
    });
    const displays = parseDiscoveryOutput(text);
    assert.strictEqual(displays.length, 1);
    assert.strictEqual(displays[0].source, "list");
    assert.strictEqual(displays[0].pid, 999);
    assert.strictEqual(displays[0].port, 5904);
  });

  it("de-duplicates and sorts displays by number", () => {
    const text = output({
      list: [":9\t5", ":2\t6"],
      pidfiles: ["/home/u/.vnc/host:2.pid"],
    });
    const displays = parseDiscoveryOutput(text);
    assert.deepStrictEqual(displays.map((d) => d.display), [2, 9]);
  });

  it("ignores header and decorative lines", () => {
    const text = output({
      list: ["VNC server sessions:", "X DISPLAY #\tPROCESS ID", "New 'host:1 (user)' desktop"],
    });
    assert.strictEqual(parseDiscoveryOutput(text).length, 0);
  });

  it("rejects out-of-range display numbers", () => {
    const text = output({ list: [":100\t123", ":-1\t123"] });
    assert.strictEqual(parseDiscoveryOutput(text).length, 0);
  });

  it("returns nothing for empty output", () => {
    assert.deepStrictEqual(parseDiscoveryOutput(""), []);
  });

  it("reads exactly this host's pid files (the command scopes them server-side)", () => {
    const text = output({
      pidfiles: ["/home/user2/.vnc/labhost1:91.pid", "/home/user2/.vnc/labhost1:95.pid"],
    });
    assert.deepStrictEqual(parseDiscoveryOutput(text).map((d) => d.display), [91, 95]);
  });
});

describe("vnc discovery command", () => {
  it("only reports pid files whose process is still alive (no phantom displays)", () => {
    // A stale ~/.vnc/<host>:N.pid left by a crashed/rebooted session must not be
    // surfaced as a display with no server behind it. The remote command guards
    // each pid file with a liveness check before echoing it.
    const cmd = discoveryCommand();
    assert.match(cmd, /kill -0 "\$p"/, "expected a kill -0 liveness check per pid file");
    assert.match(cmd, /\[ -n "\$p" \]/, "expected a non-empty-pid guard");
    // The stale-prone bare listing must be gone.
    assert.doesNotMatch(cmd, /ls -1 ~\/\.vnc/, "the unchecked pid-file listing must be removed");
  });

  it("keeps host-scoping so a shared ~/.vnc does not leak other machines' sessions", () => {
    assert.match(discoveryCommand(), /~\/\.vnc\/"\$\(hostname\)":\*\.pid/);
  });

  it("falls back to tigervncserver when the classic vncserver is absent", () => {
    // Modern TigerVNC (RHEL 8/9) may only ship "tigervncserver". The list step
    // must try it so those hosts are still discoverable.
    assert.match(discoveryCommand(), /tigervncserver -list/);
  });
});

/** Build a create-display output from its result line, mirroring the remote command. */
function createOutput(result: string, hostname = "labhost2"): string {
  return [CREATE_HOST_MARKER, hostname, CREATE_RESULT_MARKER, result].join("\n");
}

describe("vnc create-display command", () => {
  it("requests the given display number", () => {
    assert.match(createDisplayCommand(7), /d="7"/);
  });

  it("leaves the display blank so the remote picks the next free one", () => {
    assert.match(createDisplayCommand(), /d=""/);
  });

  it("refuses to run when no VNC server binary is present or no password is set", () => {
    const cmd = createDisplayCommand(1);
    assert.match(cmd, /command -v vncserver/, "expected a vncserver availability check");
    assert.match(cmd, /\[ ! -f ~\/\.vnc\/passwd \]/, "expected a ~/.vnc/passwd guard");
    assert.match(cmd, /echo "nopass"/);
    assert.match(cmd, /echo "novncserver"/);
  });

  it("resolves the VNC server binary in an OS-agnostic way", () => {
    // The create step must accept modern TigerVNC (RHEL 8/9), which may only
    // ship "tigervncserver", as well as the classic "vncserver".
    const cmd = createDisplayCommand(1);
    assert.match(cmd, /command -v tigervncserver/, "expected a tigervncserver fallback");
    assert.match(cmd, /"\$vnc" :\$d/, "expected the resolved binary to launch the display");
  });

  it("detects a display already held by anyone via the X lock", () => {
    assert.match(createDisplayCommand(2), /\/tmp\/\.X\$d-lock/);
  });

  it("scopes its pid-file checks to this host only", () => {
    assert.match(createDisplayCommand(), /~\/\.vnc\/"\$hn":/);
  });
});

describe("vnc create-display parser", () => {
  it("parses a created result with the derived port and hostname", () => {
    assert.deepStrictEqual(parseCreateDisplayOutput(createOutput("created:3")), {
      status: "created",
      display: 3,
      port: 5903,
      hostname: "labhost2",
    });
  });

  it("parses an already-running result", () => {
    assert.deepStrictEqual(parseCreateDisplayOutput(createOutput("exists:5")), {
      status: "exists",
      display: 5,
      port: 5905,
      hostname: "labhost2",
    });
  });

  it("maps the nopass sentinel to a clear message", () => {
    const r = parseCreateDisplayOutput(createOutput("nopass"));
    assert.strictEqual(r.status, "nopass");
    assert.ok(/vncpasswd/i.test(r.message ?? ""));
  });

  it("maps the missing-vncserver sentinel", () => {
    const r = parseCreateDisplayOutput(createOutput("novncserver"));
    assert.strictEqual(r.status, "novncserver");
    assert.ok(/vncserver/i.test(r.message ?? ""));
    assert.ok(/tigervncserver/i.test(r.message ?? ""));
  });

  it("carries an error message from the server output", () => {
    const r = parseCreateDisplayOutput(createOutput("error:A VNC server is already running as :1"));
    assert.strictEqual(r.status, "error");
    assert.ok((r.message ?? "").includes("already running as :1"));
  });

  it("reports an error when the remote gave no result line", () => {
    const r = parseCreateDisplayOutput([CREATE_HOST_MARKER, "host", CREATE_RESULT_MARKER].join("\n"));
    assert.strictEqual(r.status, "error");
  });
});


describe("vnc discovery host info parser", () => {
  it("parses the hostname and OS id/version", () => {
    const text = output({ hostname: "labhost1", os: "rhel 7.9", list: [":1\t100"] });
    assert.deepStrictEqual(parseHostInfo(text), {
      hostname: "labhost1",
      osId: "rhel",
      osVersion: "7.9",
    });
  });

  it("tolerates a missing OS line", () => {
    const text = output({ hostname: "labbox" });
    const info = parseHostInfo(text);
    assert.strictEqual(info.hostname, "labbox");
    assert.strictEqual(info.osId, undefined);
  });

  it("returns empty fields for empty output", () => {
    assert.deepStrictEqual(parseHostInfo(""), {
      hostname: undefined,
      osId: undefined,
      osVersion: undefined,
    });
  });
});
