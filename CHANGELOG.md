# Changelog

## 1.0.0 - 2026-12-25

First public release.

### Added

- Full screen that covers the display. `Ctrl+Alt+Enter` (`Ctrl+Cmd+F` on macOS) moves the viewer into its own
  full screen window; the same shortcut returns it to the editor. The session resumes by itself.
- Move the full screen viewer between displays with `Ctrl+Alt+Right` and `Ctrl+Alt+Left` (Windows).
- A control bar that appears at the top edge in full screen, and short on-screen confirmations.
- The setting `vncStudio.viewer.localShortcuts` to send those shortcuts to the remote desktop instead.
- Commands: Toggle Full Screen, Move Full Screen Viewer to Next Display, Move Full Screen Viewer to Previous Display.
- A session now resumes without a prompt when its tab is moved to another VS Code window.
- Sidebar: an empty section offers the next step, and a filter with no results says so.

### Changed

- New icon and name styling: VNC Studio.
- The Fullscreen and Expand buttons are replaced by one Full screen button. `Esc` is no longer taken from the
  remote session.
- The toolbar shows icons only when the panel is narrow, so it stays on one line.
- Commands appear once in the Command Palette as "VNC Studio: ...".
- Requires VS Code 1.100 or newer.
- The extension always runs on the local machine, so it also works from Remote-SSH, WSL and Dev Container windows.

### Security

- Updated the bundled `ws` library to 8.23.4 (GHSA-37g9-w4hg-h9qr).
- Webview content security policy nonces now come from the cryptographic random source.

Development history before 1.0.0 is in [docs/CHANGELOG-pre-1.0.md](docs/CHANGELOG-pre-1.0.md).
