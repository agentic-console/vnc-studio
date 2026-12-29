// The scroll story as data: everything on the pinned stage is a pure function of
// progress p (0 at the top of the story, 1 at its end).

export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const smooth = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// One [from, to] window per act: hero, Linux, Windows, macOS, finale.
const ACTS = [[-1, 0.13], [0.16, 0.33], [0.36, 0.53], [0.56, 0.71], [0.76, 2]];
const FADE = 0.035;
const RISE = 28;

// Camera keys: [p, yaw, pitch, size]. Yaw and pitch are the camera's orbit around
// the screen in degrees (pitch above the desk is positive). Segments alternate
// between a slow drift while an act is read and the move to the next act.
const POSE = [
  [0.0, -24, 7, 1],
  [0.13, -17, 7, 1],
  [0.2, 18, 3, 1.05],
  [0.33, 25, 3, 1.05],
  [0.4, -20, 14, 1],
  [0.53, -27, 14, 1],
  [0.6, 22, -3, 1.04],
  [0.71, 29, -3, 1.04],
  [0.78, 0, 0, 1],
  [1, 0, 0, 1],
];

// The screen shows Linux, Windows, macOS, then Linux again before it docks.
const SCREENS = [0, 1, 2, 0];
const SWAPS = [[0.325, 0.395], [0.525, 0.595], [0.705, 0.775]];

export function createSample() {
  return {
    o: [1, 0, 0, 0, 0], y: [0, 0, 0, 0, 0],
    yaw: 0, pitch: 0, size: 1,
    from: 0, to: 0, reveal: 0, dim: 1, pill: 0,
    dock: 0, vsc: 0, canvas: 1, fx: 1,
    still: [1, 0, 0, 0],
  };
}

export function sample(p, out) {
  for (let i = 0; i < ACTS.length; i++) {
    const [a, b] = ACTS[i];
    const fadeIn = smooth(a, a + FADE, p);
    const fadeOut = smooth(b - FADE, b, p);
    out.o[i] = fadeIn * (1 - fadeOut);
    out.y[i] = (1 - fadeIn) * RISE - fadeOut * RISE;
  }

  let k = 0;
  while (k < POSE.length - 2 && p > POSE[k + 1][0]) {
    k++;
  }
  const A = POSE[k];
  const B = POSE[k + 1];
  const t = k % 2 ? smooth(A[0], B[0], p) : clamp01((p - A[0]) / (B[0] - A[0]));
  out.yaw = A[1] + (B[1] - A[1]) * t;
  out.pitch = A[2] + (B[2] - A[2]) * t;
  out.size = A[3] + (B[3] - A[3]) * t;

  // Changing machine is a connection, not a dissolve: the old desktop dims, a
  // "Connecting" note appears, and the new desktop paints in from the top.
  let j = -1;
  while (j < SWAPS.length - 1 && p >= SWAPS[j + 1][0]) {
    j++;
  }
  const u = j < 0 ? 0 : clamp01((p - SWAPS[j][0]) / (SWAPS[j][1] - SWAPS[j][0]));
  out.from = SCREENS[Math.max(j, 0)];
  out.to = SCREENS[j + 1];
  out.reveal = j < 0 ? 0 : clamp01((u - 0.4) / 0.6);
  out.dim = 1 - 0.72 * smooth(0, 0.3, u) * (u < 1 ? 1 : 0);
  out.pill = smooth(0.06, 0.26, u) * (1 - smooth(0.5, 0.78, u));

  // Finale: the screen travels to the editor tab, then the 3D layer fades away
  // over the editor window, which holds the same desktop in the same place.
  out.dock = smooth(0.78, 0.9, p);
  out.fx = 1 - smooth(0.78, 0.88, p);
  out.vsc = smooth(0.84, 0.9, p);
  out.canvas = 1 - smooth(0.9, 0.95, p);

  // Stills of each act, shown until (or instead of) the 3D layer.
  const shown = 1 - smooth(0.84, 0.9, p);
  const linux = smooth(0.14, 0.19, p);
  const windows = smooth(SWAPS[0][0], SWAPS[0][1], p);
  const macos = smooth(SWAPS[1][0], SWAPS[1][1], p);
  out.still[0] = shown * (1 - linux);
  out.still[1] = shown * linux * (1 - windows);
  out.still[2] = shown * windows * (1 - macos);
  out.still[3] = shown * macos;
  return out;
}

export const hosts = ["build-farm", "line4-hmi", "studio-render"];
