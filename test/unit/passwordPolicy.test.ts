import * as assert from "node:assert";
import { askpassCacheKey, hostFromPrompt, isTargetHostPrompt } from "../../src/ssh/passwordPolicy";

describe("passwordPolicy.hostFromPrompt", () => {
  it("extracts the host from common ssh password prompts", () => {
    assert.strictEqual(hostFromPrompt("user@server.example.com's password:"), "server.example.com");
    assert.strictEqual(hostFromPrompt("(admin@10.0.0.5) Password:"), "10.0.0.5");
    assert.strictEqual(hostFromPrompt("bob@host-1's password: "), "host-1");
  });

  it("returns undefined when no host is present", () => {
    assert.strictEqual(hostFromPrompt("Enter passphrase for key '/home/u/.ssh/id_rsa':"), undefined);
    assert.strictEqual(hostFromPrompt("Password:"), undefined);
    assert.strictEqual(hostFromPrompt(""), undefined);
  });
});

describe("passwordPolicy.askpassCacheKey", () => {
  it("keys by host and kind so distinct hops do not collide", () => {
    const hopKey = askpassCacheKey("bastion.example.com", "target", "password");
    const targetKey = askpassCacheKey("target.example.com", "target", "password");
    assert.notStrictEqual(hopKey, targetKey);
  });

  it("separates password from passphrase for the same host", () => {
    assert.notStrictEqual(
      askpassCacheKey("host", "host", "password"),
      askpassCacheKey("host", "host", "passphrase")
    );
  });

  it("falls back to the alias scope when no host is parsed", () => {
    assert.strictEqual(askpassCacheKey(undefined, "myalias", "password"), "myalias::password");
  });

  it("is case-insensitive on the host scope", () => {
    assert.strictEqual(
      askpassCacheKey("Host.Example.COM", "a", "password"),
      askpassCacheKey("host.example.com", "a", "password")
    );
  });
});

describe("passwordPolicy.isTargetHostPrompt", () => {
  it("treats a prompt with no parsed host as the target", () => {
    assert.strictEqual(isTargetHostPrompt(undefined, "prod"), true);
    assert.strictEqual(isTargetHostPrompt("", "prod"), true);
  });

  it("matches the target by alias (case-insensitive)", () => {
    assert.strictEqual(isTargetHostPrompt("prod", "prod"), true);
    assert.strictEqual(isTargetHostPrompt("PROD", "prod"), true);
  });

  it("matches the target by resolved HostName", () => {
    assert.strictEqual(isTargetHostPrompt("10.0.0.5", "prod", "10.0.0.5"), true);
    assert.strictEqual(isTargetHostPrompt("server.example.com", "prod", "Server.Example.com"), true);
  });

  it("rejects a different host (a jump/bastion) so the target password is not leaked to it", () => {
    assert.strictEqual(isTargetHostPrompt("bastion.example.com", "prod", "10.0.0.5"), false);
    assert.strictEqual(isTargetHostPrompt("jump", "prod"), false);
  });
});
