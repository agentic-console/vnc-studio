// Renders the three desktops shown on the landing page monitor from
// site/screens/src/screen.html into WebP files in site/public/screens.
// Usage: node scripts/render-site-screens.js   (set CHROME_EXE / PYTHON_EXE if needed)
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");
const source = pathToFileURL(path.join(root, "site", "screens", "src", "screen.html")).href;
const outDir = path.join(root, "site", "public", "screens");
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

fs.mkdirSync(outDir, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vncstudio-screens-"));
const names = ["linux", "windows", "macos"];

for (const name of names) {
  execFileSync(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1.6",
      `--user-data-dir=${path.join(tmp, "profile")}`,
      "--window-size=1600,1000",
      "--virtual-time-budget=1500",
      `--screenshot=${path.join(tmp, `${name}.png`)}`,
      `${source}?os=${name}`,
    ],
    { stdio: "ignore" }
  );
}

const py = [
  "import sys",
  "from PIL import Image",
  "tmp, out = sys.argv[1], sys.argv[2]",
  "for name in sys.argv[3:]:",
  "    im = Image.open(f'{tmp}/{name}.png').convert('RGB')",
  "    assert im.size == (2560, 1600), im.size",
  "    im.save(f'{out}/{name}-2560.webp', 'WEBP', quality=80, method=6)",
  "    im.resize((1600, 1000), Image.LANCZOS).save(f'{out}/{name}-1600.webp', 'WEBP', quality=82, method=6)",
  "    im.resize((960, 600), Image.LANCZOS).save(f'{out}/{name}-960.webp', 'WEBP', quality=80, method=6)",
].join("\n");
execFileSync(process.env.PYTHON_EXE || "python", ["-c", py, tmp, outDir, ...names], { stdio: "inherit" });
fs.rmSync(tmp, { recursive: true, force: true });

for (const file of fs.readdirSync(outDir).sort()) {
  console.log(`${file}  ${fs.statSync(path.join(outDir, file)).size} bytes`);
}
