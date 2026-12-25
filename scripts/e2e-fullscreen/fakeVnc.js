// A tiny RFB 3.8 server for end-to-end checks. It offers VNC authentication,
// accepts any response, and serves a static gradient. Not a real VNC server.
const net = require("net");

const WIDTH = 640;
const HEIGHT = 400;

function frame() {
  // noVNC asks for 32 bpp little-endian true colour: bytes are R, G, B, X.
  const pixels = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 4;
      pixels[i] = Math.round((x / WIDTH) * 255);
      pixels[i + 1] = Math.round((y / HEIGHT) * 255);
      pixels[i + 2] = 160;
    }
  }
  const header = Buffer.alloc(16);
  header.writeUInt8(0, 0); // FramebufferUpdate
  header.writeUInt16BE(1, 2); // one rectangle
  header.writeUInt16BE(0, 4);
  header.writeUInt16BE(0, 6);
  header.writeUInt16BE(WIDTH, 8);
  header.writeUInt16BE(HEIGHT, 10);
  header.writeInt32BE(0, 12); // Raw
  return Buffer.concat([header, pixels]);
}

function startFakeVnc() {
  const stats = { connections: 0, open: 0, framesServed: 0, keyEvents: [] };
  const fullFrame = frame();
  const sockets = new Set();

  const server = net.createServer((socket) => {
    stats.connections += 1;
    stats.open += 1;
    sockets.add(socket);
    let buffer = Buffer.alloc(0);
    let waiter = null;
    const pump = () => {
      if (waiter && buffer.length >= waiter.n) {
        const { n, resolve } = waiter;
        waiter = null;
        const out = buffer.subarray(0, n);
        buffer = buffer.subarray(n);
        resolve(out);
      }
    };
    const read = (n) =>
      new Promise((resolve) => {
        waiter = { n, resolve };
        pump();
      });
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      pump();
    });
    socket.on("close", () => {
      stats.open -= 1;
      sockets.delete(socket);
    });
    socket.on("error", () => undefined);

    (async () => {
      socket.write("RFB 003.008\n");
      await read(12);
      socket.write(Buffer.from([1, 2])); // one security type: VNC authentication
      await read(1);
      socket.write(Buffer.alloc(16, 7)); // challenge
      await read(16);
      socket.write(Buffer.alloc(4)); // SecurityResult OK
      await read(1); // ClientInit
      const name = Buffer.from("Fake Desktop");
      const init = Buffer.alloc(24);
      init.writeUInt16BE(WIDTH, 0);
      init.writeUInt16BE(HEIGHT, 2);
      init.writeUInt8(32, 4); // bits per pixel
      init.writeUInt8(24, 5); // depth
      init.writeUInt8(0, 6); // little endian
      init.writeUInt8(1, 7); // true colour
      init.writeUInt16BE(255, 8);
      init.writeUInt16BE(255, 10);
      init.writeUInt16BE(255, 12);
      init.writeUInt8(0, 14);
      init.writeUInt8(8, 15);
      init.writeUInt8(16, 16);
      init.writeUInt32BE(name.length, 20);
      socket.write(Buffer.concat([init, name]));

      for (;;) {
        const type = (await read(1))[0];
        if (type === 0) {
          await read(19); // SetPixelFormat
        } else if (type === 2) {
          const head = await read(3);
          await read(head.readUInt16BE(1) * 4); // SetEncodings
        } else if (type === 3) {
          const req = await read(9); // FramebufferUpdateRequest
          if (req[0] === 0) {
            socket.write(fullFrame);
            stats.framesServed += 1;
          }
        } else if (type === 4) {
          const key = await read(7);
          stats.keyEvents.push({ down: key[0] === 1, keysym: key.readUInt32BE(3) });
        } else if (type === 5) {
          await read(5); // PointerEvent
        } else if (type === 6) {
          const head = await read(7);
          await read(head.readUInt32BE(3)); // ClientCutText
        } else {
          socket.destroy();
          return;
        }
      }
    })().catch(() => socket.destroy());
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: server.address().port,
        stats,
        // Simulates the server or network going away mid-session.
        dropAll: () => sockets.forEach((s) => s.destroy()),
        close: () => server.close(),
      });
    });
  });
}

module.exports = { startFakeVnc };
