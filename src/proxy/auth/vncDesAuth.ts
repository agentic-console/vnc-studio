/**
 * Minimal, dependency-free DES implementation used for VNC authentication.
 *
 * VNC "VNC Authentication" (security type 2) works as follows:
 *   1. The server sends a 16-byte random challenge.
 *   2. The client builds an 8-byte DES key from the password (truncated or
 *      zero-padded to 8 bytes). Each key byte has its bit order reversed,
 *      which is a well-known quirk of the original VNC implementation.
 *   3. The client DES-ECB-encrypts the challenge (two 8-byte blocks) with that
 *      key and returns the 16-byte result.
 *
 * Node's crypto module dropped first-class DES support to the OpenSSL legacy
 * provider in recent versions, so a small self-contained implementation keeps
 * authentication reliable across Node runtimes.
 */

// Initial permutation.
const IP = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
  62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
  57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
  61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];

// Final permutation (inverse of IP).
const FP = [
  40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31,
  38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
  36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27,
  34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];

// Expansion permutation.
const E = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9, 8, 9, 10, 11,
  12, 13, 12, 13, 14, 15, 16, 17, 16, 17, 18, 19, 20, 21, 20, 21,
  22, 23, 24, 25, 24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];

// Permutation after the S-boxes.
const P = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
  2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];

// Permuted choice 1 (key schedule).
const PC1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
  10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
  63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
  14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];

// Permuted choice 2 (key schedule).
const PC2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10,
  23, 19, 12, 4, 26, 8, 16, 7, 27, 20, 13, 2,
  41, 52, 31, 37, 47, 55, 30, 40, 51, 45, 33, 48,
  44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];

// Per-round left-rotation schedule.
const SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];

// The eight S-boxes.
const SBOX = [
  [
    14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7,
    0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8,
    4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0,
    15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13,
  ],
  [
    15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10,
    3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5,
    0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15,
    13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9,
  ],
  [
    10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8,
    13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1,
    13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7,
    1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12,
  ],
  [
    7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15,
    13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9,
    10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4,
    3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14,
  ],
  [
    2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9,
    14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6,
    4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14,
    11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3,
  ],
  [
    12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11,
    10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8,
    9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6,
    4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13,
  ],
  [
    4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1,
    13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6,
    1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2,
    6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12,
  ],
  [
    13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7,
    1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2,
    7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8,
    2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11,
  ],
];

/** Convert an 8-byte buffer into an array of 64 bits (MSB first). */
function bytesToBits(bytes: Uint8Array): number[] {
  const bits: number[] = new Array(bytes.length * 8);
  for (let i = 0; i < bytes.length; i++) {
    for (let b = 0; b < 8; b++) {
      bits[i * 8 + b] = (bytes[i] >> (7 - b)) & 1;
    }
  }
  return bits;
}

/** Convert an array of bits (MSB first) back into bytes. */
function bitsToBytes(bits: number[]): Uint8Array {
  const bytes = new Uint8Array(bits.length / 8);
  for (let i = 0; i < bytes.length; i++) {
    let value = 0;
    for (let b = 0; b < 8; b++) {
      value = (value << 1) | bits[i * 8 + b];
    }
    bytes[i] = value;
  }
  return bytes;
}

function permute(input: number[], table: number[]): number[] {
  const out: number[] = new Array(table.length);
  for (let i = 0; i < table.length; i++) {
    out[i] = input[table[i] - 1];
  }
  return out;
}

function leftRotate(bits: number[], count: number): number[] {
  return bits.slice(count).concat(bits.slice(0, count));
}

/** Build the 16 per-round 48-bit subkeys from an 8-byte key. */
function buildSubkeys(key: Uint8Array): number[][] {
  const keyBits = bytesToBits(key);
  const permuted = permute(keyBits, PC1);
  let c = permuted.slice(0, 28);
  let d = permuted.slice(28, 56);
  const subkeys: number[][] = [];
  for (let round = 0; round < 16; round++) {
    c = leftRotate(c, SHIFTS[round]);
    d = leftRotate(d, SHIFTS[round]);
    subkeys.push(permute(c.concat(d), PC2));
  }
  return subkeys;
}

function feistel(right: number[], subkey: number[]): number[] {
  const expanded = permute(right, E);
  const xored = expanded.map((bit, i) => bit ^ subkey[i]);
  const sboxOut: number[] = [];
  for (let i = 0; i < 8; i++) {
    const block = xored.slice(i * 6, i * 6 + 6);
    const row = (block[0] << 1) | block[5];
    const col = (block[1] << 3) | (block[2] << 2) | (block[3] << 1) | block[4];
    const value = SBOX[i][row * 16 + col];
    sboxOut.push((value >> 3) & 1, (value >> 2) & 1, (value >> 1) & 1, value & 1);
  }
  return permute(sboxOut, P);
}

/** Encrypt a single 8-byte block with DES. */
function encryptBlock(block: Uint8Array, subkeys: number[][]): Uint8Array {
  let bits = permute(bytesToBits(block), IP);
  let left = bits.slice(0, 32);
  let right = bits.slice(32, 64);
  for (let round = 0; round < 16; round++) {
    const previousRight = right;
    const f = feistel(right, subkeys[round]);
    right = left.map((bit, i) => bit ^ f[i]);
    left = previousRight;
  }
  // Note the swap: final block is R16 || L16.
  bits = permute(right.concat(left), FP);
  return bitsToBytes(bits);
}

/**
 * Encrypt arbitrary-length data (a multiple of 8 bytes) in ECB mode.
 */
export function desEcbEncrypt(key: Uint8Array, data: Uint8Array): Uint8Array {
  if (key.length !== 8) {
    throw new Error("DES key must be exactly 8 bytes");
  }
  if (data.length % 8 !== 0) {
    throw new Error("DES data length must be a multiple of 8 bytes");
  }
  const subkeys = buildSubkeys(key);
  const out = new Uint8Array(data.length);
  for (let offset = 0; offset < data.length; offset += 8) {
    const block = data.subarray(offset, offset + 8);
    out.set(encryptBlock(block, subkeys), offset);
  }
  return out;
}

/** Reverse the bit order within a single byte (the VNC key quirk). */
function reverseBits(byte: number): number {
  let result = 0;
  for (let i = 0; i < 8; i++) {
    result = (result << 1) | ((byte >> i) & 1);
  }
  return result;
}

/**
 * Build the 8-byte DES key from a VNC password. The password is truncated or
 * zero-padded to 8 bytes and each byte's bits are reversed.
 */
export function vncPasswordToKey(password: string): Uint8Array {
  const key = new Uint8Array(8);
  const bytes = Buffer.from(password, "latin1");
  for (let i = 0; i < 8; i++) {
    key[i] = reverseBits(i < bytes.length ? bytes[i] : 0);
  }
  return key;
}

/**
 * Compute the VNC authentication response for a 16-byte server challenge.
 */
export function vncAuthResponse(password: string, challenge: Uint8Array): Uint8Array {
  if (challenge.length !== 16) {
    throw new Error("VNC challenge must be exactly 16 bytes");
  }
  const key = vncPasswordToKey(password);
  return desEcbEncrypt(key, challenge);
}
