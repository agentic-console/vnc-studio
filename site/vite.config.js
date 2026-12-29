import { defineConfig } from "vite";

export default defineConfig({
  // Relative URLs, so the build works under /vnc-studio/ on GitHub Pages and at any other path.
  base: "./",
  build: {
    target: "es2022",
    assetsInlineLimit: 0,
    // The 3D chunk is loaded on demand after first paint; it is not on the critical path.
    chunkSizeWarningLimit: 700,
  },
});
