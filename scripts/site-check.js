// Checks the built landing page (site/dist) in headless Chrome across screen sizes.
// For each size it scrolls through the story, records what is visible, and saves
// screenshots. Build first: cd site; npm run build
// Usage: node scripts/site-check.js [output folder]   (set CHROME_EXE if needed)
//        node scripts/site-check.js --serve [port]    serves the build, compressed as GitHub Pages does
// SITE_SIZES=<regex> limits the sizes. SITE_CHROME_FLAGS adds Chrome flags, for example
// "--disable-gpu-vsync --disable-frame-rate-limit" to time the scene without the display's cap.
const { spawn } = require("child_process");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const { Cdp } = require("./e2e-fullscreen/cdp");

const dist = path.join(__dirname, "..", "site", "dist");
const out = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : path.join(os.tmpdir(), "vncstudio-site-shots");
const chrome =
  process.env.CHROME_EXE ||
  [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((p) => fs.existsSync(p));

const SIZES = [
  { name: "small-320x568", width: 320, height: 568, scale: 2, mobile: true },
  { name: "phone-360x640", width: 360, height: 640, scale: 2, mobile: true },
  { name: "phone-390x844", width: 390, height: 844, scale: 2, mobile: true },
  { name: "phone-wide-844x390", width: 844, height: 390, scale: 2, mobile: true },
  { name: "tablet-768x1024", width: 768, height: 1024, scale: 1, mobile: true },
  { name: "tablet-wide-1024x768", width: 1024, height: 768, scale: 1, mobile: true },
  { name: "laptop-1366x768", width: 1366, height: 768, scale: 1 },
  { name: "desktop-1536x864", width: 1536, height: 864, scale: 1 },
  { name: "desktop-1920x1080", width: 1920, height: 1080, scale: 1 },
  { name: "ultrawide-2560x1080", width: 2560, height: 1080, scale: 1 },
  { name: "ultrawide-3440x1440", width: 3440, height: 1440, scale: 1 },
];
const only = process.env.SITE_SIZES ? new RegExp(process.env.SITE_SIZES) : /./;
const STOPS = [0, 0.25, 0.36, 0.45, 0.64, 0.83, 0.9, 0.97];
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".txt": "text/plain", ".webp": "image/webp", ".png": "image/png", ".woff2": "font/woff2" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function serve(port = 0) {
  const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const file = path.join(dist, name.endsWith("/") ? `${name}index.html` : name);
    if (!file.startsWith(dist) || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    const type = TYPES[path.extname(file)] || "application/octet-stream";
    // Compress text as GitHub Pages does, so the reported transfer sizes are realistic.
    if (type.startsWith("text/")) {
      res.writeHead(200, { "Content-Type": type, "Content-Encoding": "gzip" });
      res.end(zlib.gzipSync(fs.readFileSync(file)));
      return;
    }
    res.writeHead(200, { "Content-Type": type });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

async function connect(port) {
  for (let i = 0; i < 50; i++) {
    try {
      return await Cdp.connect(port);
    } catch {
      await sleep(200);
    }
  }
  throw new Error("Chrome did not open its debugging port.");
}

// Reports the pinned stage as a visitor would see it at the current scroll position.
const PROBE = `(() => {
  const vh = innerHeight, vw = innerWidth;
  const act = document.querySelector(".act.on");
  const copy = act && act.querySelector(".copy").getBoundingClientRect();
  const fig = document.querySelector(".act-linux .fig img").getBoundingClientRect();
  const head = document.querySelector(".top").getBoundingClientRect().bottom;
  const install = document.querySelector(".top .btn").getBoundingClientRect();
  return {
    act: act ? act.className.replace("act ", "").replace(" on", "") : "",
    viewport: vw + "x" + vh,
    headerInstall: install.width > 0 && install.right <= visualViewport.width + 1,
    glError: document.querySelector(".gl").getContext("webgl2").getError(),
    copyFits: !copy || (copy.top >= head - 1 && copy.bottom <= vh + 1 && copy.left >= 0 && copy.right <= vw + 1),
    figFits: fig.top >= 0 && fig.bottom <= vh && fig.left >= 0 && fig.right <= vw,
    overflowX: document.documentElement.scrollWidth - vw,
    wide: [...document.querySelectorAll("body *")].filter((e) => e.scrollWidth > vw && e.clientWidth > vw).slice(0, 3)
      .concat([...document.querySelectorAll("main *, footer *")].filter((e) => e.getBoundingClientRect().width > visualViewport.width + 1).slice(-2))
      .map((e) => e.tagName.toLowerCase() + "." + e.className).join(" "),
  };
})()`;

(async () => {
  if (process.argv[2] === "--serve") {
    const server = await serve(Number(process.argv[3]) || 4173);
    console.log(`serving site/dist at http://127.0.0.1:${server.address().port}/  (Ctrl+C to stop)`);
    return;
  }
  if (!chrome) {
    throw new Error("Chrome not found. Set CHROME_EXE.");
  }
  fs.mkdirSync(out, { recursive: true });
  const server = await serve();
  const url = `http://127.0.0.1:${server.address().port}/`;
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "vncstudio-site-chrome-"));
  const debugPort = 9300 + Math.floor(Math.random() * 400);
  const browser = spawn(chrome, [
    "--headless=new",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    "--hide-scrollbars",
    "--no-first-run",
    "--enable-unsafe-swiftshader",
    ...(process.env.SITE_CHROME_FLAGS || "").split(" ").filter(Boolean),
    "about:blank",
  ]);
  const cdp = await connect(debugPort);
  const failures = [];
  try {
    const page = (await cdp.targets("page"))[0].targetId;
    const session = await cdp.session(page);
    const run = (expression) => cdp.evaluate(session, undefined, expression);
    await cdp.send("Page.enable", {}, session);
    // A headless page does not have window focus, and focus events need it.
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, session);
    await cdp.send(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source:
          "window.__errors=[];addEventListener('error',e=>__errors.push(String(e.message)));" +
          "addEventListener('unhandledrejection',e=>__errors.push(String(e.reason)));" +
          "for(const k of ['warn','error']){const f=console[k];console[k]=(...a)=>{__errors.push(a.map(String).join(' ').slice(0,300));f.apply(console,a)}}",
      },
      session
    );
    const open = async (size, reduce) => {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: size.width, height: size.height, deviceScaleFactor: size.scale, mobile: !!size.mobile }, session);
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: !!size.mobile }, session);
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" }] }, session);
      await cdp.send("Page.navigate", { url }, session);
      for (let i = 0; i < 100 && !(await run("document.readyState === 'complete'").catch(() => false)); i++) {
        await sleep(100);
      }
    };
    const shot = async (name, params = {}) => {
      const { data } = await cdp.send("Page.captureScreenshot", { format: "png", ...params }, session);
      fs.writeFileSync(path.join(out, name), Buffer.from(data, "base64"));
    };

    for (const size of SIZES.filter((s) => only.test(s.name))) {
      await open(size, false);
      for (let i = 0; i < 80 && !(await run("document.documentElement.classList.contains('gl-ready')")); i++) {
        await sleep(100);
      }
      const mode = await run("document.documentElement.className");
      const transfer = await run("Math.round(performance.getEntriesByType('resource').reduce((n, r) => n + r.encodedBodySize, 0) / 1024)");
      console.log(`${size.name}: html class "${mode}", ${transfer} KB of resources`);
      if (!mode.includes("gl-ready")) {
        failures.push(`${size.name}: the 3D stage did not start`);
      }
      await sleep(1300); // let the opening brighten finish
      for (const p of STOPS) {
        await run(`(() => { const s = document.querySelector(".story"), pin = document.querySelector(".pin");
          scrollTo(0, s.offsetTop + ${p} * (s.offsetHeight - pin.offsetHeight)); })()`);
        await sleep(900);
        const seen = await run(PROBE);
        console.log(`  p=${p}  act=${seen.act || "-"}  copyFits=${seen.copyFits}  figFits=${seen.figFits}  overflowX=${seen.overflowX}  viewport=${seen.viewport}  headerInstall=${seen.headerInstall}`);
        if (!seen.copyFits || !seen.figFits || seen.overflowX > 0 || !seen.headerInstall || seen.glError || seen.viewport !== `${size.width}x${size.height}`) {
          failures.push(`${size.name} at p=${p}: ${JSON.stringify(seen)}`);
        }
        await shot(`${size.name}-p${String(Math.round(p * 100)).padStart(3, "0")}.png`);
      }
      const errors = await run("__errors");
      if (errors.length) {
        failures.push(`${size.name}: script errors ${JSON.stringify(errors)}`);
      }
      if (/390x844|1536x864|1920x1080/.test(size.name)) {
        const gpu = await run(`(() => { const g = document.createElement("canvas").getContext("webgl2");
          const e = g && g.getExtension("WEBGL_debug_renderer_info"); return e ? g.getParameter(e.UNMASKED_RENDERER_WEBGL) : "unknown"; })()`);
        // The display sets the pace (a laptop on battery can tick slower than 60 Hz), so
        // frames are timed at rest before and after, and the scroll is judged against that.
        const atRest = () => run(`new Promise((done) => { const d = []; let last = performance.now();
          requestAnimationFrame(function step(now) { d.push(now - last); last = now;
            if (d.length < 90) { requestAnimationFrame(step); return; }
            d.sort((a, b) => a - b); done(+d[45].toFixed(1)); }); })`);
        const before = await atRest();
        // Scroll the whole story in six seconds and time every frame.
        const perf = await run(`new Promise((done) => {
          const s = document.querySelector(".story"), span = s.offsetHeight - document.querySelector(".pin").offsetHeight;
          const start = performance.now(); let last = start; const d = []; let worstAt = 0, worstGap = 0;
          requestAnimationFrame(function step(now) {
            const k = Math.min((now - start) / 6000, 1);
            if (now - last > worstGap) { worstGap = now - last; worstAt = +k.toFixed(2); }
            d.push(now - last); last = now;
            scrollTo(0, s.offsetTop + k * span);
            if (k < 1) { requestAnimationFrame(step); return; }
            d.sort((a, b) => a - b);
            done({ frames: d.length, median: +d[d.length >> 1].toFixed(1), p95: +d[Math.floor(d.length * 0.95)].toFixed(1), worst: +d[d.length - 1].toFixed(1), worstAt });
          });
        })`);
        const pace = Math.max(before, await atRest());
        await sleep(700); // let the page finish judging its own frame rate
        const stats = await run("window.__stage ? JSON.stringify(window.__stage()) : 'none'");
        console.log(`  scroll frame times (ms): ${JSON.stringify(perf)}  at rest: ${pace}  stage: ${stats}  renderer: ${gpu}`);
        if (perf.median > Math.max(20, pace * 1.2)) {
          failures.push(`${size.name}: scrolling is slower than the display's own pace (median ${perf.median} ms against ${pace} ms at rest)`);
        }
        if (!/"level":0/.test(stats)) {
          failures.push(`${size.name}: the scene dropped quality to keep up (${stats})`);
        }
      }
      if (size.name === "desktop-1536x864") {
        // Keyboard: focusing the hero button while its act is faded out brings the hero back.
        await run(`(() => { const s = document.querySelector(".story"); scrollTo(0, s.offsetTop + 0.45 * (s.offsetHeight - innerHeight)); })()`);
        await sleep(600);
        await run(`document.getElementById("hero-install").focus()`);
        await sleep(900);
        const focus = await run(`({ top: Math.round(document.querySelector(".story").getBoundingClientRect().top),
          shown: +getComputedStyle(document.querySelector(".act-hero .copy")).opacity > 0.9,
          ring: getComputedStyle(document.activeElement).outlineStyle !== "none" || document.activeElement.matches(":focus") })`);
        console.log(`  hero button focus: ${JSON.stringify(focus)}`);
        if (Math.abs(focus.top) > 2 || !focus.shown) {
          failures.push(`${size.name}: focusing the hero button does not bring it into view`);
        }
      }
    }

    // Reduced motion: a plain page, and the 3D code is never requested.
    for (const size of SIZES.filter((s) => /320x568|390x844|1536x864/.test(s.name))) {
      await open(size, true);
      await sleep(1500);
      const mode = await run("document.documentElement.className");
      const stage = await run("performance.getEntriesByType('resource').some((r) => /stage/.test(r.name))");
      const overflowX = await run("Math.max(document.documentElement.scrollWidth, innerWidth) - " + size.width);
      console.log(`${size.name} reduced motion: html class "${mode}", 3D code requested ${stage}, overflowX=${overflowX}`);
      if (mode.includes("is-3d") || stage || overflowX > 0) {
        failures.push(`${size.name}: reduced motion is not a plain page`);
      }
      // Visit the whole page first, so images that load on approach are in the capture.
      await run(`(async () => {
        for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 120)); }
        scrollTo(0, 0);
        await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
        return true; })()`);
      const { cssContentSize } = await cdp.send("Page.getLayoutMetrics", {}, session);
      await shot(`${size.name}-static.png`, {
        captureBeyondViewport: true,
        clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: size.mobile ? 1 : 0.5 },
      });
    }

    // JavaScript off: the page still reads top to bottom and Install still works.
    await cdp.send("Emulation.setScriptExecutionDisabled", { value: true }, session);
    await open(SIZES.find((s) => s.name === "desktop-1536x864"), false);
    await sleep(1000);
    const plain = await run(`({
      mode: document.documentElement.className,
      h1: document.querySelector("h1").getBoundingClientRect().height > 0,
      figures: [...document.querySelectorAll(".fig:not(.fig-hero-still) img")].every((i) => i.getBoundingClientRect().height > 0),
      install: document.querySelector("#install a.btn").href,
      copyHidden: document.getElementById("copy").hidden,
    })`);
    console.log(`JavaScript off: ${JSON.stringify(plain)}`);
    if (plain.mode || !plain.h1 || !plain.figures || !plain.install.includes("marketplace.visualstudio.com") || !plain.copyHidden) {
      failures.push("JavaScript off: the page is not complete");
    }
  } finally {
    cdp.close();
    browser.kill();
    server.close();
    await sleep(500);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  }
  console.log(`screenshots: ${out}`);
  console.log(failures.length ? `FAILED\n${failures.join("\n")}` : "all checks passed");
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
