import * as assert from "node:assert";
import {
  validateHost,
  validatePort,
  validateProfileName,
  displayToPort,
} from "../../src/connection/validation";

describe("connection input validation", () => {
  describe("validateHost", () => {
    it("accepts IPv4 addresses", () => {
      assert.strictEqual(validateHost("203.0.113.21"), undefined);
      assert.strictEqual(validateHost("10.0.0.1"), undefined);
    });

    it("accepts host names", () => {
      assert.strictEqual(validateHost("labhost3"), undefined);
      assert.strictEqual(validateHost("vnc.example.com"), undefined);
    });

    it("accepts IPv6 literals", () => {
      assert.strictEqual(validateHost("::1"), undefined);
      assert.strictEqual(validateHost("fe80::1"), undefined);
    });

    it("rejects empty input", () => {
      assert.ok(validateHost("") !== undefined);
      assert.ok(validateHost("   ") !== undefined);
    });

    it("rejects host names with spaces", () => {
      assert.ok(validateHost("bad host") !== undefined);
    });

    it("rejects IPv4 with out-of-range octets", () => {
      assert.ok(validateHost("256.1.1.1") !== undefined);
      assert.ok(validateHost("10.0.0.999") !== undefined);
    });
  });

  describe("validatePort", () => {
    it("accepts ports in range", () => {
      assert.strictEqual(validatePort("5900"), undefined);
      assert.strictEqual(validatePort("1"), undefined);
      assert.strictEqual(validatePort("65535"), undefined);
    });

    it("rejects out-of-range or non-numeric ports", () => {
      assert.ok(validatePort("0") !== undefined);
      assert.ok(validatePort("65536") !== undefined);
      assert.ok(validatePort("abc") !== undefined);
      assert.ok(validatePort("55.5") !== undefined);
    });
  });

  describe("validateProfileName", () => {
    it("accepts a normal name", () => {
      assert.strictEqual(validateProfileName("RHEL Lab :95"), undefined);
    });

    it("rejects empty names", () => {
      assert.ok(validateProfileName("") !== undefined);
      assert.ok(validateProfileName("   ") !== undefined);
    });

    it("rejects overly long names", () => {
      assert.ok(validateProfileName("x".repeat(61)) !== undefined);
    });
  });

  describe("displayToPort", () => {
    it("maps small display numbers to 5900+display", () => {
      assert.strictEqual(displayToPort("0"), 5900);
      assert.strictEqual(displayToPort("95"), 5995);
    });

    it("leaves real ports unchanged", () => {
      assert.strictEqual(displayToPort("5900"), 5900);
      assert.strictEqual(displayToPort("5995"), 5995);
    });
  });
});
