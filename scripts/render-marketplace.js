// Renders the Marketplace visuals from assets/marketplace/src/scene.html with
// headless Chrome, then assembles the animated GIF with Python + Pillow.
// Usage: node scripts/render-marketplace.js   (set CHROME_EXE if Chrome is elsewhere)
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");
const outDir = path.join(root, "assets", "marketplace");
const scene = pathToFileURL(path.join(outDir, "src", "scene.html")).href;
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vncstudio-shots-"));

function shoot(query, out, width, height) {
  execFileSync(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--allow-file-access-from-files",
      `--user-data-dir=${path.join(tmp, "profile")}`,
      `--window-size=${width},${height}`,
      "--virtual-time-budget=2000",
      `--screenshot=${out}`,
      `${scene}?${query}`,
    ],
    { stdio: "ignore" }
  );
  console.log(`${path.relative(root, out)}  ${fs.statSync(out).size} bytes`);
}

shoot("scene=hero", path.join(outDir, "hero.png"), 1280, 760);
shoot("scene=fullscreen", path.join(outDir, "full-screen.png"), 1280, 720);
const frames = [0, 1, 2].map((n) => {
  const file = path.join(outDir, "src", `displays-${n}.png`);
  shoot(`scene=displays&frame=${n}`, file, 1280, 620);
  return file;
});

const gif = path.join(outDir, "displays.gif");
const py = [
  "import sys",
  "from PIL import Image",
  "frames = [Image.open(p).convert('RGB').resize((960, 465), Image.LANCZOS) for p in sys.argv[2:]]",
  "frames = [f.quantize(colors=128, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE) for f in frames]",
  "frames[0].save(sys.argv[1], save_all=True, append_images=frames[1:], duration=[1500, 1700, 2200], loop=0, optimize=True)",
].join("\n");
execFileSync(process.env.PYTHON_EXE || "python", ["-c", py, gif, ...frames], { stdio: "inherit" });
console.log(`${path.relative(root, gif)}  ${fs.statSync(gif).size} bytes`);
