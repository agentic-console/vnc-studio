# Developing VNC Studio

## Build and run

```powershell
npm install
npm run compile
```

Press F5 to open the Extension Development Host. Run **VNC Studio: Doctor (Diagnostics)** to check a server,
or connect from the sidebar.

`media/viewer.js` and `dist/` are build outputs. Edit `media/src/viewer.js` and `src/`, then rebuild.

## Checks

| Command | What it does |
| --- | --- |
| `npm run lint` | ESLint over `src` |
| `npm run typecheck` | Strict TypeScript check against the VS Code 1.100 API |
| `npm run test:unit` | Mocha unit tests: protocol, auth, redaction, SSH config, display layout |
| `npm run test:e2e` | Opens a throwaway VS Code window, connects to a built-in fake VNC server, and drives full screen with real key presses |
| `npm run test:integration` | Command registration inside a VS Code instance |
| `npm audit --omit=dev` | Advisories for the two shipped libraries |

The end-to-end and integration runs download VS Code unless `VSCODE_EXE` points at an installed one:

```powershell
$env:VSCODE_EXE = "C:\Program Files\Microsoft VS Code\Code.exe"
npm run test:e2e
```

About the end-to-end run:

- It presses real keys through VS Code's DevTools port on localhost, reads the viewer's DOM, and checks the
  real window sizes. It covers the shortcuts, `Esc` passing through, the control bar, leaving by button,
  closing the full screen window by hand, losing focus mid-change, a dropped connection, and the sidebar.
- On Windows it brings its VS Code window to the front and gives focus back at the end, because VS Code applies
  full screen to its focused window. Do not type while it runs (about two minutes).
- It uses a temporary profile with a made-up SSH config, so it never reads or shows your own hosts.
- `E2E_VSCODE_VERSION=1.100.0` (with `VSCODE_EXE` unset) runs it against that release. `E2E_SHOTS=<folder>`
  keeps the screenshots it takes.
- With two or more displays attached it also asserts that the display shortcut really moves the viewer.

The VS Code test launcher does not quote paths on Windows. `test:e2e` runs from a copy in the temp folder and
`test:integration` quotes its paths, so both work from a checkout path that contains spaces.

## Package

```powershell
npm run vsix                        # production build, then vsce package
npx vsce ls --no-dependencies       # exactly which files ship
```

Everything is bundled by esbuild, so `node_modules` is not packaged.

## Full screen and display move

- Full screen moves the viewer tab into a floating window (`workbench.action.moveEditorToNewWindow`), switches
  that window to compact mode, and makes it full screen. Leaving reveals the tab in its original column, which
  also closes the floating window.
- VS Code reloads a webview that changes windows. The session owner sees the new webview report `ready` and
  reconnects with the credentials it already holds, so there is no prompt.
- VS Code applies compact mode and full screen to whichever window has focus, and an extension cannot see
  windows. The viewer therefore reports its own focus and outer window size. The panel waits for the viewer's
  new window to take focus before sending the commands, then checks that the window grew. If it did not, the
  command went elsewhere: it is sent again to undo it, the viewer goes back to its tab, and the user is told.
- A full screen window ignores being moved. A display move therefore leaves full screen, places the window on
  the target display, and re-enters full screen. The webview is not reloaded during this.
- VS Code has no window placement API. On Windows, `resources/display-helper.ps1` reports the display layout
  and moves the window with Win32 calls. It accepts three fixed commands with integer arguments, and only
  moves the foreground window when that window belongs to this VS Code process. macOS and Linux have no helper
  yet and show the system shortcut instead.
- The decisions about which display to move to live in `src/viewer/displayLayout.ts`, which is pure and unit
  tested.

`scripts/spike-fullscreen/` holds the prototype that established these behaviours, and can be re-run on
another platform. `scripts/display-helper-check.js` exercises the helper by hand.

## Marketplace visuals

```powershell
node scripts/render-brand.js         # media/icon.png from media/logo.svg
node scripts/render-marketplace.js   # assets/marketplace/*.png and displays.gif
```

Both need Chrome; the second also needs Python with Pillow. The scenes in `assets/marketplace/src/scene.html`
use the extension's real `media/viewer.css` with fictional hosts.

## Conventions

- Command and setting ids use the `vncStudio.` prefix.
- No emojis. Use a hyphen, not an em dash.
- Treat SSH prompts, server banners and discovery output as untrusted. Never pass them through a shell.
- Never log secrets. Bind local listeners to `127.0.0.1` only.
