import * as assert from "node:assert";
import { desEcbEncrypt, vncPasswordToKey, vncAuthResponse } from "../../src/proxy/auth/vncDesAuth";

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.substr(i * 2, 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("DES core", () => {
  it("matches the classic FIPS known-answer vector", () => {
    // The textbook DES example: key, plaintext, and expected ciphertext.
    const key = hexToBytes("133457799BBCDFF1");
    const plaintext = hexToBytes("0123456789ABCDEF");
    const ciphertext = desEcbEncrypt(key, plaintext);
    assert.strictEqual(bytesToHex(ciphertext), "85e813540f0ab405");
  });

  it("encrypts a second independent block correctly in ECB mode", () => {
    // Known example: encrypting this block under this key yields all zeros.
    const key = hexToBytes("0E329232EA6D0D73");
    const plaintext = hexToBytes("8787878787878787");
    const ciphertext = desEcbEncrypt(key, plaintext);
    assert.strictEqual(bytesToHex(ciphertext), "0000000000000000");
  });

  it("rejects keys that are not 8 bytes", () => {
    assert.throws(() => desEcbEncrypt(new Uint8Array(7), new Uint8Array(8)));
  });

  it("rejects data that is not a multiple of 8 bytes", () => {
    assert.throws(() => desEcbEncrypt(new Uint8Array(8), new Uint8Array(9)));
  });
});

describe("VNC password key derivation", () => {
  it("reverses the bit order of each password byte", () => {
    // 'A' is 0x41 (0100 0001); bit-reversed it becomes 0x82 (1000 0010).
    const key = vncPasswordToKey("A");
    assert.strictEqual(key[0], 0x82);
    // Remaining bytes are zero-padded (bit reversal of 0 is 0).
    for (let i = 1; i < 8; i++) {
      assert.strictEqual(key[i], 0x00);
    }
  });

  it("truncates passwords longer than 8 characters", () => {
    const key = vncPasswordToKey("123456789");
    assert.strictEqual(key.length, 8);
  });
});

describe("VNC authentication response", () => {
  it("produces a 16-byte response for a 16-byte challenge", () => {
    const challenge = hexToBytes("00112233445566778899aabbccddeeff");
    const response = vncAuthResponse("secret", challenge);
    assert.strictEqual(response.length, 16);
  });

  it("is deterministic for the same password and challenge", () => {
    const challenge = hexToBytes("0102030405060708090a0b0c0d0e0f10");
    const a = vncAuthResponse("hunter2", challenge);
    const b = vncAuthResponse("hunter2", challenge);
    assert.strictEqual(bytesToHex(a), bytesToHex(b));
  });

  it("encrypts each 8-byte half of the challenge independently", () => {
    const challenge = hexToBytes("00000000000000000000000000000000");
    const response = vncAuthResponse("pass", challenge);
    const firstHalf = bytesToHex(response.subarray(0, 8));
    const secondHalf = bytesToHex(response.subarray(8, 16));
    // Two identical zero blocks under ECB must yield identical ciphertext.
    assert.strictEqual(firstHalf, secondHalf);
  });

  it("rejects a challenge that is not 16 bytes", () => {
    assert.throws(() => vncAuthResponse("pass", new Uint8Array(8)));
  });
});
