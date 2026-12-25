// Regenerates media/icon.png (256x256, transparent corners) from media/logo.svg
// with headless Chrome, plus a preview sheet in the temp folder.
// Usage: node scripts/render-brand.js   (set CHROME_EXE if Chrome is elsewhere)
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");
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

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vncstudio-brand-"));

function shoot(url, out, width, height) {
  execFileSync(
    chrome,
    [
      "--headless=new",
      "--disable-gpu",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "--default-background-color=00000000",
      `--user-data-dir=${path.join(tmp, "profile")}`,
      `--window-size=${width},${height}`,
      `--screenshot=${out}`,
      url,
    ],
    { stdio: "ignore" }
  );
}

const logo = fs.readFileSync(path.join(root, "media", "logo.svg"), "utf8");
const glyph = fs.readFileSync(path.join(root, "media", "icon.svg"), "utf8");

const iconPage = path.join(tmp, "icon.html");
fs.writeFileSync(iconPage, `<!DOCTYPE html><html><body style="margin:0">${logo}</body></html>`);
shoot(pathToFileURL(iconPage).href, path.join(root, "media", "icon.png"), 256, 256);

const sized = (svg, px) => svg.replace(/width="\d+" height="\d+"/, `width="${px}" height="${px}"`);
const swatch = (bg, fg) =>
  `<div style="display:flex;gap:24px;align-items:center;padding:24px;background:${bg};color:${fg}">` +
  [16, 24, 48, 128].map((px) => sized(glyph, px)).join("") +
  [32, 64, 128].map((px) => sized(logo, px)).join("") +
  "</div>";
const previewPage = path.join(tmp, "preview.html");
fs.writeFileSync(
  previewPage,
  `<!DOCTYPE html><html><body style="margin:0">${swatch("#181818", "#cccccc")}${swatch("#f3f3f3", "#424242")}</body></html>`
);
const preview = path.join(tmp, "preview.png");
shoot(pathToFileURL(previewPage).href, preview, 760, 360);

console.log(`icon: ${path.join(root, "media", "icon.png")}`);
console.log(`preview: ${preview}`);
