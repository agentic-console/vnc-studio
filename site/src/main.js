import { clamp01, createSample, sample } from "./timeline.js";

const root = document.documentElement;
const story = document.querySelector(".story");
const pin = document.querySelector(".pin");
const canvas = document.querySelector(".gl");
const acts = [...document.querySelectorAll(".act")];
const copies = acts.map((act) => act.querySelector(".copy"));
const mons = [...document.querySelectorAll(".fig-mon")];
const vsc = document.querySelector(".fig-vsc");
const slotImage = mons[0].querySelector("img");
const dockImage = vsc.querySelector("img");
const heroInstall = document.getElementById("hero-install");

const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const capable = root.classList.contains("is-3d");

const state = createSample();
const layout = { w: 1, h: 1, slot: { x: 0, y: 0, w: 1, h: 1 }, dock: { x: 0, y: 0, w: 1, h: 1 } };
let active = false;
let stage = null;
let glReady = false;
let target = 0;
let current = 0;
let snap = true;
let raf = 0;
let lastTime = 0;
let observer = null;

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
  layout.slot = within(slotImage);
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
  for (let i = 0; i < mons.length; i++) {
    setVar(mons[i], "f", glReady ? 0 : state.mon[i]);
  }
  setVar(vsc, "f", state.vsc);
  setVar(canvas, "c", glReady ? state.canvas : 0);
  if (stage && glReady) {
    stage.render(state, layout);
  }
}

function frame(now) {
  raf = 0;
  const dt = Math.min(now - lastTime, 64);
  lastTime = now;
  if (snap) {
    current = target;
    snap = false;
  } else {
    current += (target - current) * (1 - Math.exp(-dt / 90));
    if (Math.abs(target - current) < 0.0004) {
      current = target;
    }
  }
  apply();
  if (current !== target) {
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

async function loadStage() {
  try {
    // The 3D screens show the same files as the posters, so wait for them. Each is
    // handed over as a plain copy, because an <img> with srcset reports a scaled
    // size that WebGL cannot use. The copy comes from memory, not the network.
    const posters = mons.map((fig) => fig.querySelector("img"));
    const images = await Promise.all(
      posters.map(async (poster) => {
        poster.loading = "eager";
        await poster.decode();
        const image = new Image();
        image.src = poster.currentSrc;
        await image.decode();
        return image;
      })
    );
    const { createStage } = await import("./stage.js");
    if (!active) {
      return;
    }
    stage = createStage(canvas, {
      images,
      onReady() {
        glReady = true;
        root.classList.add("gl-ready");
        schedule();
      },
      onLost() {
        glReady = false;
        root.classList.remove("gl-ready");
        schedule();
      },
    });
  } catch {
    // Without WebGL the pinned story keeps its flat monitor drawings.
  }
}

function enable() {
  active = true;
  root.classList.add("is-3d");
  measure();
  readScroll();
  snap = true;
  addEventListener("scroll", onScroll, { passive: true });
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
  observer?.disconnect();
  stage?.dispose();
  stage = null;
  glReady = false;
  root.classList.remove("is-3d", "gl-ready");
  [...copies, ...mons, vsc, canvas].forEach(clearVars);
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
