import { Duplex } from "node:stream";

/**
 * Wraps a duplex stream (TCP or TLS socket) and exposes a promise-based API to
 * read an exact number of bytes. This makes the RFB handshake, which is a
 * sequence of fixed and length-prefixed fields, straightforward to express.
 *
 * Once the handshake is complete the underlying socket is handed off for raw
 * piping, so this reader stops consuming data after `release()` is called.
 */
/**
 * Upper bound on any single handshake read. Every legitimate RFB handshake
 * field is tiny (a 12-byte version, a <=1 KB security-type list, a 16-byte
 * challenge, or a bounded reason string); once the handshake completes the
 * socket is handed off for raw piping and no longer read through here. Capping
 * the read length stops a hostile or malfunctioning server from supplying a
 * huge length prefix that would make us buffer unbounded memory (DoS).
 */
const MAX_READ_BYTES = 1 * 1024 * 1024;

export class ByteStream {
  private buffer: Buffer = Buffer.alloc(0);
  private pending: { length: number; resolve: (buf: Buffer) => void; reject: (err: Error) => void } | undefined;
  private released = false;
  private error: Error | undefined;

  constructor(private readonly socket: Duplex) {
    this.onData = this.onData.bind(this);
    this.onError = this.onError.bind(this);
    this.onClose = this.onClose.bind(this);
    socket.on("data", this.onData);
    socket.on("error", this.onError);
    socket.on("close", this.onClose);
  }

  private onData(chunk: Buffer): void {
    if (this.released) {
      return;
    }
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.tryResolve();
  }

  private onError(err: Error): void {
    this.error = err;
    if (this.pending) {
      const p = this.pending;
      this.pending = undefined;
      p.reject(err);
    }
  }

  private onClose(): void {
    if (this.pending && !this.released) {
      const p = this.pending;
      this.pending = undefined;
      p.reject(this.error ?? new Error("Connection closed during handshake"));
    }
  }

  private tryResolve(): void {
    if (!this.pending) {
      return;
    }
    if (this.buffer.length >= this.pending.length) {
      const { length, resolve } = this.pending;
      this.pending = undefined;
      const out = this.buffer.subarray(0, length);
      this.buffer = this.buffer.subarray(length);
      resolve(Buffer.from(out));
    }
  }

  /** Read exactly `length` bytes, resolving once they are available. */
  read(length: number): Promise<Buffer> {
    if (this.error) {
      return Promise.reject(this.error);
    }
    if (this.released) {
      return Promise.reject(new Error("ByteStream has been released"));
    }
    if (!Number.isInteger(length) || length < 0 || length > MAX_READ_BYTES) {
      return Promise.reject(
        new Error(`Refusing an out-of-range handshake read (${length} bytes)`)
      );
    }
    if (this.pending) {
      return Promise.reject(new Error("Concurrent reads are not supported"));
    }
    return new Promise<Buffer>((resolve, reject) => {
      this.pending = { length, resolve, reject };
      this.tryResolve();
    });
  }

  /** Read a single unsigned byte. */
  async readU8(): Promise<number> {
    const b = await this.read(1);
    return b[0];
  }

  /** Read a big-endian unsigned 16-bit value. */
  async readU16(): Promise<number> {
    const b = await this.read(2);
    return b.readUInt16BE(0);
  }

  /** Read a big-endian unsigned 32-bit value. */
  async readU32(): Promise<number> {
    const b = await this.read(4);
    return b.readUInt32BE(0);
  }

  /** Write bytes to the underlying socket. */
  write(data: Buffer | Uint8Array): void {
    this.socket.write(Buffer.from(data));
  }

  /**
   * Stop intercepting the stream and return any bytes that were buffered but
   * not yet consumed, so the caller can forward them before raw piping.
   */
  release(): Buffer {
    this.released = true;
    this.socket.removeListener("data", this.onData);
    this.socket.removeListener("error", this.onError);
    this.socket.removeListener("close", this.onClose);
    const leftover = this.buffer;
    this.buffer = Buffer.alloc(0);
    return leftover;
  }
}
