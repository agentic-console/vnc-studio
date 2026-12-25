import * as assert from "node:assert";
import { chooseSubType, veNCryptSubTypeName } from "../../src/proxy/auth/venCrypt";
import { VeNCryptSubType } from "../../src/proxy/types";

const baseOptions = {
  credentials: {},
  allowInsecure: false,
  tlsRejectUnauthorized: false,
};

describe("VeNCrypt sub-type selection", () => {
  it("prefers X509+Plain when a username is supplied", () => {
    const chosen = chooseSubType(
      [VeNCryptSubType.X509Plain, VeNCryptSubType.X509Vnc, VeNCryptSubType.X509None],
      { ...baseOptions, credentials: { username: "alice", password: "pw" } }
    );
    assert.strictEqual(chosen, VeNCryptSubType.X509Plain);
  });

  it("prefers an encrypted VNC sub-type when only a password is supplied", () => {
    const chosen = chooseSubType(
      [VeNCryptSubType.X509Vnc, VeNCryptSubType.X509None],
      { ...baseOptions, credentials: { password: "pw" } }
    );
    assert.strictEqual(chosen, VeNCryptSubType.X509Vnc);
  });

  it("falls back to an encrypted None sub-type when no credentials match", () => {
    const chosen = chooseSubType([VeNCryptSubType.TLSNone], { ...baseOptions });
    assert.strictEqual(chosen, VeNCryptSubType.TLSNone);
  });

  it("never chooses unencrypted Plain unless insecure mode is enabled", () => {
    const secure = chooseSubType([VeNCryptSubType.Plain], {
      ...baseOptions,
      credentials: { username: "a", password: "b" },
    });
    assert.strictEqual(secure, undefined);

    const insecure = chooseSubType([VeNCryptSubType.Plain], {
      ...baseOptions,
      allowInsecure: true,
      credentials: { username: "a", password: "b" },
    });
    assert.strictEqual(insecure, VeNCryptSubType.Plain);
  });

  it("returns undefined when nothing is supported", () => {
    const chosen = chooseSubType([9999], { ...baseOptions });
    assert.strictEqual(chosen, undefined);
  });

  it("prefers X509 over plain TLS for equivalent auth", () => {
    const chosen = chooseSubType(
      [VeNCryptSubType.TLSPlain, VeNCryptSubType.X509Plain],
      { ...baseOptions, credentials: { username: "a", password: "b" } }
    );
    assert.strictEqual(chosen, VeNCryptSubType.X509Plain);
  });

  it("refuses anonymous TLS when certificate verification is required", () => {
    const chosen = chooseSubType([VeNCryptSubType.TLSVnc, VeNCryptSubType.TLSNone], {
      ...baseOptions,
      credentials: { password: "pw" },
      verifyServerCert: true,
    });
    assert.strictEqual(chosen, undefined);
  });

  it("selects an X509 sub-type when certificate verification is required", () => {
    const chosen = chooseSubType(
      [VeNCryptSubType.TLSVnc, VeNCryptSubType.X509Vnc],
      { ...baseOptions, credentials: { password: "pw" }, verifyServerCert: true }
    );
    assert.strictEqual(chosen, VeNCryptSubType.X509Vnc);
  });

  it("never falls back to Plain when certificate verification is required", () => {
    const chosen = chooseSubType([VeNCryptSubType.Plain], {
      ...baseOptions,
      allowInsecure: true,
      verifyServerCert: true,
      credentials: { username: "a", password: "b" },
    });
    assert.strictEqual(chosen, undefined);
  });
});

describe("VeNCrypt naming", () => {
  it("maps known sub-types to readable names", () => {
    assert.strictEqual(veNCryptSubTypeName(VeNCryptSubType.X509Plain), "X509+Plain");
    assert.strictEqual(veNCryptSubTypeName(VeNCryptSubType.TLSVnc), "TLS+VNC");
  });

  it("labels unknown sub-types defensively", () => {
    assert.match(veNCryptSubTypeName(42), /Unknown\(42\)/);
  });
});
