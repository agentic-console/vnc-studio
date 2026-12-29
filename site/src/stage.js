// The 3D monitor. Built from primitives, so there is no model file to download.
// It renders only when main.js asks, with a camera solved so the screen lands on
// a rectangle measured from the page.
//
// Surfaces are shaded with small painted "matcap" spheres instead of lights and an
// environment map. The camera never turns, which is the case matcaps suit, and it
// keeps start-up to two shader programs, compiled without blocking the page.
import {
  AdditiveBlending,
  CanvasTexture,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshMatcapMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  Shape,
  ShapeGeometry,
  SRGBColorSpace,
  Texture,
  WebGLRenderer,
} from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const SCREEN_W = 1.6;
const SCREEN_H = 1;
const FOV = 24;
const TAN_HALF_FOV = Math.tan((FOV * Math.PI) / 360);
const RAD = Math.PI / 180;

const pause = () => new Promise((resolve) => setTimeout(resolve));

function roundedRect(w, h, r) {
  const x = -w / 2;
  const y = -h / 2;
  const s = new Shape();
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return new ShapeGeometry(s, 8);
}

function painted(width, height, paint) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  paint(c.getContext("2d"), width, height);
  const texture = new CanvasTexture(c);
  texture.colorSpace = SRGBColorSpace;
  return texture;
}

// A matcap is a picture of a lit sphere; each surface takes the colour found where
// its normal points. Bright above, dark below, one soft light from the upper left.
function matcap(top, middle, bottom, light, streak) {
  return painted(128, 128, (ctx, w, h) => {
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0.04, top);
    sky.addColorStop(0.5, middle);
    sky.addColorStop(0.96, bottom);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);
    const glow = ctx.createRadialGradient(0.3 * w, 0.22 * h, 0, 0.3 * w, 0.22 * h, 0.5 * w);
    glow.addColorStop(0, light);
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    // A vertical soft box to the right of centre: it sweeps across the faces as the monitor turns.
    const band = ctx.createLinearGradient(0.54 * w, 0, 0.84 * w, 0);
    band.addColorStop(0, "rgba(0,0,0,0)");
    band.addColorStop(0.5, streak);
    band.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, w, h);
  });
}

export function createStage(canvas, { images, onReady, onLost }) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 60);

  const shell = new MeshMatcapMaterial({ matcap: matcap("#465064", "#1a1f29", "#090c12", "rgba(150,165,200,0.3)", "rgba(150,165,200,0.14)") });
  const glass = new MeshMatcapMaterial({ matcap: matcap("#182031", "#06080d", "#020304", "rgba(90,106,140,0.35)", "rgba(120,140,190,0.16)") });
  const metal = new MeshMatcapMaterial({
    matcap: matcap("#f4f6fa", "#8c95a5", "#2b3240", "rgba(255,255,255,0.6)", "rgba(255,255,255,0.45)"),
    transparent: true,
  });

  // The pivot is the centre of the screen, which sits on the plane z = 0.
  const monitor = new Group();
  scene.add(monitor);
  const add = (geometry, material, x, y, z) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    monitor.add(mesh);
    return mesh;
  };

  add(new RoundedBoxGeometry(1.672, 1.072, 0.06, 4, 0.029), shell, 0, 0, -0.033);
  add(new RoundedBoxGeometry(1.1, 0.6, 0.07, 3, 0.03), shell, 0, 0, -0.085);
  add(roundedRect(1.656, 1.056, 0.03), glass, 0, 0, -0.001);
  add(new RoundedBoxGeometry(0.2, 0.52, 0.04, 3, 0.018), metal, 0, -0.56, -0.09);
  add(new RoundedBoxGeometry(0.72, 0.03, 0.4, 3, 0.014), metal, 0, -0.815, -0.04);

  const shadow = add(
    new PlaneGeometry(1.5, 0.9),
    new MeshBasicMaterial({
      map: painted(128, 128, (ctx, w, h) => {
        const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
        g.addColorStop(0, "rgba(0,0,0,0.55)");
        g.addColorStop(0.55, "rgba(0,0,0,0.18)");
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, w, h);
      }),
      transparent: true,
      depthWrite: false,
    }),
    0, -0.832, -0.04
  );
  shadow.rotation.x = -Math.PI / 2;

  // The desktops arrive as decoded images, so nothing is downloaded here.
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const screens = images.map((image) => {
    const texture = new Texture(image);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = anisotropy;
    texture.needsUpdate = true;
    return texture;
  });

  // Two stacked quads give an exact cross-fade between two desktops.
  const screenGeometry = new PlaneGeometry(SCREEN_W, SCREEN_H);
  const under = add(screenGeometry, new MeshBasicMaterial({ map: screens[0] }), 0, 0, 0.001);
  const over = add(screenGeometry, new MeshBasicMaterial({ map: screens[0], transparent: true, opacity: 0 }), 0, 0, 0.002);

  const glareMap = painted(256, 160, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, h, w, 0);
    g.addColorStop(0.3, "rgba(255,255,255,0)");
    g.addColorStop(0.62, "rgba(255,255,255,0.5)");
    g.addColorStop(0.7, "rgba(255,255,255,0.08)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  });
  const glare = add(
    screenGeometry,
    new MeshBasicMaterial({ map: glareMap, transparent: true, blending: AdditiveBlending, depthWrite: false }),
    0, 0, 0.003
  );

  let width = 0;
  let height = 0;
  let ratio = 0;
  let ready = false;
  let disposed = false;

  // Start-up in small steps, so no single step holds the page for long.
  (async () => {
    await renderer.compileAsync(scene, camera);
    for (const texture of screens) {
      await pause();
      if (disposed) {
        return;
      }
      renderer.initTexture(texture);
    }
    ready = true;
    onReady();
  })().catch(onLost);

  function render(s, layout) {
    const w = Math.round(layout.w);
    const h = Math.round(layout.h);
    const narrow = w < 700;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, narrow ? 1.5 : 2);
    if (w !== width || h !== height || pixelRatio !== ratio) {
      width = w;
      height = h;
      ratio = pixelRatio;
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
    }

    // Where the screen should appear, in page pixels: the monitor slot, moving to
    // the editor tab as the finale docks.
    const a = layout.slot;
    const b = layout.dock;
    const t = s.dock;
    const cx = a.x + a.w / 2 + (b.x + b.w / 2 - a.x - a.w / 2) * t;
    const cy = a.y + a.h / 2 + (b.y + b.h / 2 - a.y - a.h / 2) * t;
    const screenPx = a.h * s.size + (b.h - a.h * s.size) * t;

    // Distance that gives that height, then shift the frame instead of the camera
    // so the monitor is never seen off-axis.
    camera.position.set(0, 0, (SCREEN_H * h) / (2 * TAN_HALF_FOV * screenPx));
    camera.setViewOffset(w, h, w / 2 - cx, h / 2 - cy, w, h);

    monitor.rotation.set(s.pitch * RAD, s.yaw * RAD * (narrow ? 0.6 : 1), 0);
    metal.opacity = s.stand;
    shadow.material.opacity = s.stand;
    under.material.map = screens[s.from];
    over.material.map = screens[s.to];
    over.material.opacity = s.mix;
    over.visible = s.mix > 0.001;
    glare.material.opacity = 0.1 * s.glare;
    glare.visible = s.glare > 0.001;
    glareMap.offset.x = s.yaw / 120;

    if (s.canvas > 0) {
      renderer.render(scene, camera);
    }
  }

  const lost = (e) => {
    e.preventDefault();
    onLost();
  };
  const restored = () => {
    if (ready) {
      onReady();
    }
  };
  canvas.addEventListener("webglcontextlost", lost);
  canvas.addEventListener("webglcontextrestored", restored);

  function dispose() {
    disposed = true;
    canvas.removeEventListener("webglcontextlost", lost);
    canvas.removeEventListener("webglcontextrestored", restored);
    scene.traverse((node) => {
      node.geometry?.dispose();
      node.material?.map?.dispose();
      node.material?.matcap?.dispose();
      node.material?.dispose();
    });
    screens.forEach((texture) => texture.dispose());
    renderer.dispose();
  }

  return { render, dispose };
}
