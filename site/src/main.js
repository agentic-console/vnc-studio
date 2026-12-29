import { clamp01, createSample, hosts, sample } from "./timeline.js";

const root = document.documentElement;
const story = document.querySelector(".story");
const pin = document.querySelector(".pin");
const canvas = document.querySelector(".gl");
const acts = [...document.querySelectorAll(".act")];
const copies = acts.map((act) => act.querySelector(".copy"));
const stills = [...document.querySelectorAll(".fig-still")];
const vsc = document.querySelector(".fig-vsc");
const frameImage = stills[0].querySelector("img");
const dockImage = vsc.querySelector("img");
const heroInstall = document.getElementById("hero-install");

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const capable = root.classList.contains("is-3d");

// Desktops get the full studio; phones and tablets a lighter build of the same set.
const forced = new URLSearchParams(location.search).get("tier");
const tier =
  forced === "cinematic" || forced === "light"
    ? forced
    : matchMedia("(min-width: 56rem) and (pointer: fine)").matches && (navigator.hardwareConcurrency || 4) >= 4
      ? "cinematic"
      : "light";

const INTRO_MS = 1100;
const TILT_YAW = 3;
const TILT_PITCH = 2;

const state = createSample();
const live = { tiltX: 0, tiltY: 0, power: 0 };
const layout = { w: 1, h: 1, frame: { x: 0, y: 0, w: 1, h: 1 }, dock: { x: 0, y: 0, w: 1, h: 1 } };
let active = false;
let stage = null;
let glReady = false;
let target = 0;
let current = 0;
let snap = true;
let raf = 0;
let lastTime = 0;
let observer = null;
let introStart = 0;
let tiltX = 0;
let tiltY = 0;
// Frame pacing while the page is moving, to step quality down on slow graphics.
let streak = [];
let rendered = false;
// A slow run is only blamed on the scene after comparing it with frames at rest:
// some displays (a laptop on battery, a 30 Hz monitor) tick slower than 60 Hz anyway.
let slow = 0;
let rest = null;

function setVar(el, name, value) {
  const text = value.toFixed(3);
  if (el.dataset[name] !== text) {
    el.dataset[name] = text;
    el.style.setProperty(`--${name}`, text);
  }
}

function clearVars(el) {
  for (const name of ["o", "y", "f", "c"]) {
    delete el.dataset[name];
    el.style.removeProperty(`--${name}`);
  }
}

function measure() {
  const base = pin.getBoundingClientRect();
  const within = (el) => {
    const r = el.getBoundingClientRect();
    return { x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height };
  };
  layout.w = base.width;
  layout.h = base.height;
  layout.frame = within(frameImage);
  layout.dock = within(dockImage);
}

function readScroll() {
  const r = story.getBoundingClientRect();
  const span = r.height - pin.offsetHeight;
  target = span > 0 ? clamp01(-r.top / span) : 0;
}

function apply() {
  sample(current, state);
  for (let i = 0; i < acts.length; i++) {
    setVar(copies[i], "o", state.o[i]);
    setVar(copies[i], "y", state.y[i]);
    acts[i].classList.toggle("on", state.o[i] > 0.5);
  }
  for (let i = 0; i < stills.length; i++) {
    setVar(stills[i], "f", glReady ? 0 : state.still[i]);
  }
  setVar(vsc, "f", state.vsc);
  setVar(canvas, "c", glReady ? state.canvas : 0);
  if (stage && glReady) {
    stage.render(state, layout, live);
  }
}

function watch(dt) {
  if (!rendered || tier !== "cinematic") {
    streak = [];
    return;
  }
  streak.push(dt);
  if (streak.length === 45) {
    const median = streak.sort((a, b) => a - b)[22];
    streak = [];
    slow = median > 22 ? median : 0;
  }
}

function frame(now) {
  raf = 0;
  const dt = Math.min(now - lastTime, 64);
  lastTime = now;
  watch(dt);

  let moving = false;
  const jumped = snap;
  if (snap) {
    current = target;
    snap = false;
  } else if (current !== target) {
    current += (target - current) * (1 - Math.exp(-dt / 90));
    if (Math.abs(target - current) < 0.0004) {
      current = target;
    }
    moving = true;
  }
  const ease = 1 - Math.exp(-dt / 160);
  for (const [key, goal] of [["tiltX", tiltX], ["tiltY", tiltY]]) {
    if (live[key] !== goal) {
      live[key] += (goal - live[key]) * ease;
      if (Math.abs(goal - live[key]) < 0.01) {
        live[key] = goal;
      }
      moving = true;
    }
  }
  if (glReady && live.power < 1) {
    const k = clamp01((now - introStart) / INTRO_MS);
    live.power = 1 - (1 - k) ** 3;
    moving = true;
  }

  if (rest && !moving && !jumped) {
    // Frames at rest draw nothing, so their pace is the display's own.
    rest.push(dt);
    if (rest.length < 14) {
      schedule();
      return;
    }
    const pace = rest.slice(3).sort((a, b) => a - b)[5];
    const tooSlow = slow > pace * 1.4;
    rest = null;
    slow = 0;
    if (!tooSlow || !stage?.degrade()) {
      return;
    }
  }
  rest = null;

  apply();
  rendered = moving && glReady;
  if (moving) {
    schedule();
  } else if (slow && glReady) {
    rest = [];
    schedule();
  }
}

function schedule() {
  if (!raf && active) {
    if (!lastTime) {
      lastTime = performance.now();
    }
    raf = requestAnimationFrame(frame);
  }
}

function onScroll() {
  readScroll();
  schedule();
}

function onResize() {
  measure();
  readScroll();
  snap = true;
  schedule();
}

// The set leans a few degrees towards the pointer. Scroll still drives the story.
function onPointer(e) {
  if (e.pointerType === "mouse") {
    tiltX = (e.clientX / innerWidth - 0.5) * 2 * TILT_YAW;
    tiltY = (0.5 - e.clientY / innerHeight) * 2 * TILT_PITCH;
    schedule();
  }
}

// Pick the desktop images by the pixels they will cover, at rest and when docked.
function screenVariant() {
  const ratio = Math.min(devicePixelRatio || 1, 2);
  const widest = Math.max((layout.frame.h / 1.9) * 1.6, layout.dock.w) * ratio;
  return widest > 1750 ? 2560 : widest > 1050 ? 1600 : 960;
}

async function loadStage() {
  try {
    const size = screenVariant();
    const images = await Promise.all(
      ["linux", "windows", "macos"].map(async (name) => {
        const image = new Image();
        image.src = new URL(`screens/${name}-${size}.webp`, document.baseURI).href;
        await image.decode();
        return image;
      })
    );
    const { createStage } = await import("./stage.js");
    if (!active) {
      return;
    }
    stage = createStage(canvas, {
      tier,
      images,
      hosts,
      background: getComputedStyle(document.body).backgroundColor,
      onReady() {
        glReady = true;
        introStart = performance.now();
        root.classList.add("gl-ready");
        schedule();
      },
      onLost() {
        glReady = false;
        root.classList.remove("gl-ready");
        schedule();
      },
    });
    // For the automated checks (scripts/site-check.js).
    window.__stage = () => stage?.stats();
  } catch {
    // Without WebGL the pinned story keeps its still images.
  }
}

function enable() {
  active = true;
  root.classList.add("is-3d");
  measure();
  readScroll();
  snap = true;
  addEventListener("scroll", onScroll, { passive: true });
  if (tier === "cinematic") {
    addEventListener("pointermove", onPointer, { passive: true });
  }
  observer = new ResizeObserver(onResize);
  observer.observe(pin);
  schedule();
  (window.requestIdleCallback || ((run) => setTimeout(run, 200)))(loadStage);
}

function disable() {
  active = false;
  cancelAnimationFrame(raf);
  raf = 0;
  removeEventListener("scroll", onScroll);
  removeEventListener("pointermove", onPointer);
  observer?.disconnect();
  stage?.dispose();
  stage = null;
  glReady = false;
  live.power = 0;
  slow = 0;
  rest = null;
  root.classList.remove("is-3d", "gl-ready");
  [...copies, ...stills, vsc, canvas].forEach(clearVars);
  acts.forEach((act, i) => act.classList.toggle("on", i === 0));
}

if (capable) {
  enable();
  reducedMotion.addEventListener("change", (e) => (e.matches ? disable() : enable()));
  // The hero button stays in the tab order while its act is faded out.
  heroInstall.addEventListener("focus", () => {
    if (active && current > 0.1) {
      story.scrollIntoView();
    }
  });
}

const copyButton = document.getElementById("copy");
const copyStatus = document.getElementById("copy-status");
if (navigator.clipboard) {
  copyButton.hidden = false;
  copyButton.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(document.getElementById("cli").textContent);
      copyButton.textContent = "Copied";
      copyStatus.textContent = "Command copied.";
    } catch {
      copyStatus.textContent = "Could not copy. Select the command and copy it by hand.";
    }
    setTimeout(() => {
      copyButton.textContent = "Copy";
    }, 2000);
  });
}
