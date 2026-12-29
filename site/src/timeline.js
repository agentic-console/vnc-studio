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

// Monitor pose keys: [p, yaw, pitch, size], angles in degrees. Segments alternate
// between a slow drift while an act is read and the turn to the next act.
const POSE = [
  [0.0, -22, 4, 1],
  [0.13, -15, 4, 1],
  [0.2, 17, 2, 1.05],
  [0.33, 24, 2, 1.05],
  [0.4, -21, 11, 1],
  [0.53, -28, 11, 1],
  [0.6, 21, -7, 1.04],
  [0.71, 28, -7, 1.04],
  [0.78, 0, 0, 1],
  [1, 0, 0, 1],
];

// The screen shows Linux, Windows, macOS, then Linux again before it docks.
const SCREENS = [0, 1, 2, 0];
const SWAPS = [[0.335, 0.385], [0.535, 0.585], [0.715, 0.765]];

export function createSample() {
  return { o: [1, 0, 0, 0, 0], y: [0, 0, 0, 0, 0], yaw: 0, pitch: 0, size: 1, from: 0, to: 0, mix: 0, dock: 0, stand: 1, vsc: 0, canvas: 1, mon: [1, 0, 0], glare: 1 };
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

  let j = -1;
  while (j < SWAPS.length - 1 && p >= SWAPS[j + 1][0]) {
    j++;
  }
  out.from = SCREENS[Math.max(j, 0)];
  out.to = SCREENS[j + 1];
  out.mix = j < 0 ? 0 : smooth(SWAPS[j][0], SWAPS[j][1], p);

  // Finale: the stand lets go, the screen travels to the editor tab, the editor
  // window fades in underneath it, then the 3D layer fades away.
  out.dock = smooth(0.78, 0.9, p);
  out.stand = 1 - smooth(0.77, 0.84, p);
  out.vsc = smooth(0.83, 0.9, p);
  out.canvas = 1 - smooth(0.9, 0.95, p);
  out.glare = 1 - smooth(0.76, 0.86, p);

  // Flat posters, used until (or instead of) the 3D layer.
  const shown = 1 - smooth(0.84, 0.9, p);
  const back = 1 - smooth(SWAPS[2][0], SWAPS[2][1], p);
  out.mon[0] = shown;
  out.mon[1] = shown * back * smooth(SWAPS[0][0], SWAPS[0][1], p);
  out.mon[2] = shown * back * smooth(SWAPS[1][0], SWAPS[1][1], p);
  return out;
}
