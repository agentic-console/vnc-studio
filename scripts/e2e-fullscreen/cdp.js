// Minimal Chrome DevTools Protocol client. The end-to-end suite uses it to press
// real keys, read the viewer's DOM and take screenshots in the VS Code under test.
const fs = require("fs");
const http = require("http");
const WebSocket = require("ws");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function getJson(port, path) {
  return new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port, path }, (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      })
      .on("error", reject);
  });
}

class Cdp {
  static async connect(port) {
    const { webSocketDebuggerUrl } = await getJson(port, "/json/version");
    const ws = new WebSocket(webSocketDebuggerUrl, { perMessageDeflate: false });
    await new Promise((resolve, reject) => {
      ws.once("open", resolve);
      ws.once("error", reject);
    });
    return new Cdp(ws);
  }

  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.sessions = new Map(); // targetId -> sessionId
    this.contexts = new Map(); // sessionId -> Set of execution context ids
    ws.on("message", (data) => this.receive(JSON.parse(data.toString())));
  }

  receive(msg) {
    if (msg.id) {
      const waiter = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (waiter) {
        clearTimeout(waiter.timer);
        msg.error ? waiter.reject(new Error(msg.error.message)) : waiter.resolve(msg.result);
      }
      return;
    }
    const contexts = this.contexts.get(msg.sessionId);
    if (msg.method === "Runtime.executionContextCreated" && contexts) {
      contexts.add(msg.params.context.id);
    } else if (msg.method === "Runtime.executionContextDestroyed" && contexts) {
      contexts.delete(msg.params.executionContextId);
    } else if (msg.method === "Runtime.executionContextsCleared" && contexts) {
      contexts.clear();
    } else if (msg.method === "Target.detachedFromTarget") {
      for (const [targetId, sessionId] of this.sessions) {
        if (sessionId === msg.params.sessionId) {
          this.sessions.delete(targetId);
        }
      }
    }
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async targets(...types) {
    const { targetInfos } = await this.send("Target.getTargets");
    return types.length ? targetInfos.filter((t) => types.includes(t.type)) : targetInfos;
  }

  async session(targetId) {
    let sessionId = this.sessions.get(targetId);
    if (!sessionId) {
      ({ sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true }));
      this.sessions.set(targetId, sessionId);
      this.contexts.set(sessionId, new Set());
      await this.send("Runtime.enable", {}, sessionId);
    }
    return sessionId;
  }

  async evaluate(sessionId, contextId, expression) {
    const params = { expression, returnByValue: true, awaitPromise: true };
    if (contextId !== undefined) {
      params.contextId = contextId;
    }
    const result = await this.send("Runtime.evaluate", params, sessionId);
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception && result.exceptionDetails.exception.description;
      throw new Error(detail || result.exceptionDetails.text);
    }
    return result.result.value;
  }

  // Find the document (in any window or frame) for which `test` evaluates to true.
  async findDocument(test) {
    for (const target of await this.targets("page", "iframe", "webview")) {
      const sessionId = await this.session(target.targetId).catch(() => undefined);
      if (!sessionId) {
        continue;
      }
      for (const contextId of [...this.contexts.get(sessionId)]) {
        if (await this.evaluate(sessionId, contextId, test).catch(() => false)) {
          return { sessionId, contextId, target };
        }
      }
    }
    return undefined;
  }

  async waitForDocument(test, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const found = await this.findDocument(test);
      if (found) {
        return found;
      }
      await sleep(250);
    }
    return undefined;
  }

  async screenshot(targetId, file) {
    const sessionId = await this.session(targetId);
    const { data } = await this.send("Page.captureScreenshot", { format: "png" }, sessionId);
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }

  close() {
    this.ws.close();
  }
}

const KEYS = {
  a: { key: "a", code: "KeyA", vk: 65, text: "a" },
  f: { key: "f", code: "KeyF", vk: 70, text: "f" },
  Escape: { key: "Escape", code: "Escape", vk: 27 },
  Enter: { key: "Enter", code: "Enter", vk: 13, text: "\r" },
  ArrowRight: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  Control: { key: "Control", code: "ControlLeft", vk: 17, bit: 2 },
  Alt: { key: "Alt", code: "AltLeft", vk: 18, bit: 1 },
  Meta: { key: "Meta", code: "MetaLeft", vk: 91, bit: 4 },
};

// Trusted key input. Dispatching a key also gives that window keyboard focus,
// as a real key press implies, so send keys only to the window a person would be in.
function keyEvent(cdp, sessionId, type, k, modifiers, text) {
  return cdp.send(
    "Input.dispatchKeyEvent",
    {
      type,
      modifiers,
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.vk,
      nativeVirtualKeyCode: k.vk,
      ...(text ? { text } : {}),
    },
    sessionId
  );
}

async function keyDown(cdp, sessionId, name, held = []) {
  let modifiers = 0;
  for (const h of held) {
    modifiers |= KEYS[h].bit;
    await keyEvent(cdp, sessionId, "rawKeyDown", KEYS[h], modifiers);
    await sleep(40);
  }
  const text = held.length ? undefined : KEYS[name].text;
  await keyEvent(cdp, sessionId, text ? "keyDown" : "rawKeyDown", KEYS[name], modifiers, text);
}

async function keyUp(cdp, sessionId, name, held = []) {
  let modifiers = held.reduce((bits, h) => bits | KEYS[h].bit, 0);
  await keyEvent(cdp, sessionId, "keyUp", KEYS[name], modifiers);
  for (const h of [...held].reverse()) {
    modifiers &= ~KEYS[h].bit;
    await keyEvent(cdp, sessionId, "keyUp", KEYS[h], modifiers);
  }
}

// Press and release one key, optionally while holding modifiers.
async function press(cdp, sessionId, name, held = []) {
  await keyDown(cdp, sessionId, name, held);
  await sleep(40);
  await keyUp(cdp, sessionId, name, held);
}

module.exports = { Cdp, press, keyDown, keyUp };
