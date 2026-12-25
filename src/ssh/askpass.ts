// Standalone SSH_ASKPASS helper. OpenSSH runs this program (with the prompt text
// as argv[2..]) whenever it needs a password, passphrase or a yes/no
// confirmation and no terminal is available. We forward the prompt to the
// extension over a loopback TCP socket and print the answer the extension
// returns on stdout, which is exactly what ssh expects.
//
// This file is bundled to dist/askpass.js and launched by a tiny per-platform
// wrapper script. It must not import vscode (it runs in a plain Node process
// spawned by ssh) and should depend only on the Node standard library.
import * as net from "net";

function fail(message: string): never {
  process.stderr.write(`vnc-studio askpass: ${message}\n`);
  // Exit non-zero with no stdout so ssh treats the prompt as unanswered.
  process.exit(1);
}

function main(): void {
  const endpoint = process.env.VNCSTUDIO_ASKPASS_ENDPOINT;
  const token = process.env.VNCSTUDIO_ASKPASS_TOKEN;
  const flow = process.env.VNCSTUDIO_ASKPASS_FLOW;
  // The prompt text comes from the SSH server and is untrusted. The launcher
  // passes it through the VNCSTUDIO_ASKPASS_PROMPT environment variable rather than
  // on the command line, so a hostile server cannot smuggle shell metacharacters
  // through a Windows .cmd wrapper's argument expansion. Fall back to argv for
  // any older launcher that still forwards the prompt as arguments.
  const promptFromEnv = process.env.VNCSTUDIO_ASKPASS_PROMPT;
  const prompt = (promptFromEnv ?? process.argv.slice(2).join(" ")).trim();

  if (!endpoint || !token) {
    fail("not configured (missing endpoint/token).");
  }

  const [host, portStr] = endpoint.split(":");
  const port = Number(portStr);
  if (!host || !Number.isInteger(port)) {
    fail(`invalid endpoint '${endpoint}'.`);
  }

  const socket = net.connect({ host, port });
  let response = "";
  let settled = false;

  const finish = (answer: string | undefined, code: number): void => {
    if (settled) {
      return;
    }
    settled = true;
    socket.destroy();
    if (answer !== undefined) {
      // ssh reads the secret up to the first newline.
      process.stdout.write(answer.endsWith("\n") ? answer : `${answer}\n`);
    }
    process.exit(code);
  };

  // Never hang ssh: if the extension does not answer in time, give up.
  const timer = setTimeout(() => finish(undefined, 1), 120000);
  timer.unref?.();

  socket.setEncoding("utf8");
  socket.on("connect", () => {
    socket.write(`${JSON.stringify({ token, prompt, flow })}\n`);
  });
  socket.on("data", (chunk: string) => {
    response += chunk;
    const nl = response.indexOf("\n");
    if (nl === -1) {
      return;
    }
    clearTimeout(timer);
    let payload: { ok?: boolean; answer?: string } = {};
    try {
      payload = JSON.parse(response.slice(0, nl));
    } catch {
      finish(undefined, 1);
      return;
    }
    if (payload.ok && typeof payload.answer === "string") {
      finish(payload.answer, 0);
    } else {
      // User cancelled: exit non-zero so ssh aborts this auth method.
      finish(undefined, 1);
    }
  });
  socket.on("error", () => finish(undefined, 1));
}

main();
