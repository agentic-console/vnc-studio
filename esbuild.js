const esbuild = require("esbuild");

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

/**
 * Reports esbuild problems in a readable form.
 * @type {import('esbuild').Plugin}
 */
const problemMatcherPlugin = {
  name: "problem-matcher",
  setup(build) {
    build.onStart(() => {
      console.log("[build] started");
    });
    build.onEnd((result) => {
      result.errors.forEach(({ text, location }) => {
        console.error(`X [ERROR] ${text}`);
        if (location) {
          console.error(`    ${location.file}:${location.line}:${location.column}`);
        }
      });
      console.log("[build] finished");
    });
  },
};

async function main() {
  // 1. Extension host bundle (Node.js platform).
  const extensionCtx = await esbuild.context({
    entryPoints: ["src/extension.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    outfile: "dist/extension.js",
    external: ["vscode"],
    logLevel: "silent",
    plugins: [problemMatcherPlugin],
  });

  // 2. Webview bundle (browser platform, includes the RFB client library).
  const webviewCtx = await esbuild.context({
    entryPoints: ["media/src/viewer.js"],
    bundle: true,
    format: "esm",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "browser",
    outfile: "media/viewer.js",
    logLevel: "silent",
    plugins: [problemMatcherPlugin],
  });

  // 3. Standalone proxy host bundle. This runs under the user's system Node
  // (OpenSSL) rather than the VS Code extension host (Electron/BoringSSL),
  // because anonymous VeNCrypt TLS requires ADH/AECDH ciphers that BoringSSL
  // does not provide. The vscode module is aliased to an empty stub since the
  // proxy references it only for erased type annotations.
  const proxyHostCtx = await esbuild.context({
    entryPoints: ["src/proxy/proxyHost.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    outfile: "dist/proxyHost.js",
    logLevel: "silent",
    alias: {
      vscode: require("path").resolve(__dirname, "build/vscode-stub.js"),
    },
    plugins: [problemMatcherPlugin],
  });

  // 4. Standalone SSH_ASKPASS helper bundle. ssh spawns this in a plain Node
  // process to obtain a password/passphrase/host-key answer from the extension
  // over a loopback socket. Runs under the user's system Node.
  const askpassCtx = await esbuild.context({
    entryPoints: ["src/ssh/askpass.ts"],
    bundle: true,
    format: "cjs",
    minify: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: "node",
    outfile: "dist/askpass.js",
    logLevel: "silent",
    plugins: [problemMatcherPlugin],
  });

  if (watch) {
    await Promise.all([
      extensionCtx.watch(),
      webviewCtx.watch(),
      proxyHostCtx.watch(),
      askpassCtx.watch(),
    ]);
  } else {
    await Promise.all([
      extensionCtx.rebuild(),
      webviewCtx.rebuild(),
      proxyHostCtx.rebuild(),
      askpassCtx.rebuild(),
    ]);
    await Promise.all([
      extensionCtx.dispose(),
      webviewCtx.dispose(),
      proxyHostCtx.dispose(),
      askpassCtx.dispose(),
    ]);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
