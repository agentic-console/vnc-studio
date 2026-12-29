// The 3D set: an unbranded monitor, keyboard and mouse on a dark studio desk.
// Everything is built from primitives and painted textures, so nothing is
// downloaded besides the three desktop images. It renders only when main.js asks.
//
// Two tiers share one scene. "cinematic" (desktops) uses physically based
// materials lit by a studio built in code, a real shadow, and a blurred planar
// reflection in the desk. "light" (phones, tablets) paints its lighting into small
// sphere maps and mirrors the geometry instead of rendering a reflection.
import {
  ACESFilmicToneMapping,
  AdditiveBlending,
  BackSide,
  BoxGeometry,
  CanvasTexture,
  CircleGeometry,
  Color,
  CylinderGeometry,
  DirectionalLight,
  DoubleSide,
  Group,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshMatcapMaterial,
  MeshStandardMaterial,
  MirroredRepeatWrapping,
  Object3D,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  ShadowMaterial,
  Shape,
  ShapeGeometry,
  SphereGeometry,
  SpotLight,
  SRGBColorSpace,
  Texture,
  Vector2,
  WebGLRenderer,
} from "three";
import { Reflector } from "three/addons/objects/Reflector.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

const SCREEN_W = 1.6;
const SCREEN_H = 1;
const DESK_Y = -0.83;
const FOV = 24;
const TAN_HALF_FOV = Math.tan((FOV * Math.PI) / 360);
const RAD = Math.PI / 180;
// The set fits a square 1.9 screen-heights tall, with the screen centre 0.62 from its top.
const FRAME_UNITS = 1.9;
const FRAME_ABOVE = 0.62;
const DECALS = 1; // layer for flat desk overlays, which must not appear in the reflection

const pause = () => new Promise((resolve) => setTimeout(resolve));

function painted(width, height, paint, colour = true) {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  paint(c.getContext("2d"), width, height);
  const texture = new CanvasTexture(c);
  if (colour) {
    texture.colorSpace = SRGBColorSpace;
  }
  return texture;
}

function radial(ctx, w, h, stops) {
  const g = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
  stops.forEach(([at, colour]) => g.addColorStop(at, colour));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
}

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
    const band = ctx.createLinearGradient(0.54 * w, 0, 0.84 * w, 0);
    band.addColorStop(0, "rgba(0,0,0,0)");
    band.addColorStop(0.5, streak);
    band.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, w, h);
  });
}

// Fine horizontal streaks: brushed metal is a little rougher along some lines.
function brushed() {
  const texture = painted(256, 256, (ctx, w, h) => {
    ctx.fillStyle = "rgb(214,214,214)";
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 520; i++) {
      const v = 150 + Math.floor(Math.random() * 105);
      ctx.fillStyle = `rgba(${v},${v},${v},0.35)`;
      ctx.fillRect(0, Math.random() * h, w, 0.6 + Math.random() * 1.2);
    }
  }, false);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  return texture;
}

// Soft blotches, used as the smudges that break up the desk's reflection.
function blotches() {
  const texture = painted(256, 256, (ctx, w, h) => {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);
    for (const [cells, alpha] of [[5, 1], [11, 0.5], [24, 0.3]]) {
      const small = document.createElement("canvas");
      small.width = small.height = cells;
      const sctx = small.getContext("2d");
      for (let i = 0; i < cells * cells; i++) {
        const v = Math.floor(Math.random() * 255);
        sctx.fillStyle = `rgb(${v},${v},${v})`;
        sctx.fillRect(i % cells, Math.floor(i / cells), 1, 1);
      }
      ctx.globalAlpha = alpha;
      ctx.drawImage(small, 0, 0, w, h);
    }
  }, false);
  texture.wrapS = texture.wrapT = MirroredRepeatWrapping;
  return texture;
}

function averageColour(image) {
  const c = document.createElement("canvas");
  c.width = c.height = 4;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(image, 0, 0, 4, 4);
  const d = ctx.getImageData(0, 0, 4, 4).data;
  let r = 0;
  let g = 0;
  let b = 0;
  for (let i = 0; i < d.length; i += 4) {
    r += d[i];
    g += d[i + 1];
    b += d[i + 2];
  }
  // Keep the hue, lift it towards a light: full brightness, a quarter white.
  const peak = Math.max(r, g, b, 1);
  return new Color().setRGB(0.25 + (0.75 * r) / peak, 0.25 + (0.75 * g) / peak, 0.25 + (0.75 * b) / peak, SRGBColorSpace);
}

function cssColour(css) {
  const c = document.createElement("canvas");
  c.width = c.height = 1;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = css;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  return new Color().setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
}

// The studio the cinematic tier is lit by: soft panels in a dark room, baked once
// into an environment map. No image file is involved.
function studioEnvironment(renderer) {
  const studio = new Scene();
  const parts = [];
  const add = (geometry, level, x, y, z, side = DoubleSide) => {
    const mesh = new Mesh(geometry, new MeshBasicMaterial({ color: new Color(level, level, level * 1.04), side }));
    mesh.position.set(x, y, z);
    mesh.lookAt(0, 0, 0);
    studio.add(mesh);
    parts.push(mesh);
  };
  add(new BoxGeometry(40, 40, 40), 0.012, 0, 0, 0, BackSide);
  add(new PlaneGeometry(9, 7), 10, -8, 9, 7); // key softbox, upper left front
  add(new PlaneGeometry(7, 7), 1.4, 10, 3, 6); // fill
  add(new PlaneGeometry(2.2, 10), 7, 8, 5, -8); // rim strip, behind right
  add(new PlaneGeometry(12, 4), 2.4, 0, 12, -3); // overhead
  const pmrem = new PMREMGenerator(renderer);
  const texture = pmrem.fromScene(studio, 0.03).texture;
  pmrem.dispose();
  parts.forEach((mesh) => {
    mesh.geometry.dispose();
    mesh.material.dispose();
  });
  return texture;
}

const SCREEN_SHADER = {
  uniforms: { tA: { value: null }, tB: { value: null }, reveal: { value: 0 }, dim: { value: 1 }, power: { value: 1 } },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }`,
  // tA is the desktop on screen; tB paints in over it from the top as reveal goes 0 to 1.
  fragmentShader: /* glsl */ `
    uniform sampler2D tA;
    uniform sampler2D tB;
    uniform float reveal;
    uniform float dim;
    uniform float power;
    varying vec2 vUv;
    void main() {
      float edge = 1.0 - reveal * 1.01;
      float started = step( 0.0005, reveal );
      float shown = smoothstep( edge - 0.003, edge + 0.003, vUv.y ) * started;
      vec3 c = mix( texture2D( tA, vUv ).rgb * dim, texture2D( tB, vUv ).rgb, shown );
      float line = ( 1.0 - smoothstep( 0.0, 0.018, abs( vUv.y - edge ) ) ) * started * step( reveal, 0.9995 );
      gl_FragColor = vec4( ( c + line * 0.1 ) * power, 1.0 );
      #include <colorspace_fragment>
    }`,
};

const DESK_SHADER = {
  name: "DeskShader",
  uniforms: {
    color: { value: null },
    tDiffuse: { value: null },
    textureMatrix: { value: null },
    tNoise: { value: null },
    backdrop: { value: null },
    texel: { value: new Vector2(1 / 512, 1 / 512) },
    strength: { value: 0.36 },
  },
  vertexShader: /* glsl */ `
    uniform mat4 textureMatrix;
    varying vec4 vUv;
    varying vec2 vPos;
    void main() {
      vUv = textureMatrix * vec4( position, 1.0 );
      vPos = position.xy;
      gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
    }`,
  // A polished desk: the mirrored scene, blurred mostly along the view direction
  // and broken up by smudges, over a dark base that fades out towards the edges.
  fragmentShader: /* glsl */ `
    uniform vec3 color;
    uniform vec3 backdrop;
    uniform sampler2D tDiffuse;
    uniform sampler2D tNoise;
    uniform vec2 texel;
    uniform float strength;
    varying vec4 vUv;
    varying vec2 vPos;
    void main() {
      vec2 uv = vUv.xy / vUv.w;
      float smudge = texture2D( tNoise, vPos * 0.4 ).r;
      float grain = texture2D( tNoise, vPos * 2.7 + 0.37 ).r;
      // Things further from the desk surface mirror less sharply.
      float spread = ( 0.45 + 1.1 * smudge ) * ( 1.0 + 1.2 * smoothstep( 0.5, 2.6, 0.3 - vPos.y ) );
      // A different sample offset for every pixel turns the steps of the blur into fine grain.
      float jitter = fract( sin( dot( gl_FragCoord.xy, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) - 0.5;
      vec3 sum = vec3( 0.0 );
      float total = 0.0;
      for ( int i = -6; i <= 6; i ++ ) {
        float f = float( i ) + jitter;
        float weight = 1.0 - abs( f ) / 7.0;
        sum += texture2D( tDiffuse, uv + vec2( f * 0.9 * texel.x, f * 2.4 * texel.y ) * spread ).rgb * weight;
        total += weight;
      }
      // The mirror image weakens with distance in front of the monitor.
      float near = 1.0 - smoothstep( 0.1, 2.0, 0.3 - vPos.y );
      vec3 mirrored = max( sum / total - backdrop, 0.0 ) * strength * near * ( 0.7 + 0.3 * grain );
      float reach = length( ( vPos - vec2( 0.0, -0.3 ) ) / vec2( 6.5, 5.0 ) );
      float fade = 1.0 - smoothstep( 0.4, 1.0, reach );
      // Only the reflection is compressed; the base must match the room exactly.
      gl_FragColor = vec4( color + mirrored / ( 1.0 + mirrored ), fade );
      #include <colorspace_fragment>
    }`,
};

export function createStage(canvas, { tier, images, background, hosts, onReady, onLost }) {
  const cinematic = tier === "cinematic";
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  const backdrop = cssColour(background);
  renderer.setClearColor(backdrop);
  if (cinematic) {
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.autoUpdate = false;
  }

  const scene = new Scene();
  const camera = new PerspectiveCamera(FOV, 1, 0.1, 60);
  camera.layers.enable(DECALS);
  const disposables = [];
  const keep = (thing) => {
    disposables.push(thing);
    return thing;
  };

  // --- Materials ---------------------------------------------------------
  let mats;
  if (cinematic) {
    const streaks = keep(brushed());
    const metalMap = (repeatX, repeatY) => {
      const map = keep(streaks.clone());
      map.repeat.set(repeatX, repeatY);
      map.needsUpdate = true;
      return map;
    };
    mats = {
      shell: new MeshStandardMaterial({ color: 0x17191e, metalness: 0.85, roughness: 0.44, roughnessMap: metalMap(1, 3) }),
      glass: new MeshStandardMaterial({ color: 0x020203, metalness: 0, roughness: 0.07 }),
      metal: new MeshStandardMaterial({ color: 0xc6cbd4, metalness: 1, roughness: 0.3, roughnessMap: metalMap(1, 4) }),
      pole: new MeshStandardMaterial({ color: 0xc6cbd4, metalness: 1, roughness: 0.34 }),
      slab: new MeshStandardMaterial({ color: 0x9299a5, metalness: 1, roughness: 0.36, roughnessMap: metalMap(1, 2) }),
      keys: new MeshStandardMaterial({ color: 0x101216, metalness: 0, roughness: 0.56 }),
      plastic: new MeshStandardMaterial({ color: 0x121419, metalness: 0, roughness: 0.34 }),
    };
  } else {
    const dark = keep(matcap("#465064", "#1a1f29", "#090c12", "rgba(150,165,200,0.3)", "rgba(150,165,200,0.14)"));
    const steel = keep(matcap("#f4f6fa", "#8c95a5", "#2b3240", "rgba(255,255,255,0.6)", "rgba(255,255,255,0.45)"));
    mats = {
      shell: new MeshMatcapMaterial({ matcap: dark }),
      glass: new MeshMatcapMaterial({ matcap: keep(matcap("#182031", "#06080d", "#020304", "rgba(90,106,140,0.35)", "rgba(120,140,190,0.16)")) }),
      metal: new MeshMatcapMaterial({ matcap: steel }),
      pole: new MeshMatcapMaterial({ matcap: steel }),
      slab: new MeshMatcapMaterial({ matcap: steel, color: 0xb9bec8 }),
      keys: new MeshMatcapMaterial({ matcap: dark, color: 0x9aa0ac }),
      plastic: new MeshMatcapMaterial({ matcap: dark }),
    };
  }

  const tints = images.map(averageColour);
  const tint = new Color();
  const screens = images.map((image) => {
    const texture = new Texture(image);
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    texture.needsUpdate = true;
    return keep(texture);
  });
  const screenMaterial = new ShaderMaterial({
    uniforms: { ...SCREEN_SHADER.uniforms, tA: { value: screens[0] }, tB: { value: screens[0] }, reveal: { value: 0 }, dim: { value: 1 }, power: { value: 1 } },
    vertexShader: SCREEN_SHADER.vertexShader,
    fragmentShader: SCREEN_SHADER.fragmentShader,
    toneMapped: false,
  });
  const flat = (options) => new MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, ...options });

  // --- The computer --------------------------------------------------------
  // The origin is the centre of the screen, which sits on the plane z = 0.
  const solid = new Group();
  const effects = new Group();
  scene.add(solid, effects);
  const put = (parent, geometry, material, x, y, z, shadow = false) => {
    const mesh = new Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = shadow && cinematic;
    parent.add(mesh);
    return mesh;
  };

  put(solid, new RoundedBoxGeometry(1.672, 1.072, 0.05, 4, 0.024), mats.shell, 0, 0, -0.028, true);
  put(solid, new RoundedBoxGeometry(1.02, 0.58, 0.07, 3, 0.03), mats.shell, 0, 0.02, -0.075);
  put(solid, roundedRect(1.66, 1.06, 0.026), mats.glass, 0, 0, -0.0015);
  put(solid, new PlaneGeometry(SCREEN_W, SCREEN_H), screenMaterial, 0, 0, 0);
  put(solid, new RoundedBoxGeometry(0.2, 0.22, 0.07, 2, 0.02), mats.shell, 0, -0.27, -0.125);
  put(solid, new CylinderGeometry(0.04, 0.05, 0.58, 40), mats.pole, 0, DESK_Y + 0.29, -0.16, true);
  put(solid, new CylinderGeometry(0.29, 0.3, 0.024, 72), mats.metal, 0, DESK_Y + 0.012, -0.12, true);

  const board = new Group();
  board.position.set(-0.06, DESK_Y, 0.62);
  solid.add(board);
  put(board, new RoundedBoxGeometry(1.0, 0.022, 0.36, 2, 0.01), mats.slab, 0, 0.011, 0, true);
  const cells = [];
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 15; col++) {
      if (row === 4 && col >= 3 && col <= 8) {
        if (col === 3) {
          cells.push([5.5, row, 6]); // space bar
        }
      } else {
        cells.push([col, row, 1]);
      }
    }
  }
  const keys = new InstancedMesh(new RoundedBoxGeometry(0.054, 0.014, 0.054, 1, 0.005), mats.keys, cells.length);
  const cell = new Object3D();
  cells.forEach(([col, row, span], i) => {
    cell.position.set((col - 7) * 0.064, 0.029, (row - 2) * 0.064);
    cell.scale.set((span * 0.064 - 0.01) / 0.054, 1, 1);
    cell.updateMatrix();
    keys.setMatrixAt(i, cell.matrix);
  });
  board.add(keys);

  const mouse = put(solid, new SphereGeometry(1, 32, 12, 0, Math.PI * 2, 0, Math.PI / 2), mats.plastic, 0.6, DESK_Y, 0.62, true);
  mouse.scale.set(0.07, 0.042, 0.115);

  // --- Light that the screen gives off ------------------------------------
  put(effects, new CircleGeometry(0.0045, 16), new MeshBasicMaterial({ color: 0x89d185, toneMapped: false }), 0.74, -0.5155, 0.0004);
  const halo = put(
    effects,
    new PlaneGeometry(SCREEN_W * 1.5, SCREEN_H * 1.6),
    flat({
      blending: AdditiveBlending,
      map: keep(painted(240, 160, (ctx, w, h) => {
        // A glow that spills past the screen edge. The screen's own area is cut out
        // exactly, so the glow never washes over the desktop.
        const x = w * (1 - 1 / 1.5) * 0.5;
        const y = h * (1 - 1 / 1.6) * 0.5;
        ctx.shadowColor = "#fff";
        ctx.shadowBlur = 22;
        ctx.fillStyle = "#fff";
        ctx.fillRect(x, y, w - 2 * x, h - 2 * y);
        ctx.shadowColor = "transparent";
        ctx.globalCompositeOperation = "destination-out";
        ctx.fillRect(x, y, w - 2 * x, h - 2 * y);
      })),
    }),
    0, 0, 0.004
  );
  halo.renderOrder = 1;
  const glareMap = keep(painted(256, 160, (ctx, w, h) => {
    const g = ctx.createLinearGradient(0, h, w, 0);
    g.addColorStop(0.3, "rgba(255,255,255,0)");
    g.addColorStop(0.62, "rgba(255,255,255,0.5)");
    g.addColorStop(0.7, "rgba(255,255,255,0.08)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }));
  const glare = put(effects, new PlaneGeometry(SCREEN_W, SCREEN_H), flat({ map: glareMap, blending: AdditiveBlending }), 0, 0, 0.003);
  glare.renderOrder = 2;

  // The "Connecting to ..." note, redrawn only when the host changes.
  const pillCanvas = document.createElement("canvas");
  pillCanvas.width = 640;
  pillCanvas.height = 112;
  const pillMap = keep(new CanvasTexture(pillCanvas));
  pillMap.colorSpace = SRGBColorSpace;
  let pillHost = -1;
  const drawPill = (host) => {
    const ctx = pillCanvas.getContext("2d");
    ctx.clearRect(0, 0, 640, 112);
    ctx.fillStyle = "rgba(10,14,22,0.9)";
    ctx.strokeStyle = "rgba(255,255,255,0.16)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(4, 4, 632, 104, 52);
    } else {
      ctx.rect(4, 4, 632, 104);
    }
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = "#e3b45c";
    ctx.beginPath();
    ctx.arc(58, 56, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#eef1f7";
    ctx.font = '600 38px system-ui, "Segoe UI", sans-serif';
    ctx.textBaseline = "middle";
    ctx.fillText(`Connecting to ${hosts[host]}`, 88, 58, 520);
    pillMap.needsUpdate = true;
    pillHost = host;
  };
  drawPill(0);
  const pill = put(effects, new PlaneGeometry(0.72, 0.126), flat({ map: pillMap }), 0, 0, 0.005);
  pill.renderOrder = 3;

  // --- The desk ------------------------------------------------------------
  const decal = (geometry, material, x, z, lift, order) => {
    const mesh = put(scene, geometry, material, x, DESK_Y + lift, z);
    mesh.rotation.x = -Math.PI / 2;
    mesh.layers.set(DECALS);
    mesh.renderOrder = order;
    return mesh;
  };
  const contact = keep(painted(64, 64, (ctx, w, h) => radial(ctx, w, h, [[0, "rgba(0,0,0,0.7)"], [0.5, "rgba(0,0,0,0.34)"], [1, "rgba(0,0,0,0)"]])));
  const contactMaterial = flat({ map: contact });
  decal(new PlaneGeometry(1.0, 0.95), contactMaterial, 0, -0.12, 0.002, -3);
  decal(new PlaneGeometry(1.36, 0.62), contactMaterial, -0.06, 0.62, 0.002, -3);
  decal(new PlaneGeometry(0.3, 0.4), contactMaterial, 0.6, 0.62, 0.002, -3);
  const spill = decal(
    new PlaneGeometry(2.7, 2.1),
    flat({ blending: AdditiveBlending, map: keep(painted(64, 64, (ctx, w, h) => radial(ctx, w, h, [[0, "rgba(255,255,255,0.55)"], [0.45, "rgba(255,255,255,0.16)"], [1, "rgba(255,255,255,0)"]]))) }),
    0, 0.5, 0.003, -2
  );

  // Simple desk: a dark sheet over a mirrored copy of the set. The light tier
  // always uses it; the cinematic tier falls back to it if frames run slow.
  const sheet = decal(
    new PlaneGeometry(16, 12),
    flat({
      map: keep(painted(128, 128, (ctx, w, h) => {
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, w, h);
        ctx.globalCompositeOperation = "destination-in";
        radial(ctx, w, h, [[0, "rgba(0,0,0,0.955)"], [0.4, "rgba(0,0,0,0.955)"], [1, "rgba(0,0,0,0)"]]);
      })),
      color: backdrop,
    }),
    0, 0.3, 0, -5
  );
  let mirror = null;
  const useSimpleDesk = (on) => {
    if (on && !mirror) {
      mirror = solid.clone();
      mirror.scale.y = -1;
      mirror.position.y = 2 * DESK_Y;
      scene.add(mirror);
    }
    if (mirror) {
      mirror.visible = on;
    }
    sheet.visible = on;
  };

  let reflector = null;
  if (cinematic) {
    const key = new DirectionalLight(0xffffff, 1.5);
    key.position.set(-3.2, 5, 3.6);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.radius = 5;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.02;
    Object.assign(key.shadow.camera, { left: -2.2, right: 2.2, top: 2.2, bottom: -2.2, near: 1, far: 14 });
    scene.add(key);

    const shadow = decal(new PlaneGeometry(9, 7), new ShadowMaterial({ opacity: 0.42, depthWrite: false }), 0, 0, 0.0015, -4);
    shadow.receiveShadow = true;

    reflector = new Reflector(new PlaneGeometry(16, 12), { clipBias: 0.002, shader: DESK_SHADER, multisample: 0, textureWidth: 512, textureHeight: 512 });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.set(0, DESK_Y, 0.3);
    reflector.renderOrder = -5;
    reflector.material.transparent = true;
    reflector.material.depthWrite = false;
    reflector.material.toneMapped = false;
    reflector.material.uniforms.color.value = backdrop;
    reflector.material.uniforms.backdrop.value = backdrop;
    reflector.material.uniforms.tNoise.value = keep(blotches());
    reflector.getReflectionCamera(camera).layers.set(0);
    scene.add(reflector);
    useSimpleDesk(false);
  } else {
    useSimpleDesk(true);
  }

  // The screen as a lamp: it lights the keys, the mouse and the stand.
  let lamp = null;
  if (cinematic) {
    lamp = new SpotLight(0xffffff, 7, 4, 1.15, 1, 1.6);
    lamp.position.set(0, 0.05, 0.3);
    lamp.target.position.set(0, -1.1, 1.3);
    scene.add(lamp, lamp.target);
  }

  // --- Rendering -----------------------------------------------------------
  let width = 0;
  let height = 0;
  let ratio = 0;
  let level = 0; // 0 full quality, 1 lower resolution, 2 no rendered reflection
  let ready = false;
  let disposed = false;

  // Start-up runs in short steps, with shaders compiled in the background, so the
  // page is never frozen for long while the scene gets ready.
  (async () => {
    if (cinematic) {
      await pause();
      if (disposed) {
        return;
      }
      scene.environment = keep(studioEnvironment(renderer));
      await pause();
    }
    await renderer.compileAsync(scene, camera);
    if (reflector && !disposed) {
      // The mirror pass draws into a texture, which needs its own shader variants.
      renderer.setRenderTarget(reflector.getRenderTarget());
      await renderer.compileAsync(scene, reflector.getReflectionCamera(camera));
      renderer.setRenderTarget(null);
    }
    for (const texture of screens) {
      await pause();
      if (disposed) {
        return;
      }
      renderer.initTexture(texture);
    }
    renderer.shadowMap.needsUpdate = true;
    ready = true;
    onReady();
  })().catch(onLost);

  function render(s, layout, live) {
    const w = Math.round(layout.w);
    const h = Math.round(layout.h);
    const narrow = w < 700;
    const cap = cinematic ? (level ? 1 : 1.5) : narrow ? 1.5 : 2;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, cap);
    if (w !== width || h !== height || pixelRatio !== ratio) {
      width = w;
      height = h;
      ratio = pixelRatio;
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      if (reflector) {
        const rw = Math.max(64, Math.round((w * pixelRatio) / 2));
        const rh = Math.max(64, Math.round((h * pixelRatio) / 2));
        reflector.getRenderTarget().setSize(rw, rh);
        reflector.material.uniforms.texel.value.set(1 / rw, 1 / rh);
      }
    }

    // Where the screen should appear, in page pixels: its resting place in the
    // figure's square, moving to the editor tab as the finale docks.
    const f = layout.frame;
    const d = layout.dock;
    const t = s.dock;
    const restPx = (f.h / FRAME_UNITS) * s.size;
    const restX = f.x + f.w / 2;
    const restY = f.y + (f.h * FRAME_ABOVE) / FRAME_UNITS;
    const cx = restX + (d.x + d.w / 2 - restX) * t;
    const cy = restY + (d.y + d.h / 2 - restY) * t;
    const screenPx = restPx + (d.h - restPx) * t;

    // Orbit the camera to the pose, at the distance that gives that height, then
    // shift the frame rather than the camera so the set is never seen off-axis.
    // The pose keys describe which way the monitor faces, so the camera goes the other way.
    const yaw = -(s.yaw * (narrow ? 0.6 : 1) + live.tiltX * (1 - t)) * RAD;
    const pitch = Math.max(s.pitch + live.tiltY * (1 - t), -4) * RAD;
    const distance = (SCREEN_H * h) / (2 * TAN_HALF_FOV * screenPx);
    camera.position.set(distance * Math.sin(yaw) * Math.cos(pitch), distance * Math.sin(pitch), distance * Math.cos(yaw) * Math.cos(pitch));
    camera.lookAt(0, 0, 0);
    camera.setViewOffset(w, h, w / 2 - cx, h / 2 - cy, w, h);

    const u = screenMaterial.uniforms;
    u.tA.value = screens[s.from];
    u.tB.value = screens[s.to];
    u.reveal.value = s.reveal;
    u.dim.value = s.dim;
    u.power.value = 0.4 + 0.6 * live.power;

    // The light the screen throws follows what is on it.
    const lit = live.power * (s.reveal > 0 ? s.dim + (1 - s.dim) * s.reveal : 1);
    tint.copy(tints[s.from]).lerp(tints[s.to], s.reveal);
    halo.material.color.copy(tint);
    halo.material.opacity = 0.34 * lit * s.fx;
    halo.visible = halo.material.opacity > 0.002;
    spill.material.color.copy(tint);
    spill.material.opacity = 0.42 * lit * s.fx;
    glare.material.opacity = 0.09 * s.fx;
    glare.visible = s.fx > 0.002;
    glareMap.offset.x = s.yaw / 120;
    if (lamp) {
      lamp.color.copy(tint);
      lamp.intensity = 7 * lit;
    }
    if (s.pill > 0.002 && pillHost !== s.to) {
      drawPill(s.to);
    }
    pill.material.opacity = s.pill;
    pill.visible = s.pill > 0.002;

    if (s.canvas > 0) {
      renderer.render(scene, camera);
    }
  }

  // Called when frames run slow. Returns false once there is nothing left to drop.
  function degrade() {
    if (!cinematic || level >= 2) {
      return false;
    }
    level++;
    if (level === 2) {
      reflector.visible = false;
      useSimpleDesk(true);
    }
    ratio = 0;
    return true;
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
      if (node !== reflector) {
        node.geometry?.dispose();
        node.material?.dispose();
      }
    });
    reflector?.dispose();
    disposables.forEach((thing) => thing.dispose());
    renderer.dispose();
  }

  return {
    render,
    degrade,
    dispose,
    stats: () => ({ tier, level, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
  };
}
