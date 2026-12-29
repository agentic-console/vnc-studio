// Renders the still images of the 3D scene used by the plain page (reduced motion,
// no JavaScript, weak devices) and as the poster while the 3D stage loads.
// It opens the built site in headless Chrome, scrolls to each act, and captures
// the square the scene is framed in. Needs a GPU, so the results are committed.
// Build first: cd site; npm run build
// Usage: node scripts/render-site-stills.js   (set CHROME_EXE / PYTHON_EXE if needed)
const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { Cdp } = require("./e2e-fullscreen/cdp");

const root = path.join(__dirname, "..");
const dist = path.join(root, "site", "dist");
const outDir = path.join(root, "site", "public", "stills");
const chrome =
  process.env.CHROME_EXE ||
  [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((p) => fs.existsSync(p));
if (!chrome) {
  throw new Error("Chrome not found. Set CHROME_EXE.");
}

// Scroll progress at which each act is at rest (see site/src/timeline.js).
const ACTS = { hero: 0, linux: 0.26, windows: 0.46, macos: 0.65 };
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".webp": "image/webp", ".png": "image/png", ".woff2": "font/woff2" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = path.join(dist, name.endsWith("/") ? `${name}index.html` : name);
    if (!file.startsWith(dist) || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vncstudio-stills-"));
  const debugPort = 9300 + Math.floor(Math.random() * 400);
  const browser = spawn(chrome, ["--headless=new", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${path.join(tmp, "profile")}`, "--hide-scrollbars", "--no-first-run", "about:blank"]);
  let cdp;
  for (let i = 0; i < 50 && !cdp; i++) {
    cdp = await Cdp.connect(debugPort).catch(() => undefined);
    await sleep(200);
  }
  try {
    const session = await cdp.session((await cdp.targets("page"))[0].targetId);
    const run = (expression) => cdp.evaluate(session, undefined, expression);
    await cdp.send("Page.enable", {}, session);
    // A tall window, so the framing square is large, at twice the pixel density.
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1800, height: 1000, deviceScaleFactor: 2, mobile: false }, session);
    await cdp.send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/?tier=cinematic` }, session);
    for (let i = 0; i < 150 && !(await run("document.documentElement.classList.contains('gl-ready')").catch(() => false)); i++) {
      await sleep(100);
    }
    const stage = await run("window.__stage ? JSON.stringify(window.__stage()) : ''");
    if (!stage.includes("cinematic")) {
      throw new Error(`The cinematic stage did not start (${stage || "no stage"}).`);
    }
    await sleep(1500);
    for (const [name, p] of Object.entries(ACTS)) {
      await run(`(() => { const s = document.querySelector(".story"), pin = document.querySelector(".pin");
        scrollTo(0, s.offsetTop + ${p} * (s.offsetHeight - pin.offsetHeight)); })()`);
      await sleep(1200);
      // The clip is in page coordinates, so add the scroll offset to the on-screen box.
      const r = JSON.parse(await run(`(() => { const b = document.querySelector(".fig-hero-still img").getBoundingClientRect();
        return JSON.stringify({ x: b.x + scrollX, y: b.y + scrollY, width: b.width, height: b.height }); })()`));
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", clip: { x: r.x, y: r.y, width: r.width, height: r.height, scale: 1 } }, session);
      fs.writeFileSync(path.join(tmp, `${name}.png`), Buffer.from(data, "base64"));
      const now = await run("JSON.stringify(window.__stage())");
      if (!now.includes('"level":0')) {
        throw new Error(`The scene dropped quality on this machine, so the stills would not match (${now}).`);
      }
      console.log(`${name}: captured ${Math.round(r.width * 2)} px square at p=${p}`);
    }
  } finally {
    cdp?.close();
    browser.kill();
    server.close();
  }

  fs.mkdirSync(outDir, { recursive: true });
  const py = [
    "import sys",
    "from PIL import Image",
    "tmp, out = sys.argv[1], sys.argv[2]",
    "for name in sys.argv[3:]:",
    "    im = Image.open(f'{tmp}/{name}.png').convert('RGB')",
    "    assert im.width >= 1200 and abs(im.width - im.height) <= 2, im.size",
    "    for size, quality in ((1200, 80), (720, 78)):",
    "        im.resize((size, size), Image.LANCZOS).save(f'{out}/{name}-{size}.webp', 'WEBP', quality=quality, method=6)",
  ].join("\n");
  execFileSync(process.env.PYTHON_EXE || "python", ["-c", py, tmp, outDir, ...Object.keys(ACTS)], { stdio: "inherit" });
  await sleep(500);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  for (const file of fs.readdirSync(outDir).sort()) {
    console.log(`${file}  ${fs.statSync(path.join(outDir, file)).size} bytes`);
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
