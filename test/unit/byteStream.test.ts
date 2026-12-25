import * as assert from "node:assert";
import { PassThrough } from "node:stream";
import { ByteStream } from "../../src/proxy/byteStream";

describe("ByteStream read bounds", () => {
  it("reads exactly the requested number of bytes", async () => {
    const socket = new PassThrough();
    const stream = new ByteStream(socket);
    socket.write(Buffer.from([1, 2, 3, 4, 5]));
    const out = await stream.read(3);
    assert.deepStrictEqual(Array.from(out), [1, 2, 3]);
  });

  it("rejects a read larger than the cap without buffering it (DoS guard)", async () => {
    const socket = new PassThrough();
    const stream = new ByteStream(socket);
    // A hostile server could send a 4 GB length prefix; the reader must refuse
    // rather than attempt to buffer that many bytes.
    await assert.rejects(() => stream.read(0xffffffff), /out-of-range handshake read/);
  });

  it("rejects a negative or non-integer read length", async () => {
    const socket = new PassThrough();
    const stream = new ByteStream(socket);
    await assert.rejects(() => stream.read(-1), /out-of-range handshake read/);
    await assert.rejects(() => stream.read(1.5), /out-of-range handshake read/);
  });
});
