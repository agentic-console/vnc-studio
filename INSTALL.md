# Vnc Studio - Installation and Sharing Guide

This guide explains how to share the Vnc Studio extension with other people and how
they install and run it on their own machine. No marketplace account is needed -
the extension is distributed as a single `.vsix` file.

The current artifact is:

```
vnc-studio-1.0.0.vsix
```

---

## 1. What you are sharing

The extension ships as one self-contained file: `vnc-studio-1.0.0.vsix`.

It already bundles everything it needs to run inside VS Code (the extension code,
the viewer, and the connection proxy). Recipients only need to copy this one file.

Located at:

```
<project>\VncStudio\vnc-studio\vnc-studio-1.0.0.vsix
```

---

## 2. Requirements on the recipient's machine

Before installing, each user must have:

| Requirement | Why it is needed | How to check |
| --- | --- | --- |
| VS Code 1.90 or newer | Runs the extension | Help > About |
| Node.js (LTS, on PATH) | The connection proxy runs as a system Node process for encrypted sessions | `node --version` in a terminal |

Notes:

- A standard Node.js install (OpenSSL based) is required for encrypted VeNCrypt /
  TLS sessions. If Node is not on `PATH`, the user can set the full path in
  settings (`vncStudio.nodePath`) instead.
- After installing, run "Vnc Studio: Doctor (Diagnostics)" - it reports whether a
  usable Node runtime was found.

---

## 3. How to share the artifact

Pick whichever channel suits your organisation. The `.vsix` is just a file.

- Email or chat: attach `vnc-studio-1.0.0.vsix`.
- Shared/network drive: drop the file in a shared folder and send the path.
- Internal file server or artifact store: upload `vnc-studio-1.0.0.vsix`.
- USB / offline transfer: copy the single file - no internet needed to install.

Recommended: also share this `INSTALL.md` and the `CHANGELOG.md` so recipients
know what changed and how to install.

Tip: when you publish a new version, the file name changes with the version
number (for example `vnc-studio-1.0.0.vsix`). Always share the latest one and tell
recipients to install with `--force` to upgrade in place.

---

## 4. How a user installs it

There are two equivalent ways. Both work offline.

### Option A - From the VS Code user interface

1. Open VS Code.
2. Open the Extensions view (Ctrl+Shift+X).
3. Click the "..." (More Actions) menu at the top of the Extensions view.
4. Choose "Install from VSIX...".
5. Select the `vnc-studio-1.0.0.vsix` file.
6. When prompted, reload or restart VS Code.

### Option B - From the command line

If the `code` command is available on PATH:

```powershell
code --install-extension vnc-studio-1.0.0.vsix --force
```

The `--force` flag installs cleanly and upgrades any older version already
installed.

To confirm it is installed:

```powershell
code --list-extensions --show-versions | Select-String vnc-studio
```

Expected output:

```
agentic-console.vnc-studio@1.0.0
```

---

## 5. First run / verification (recipient)

1. Reload VS Code (Developer: Reload Window, or restart).
2. Look for the Vnc Studio icon in the Activity Bar (left side).
3. Run "Vnc Studio: Doctor (Diagnostics)" from the Command Palette (Ctrl+Shift+P)
   and enter a host/port to confirm reachability and that Node is detected.
4. Use the Connections sidebar:
   - Click the "+" to add a saved connection (host, port, optional username).
   - Connect from the sidebar - it asks only for the password (or nothing if the
     password is remembered).

---

## 6. Updating to a newer version

When you receive a newer `.vsix` (for example `vnc-studio-1.0.0.vsix`):

- UI: Extensions view > "..." > "Install from VSIX..." and pick the new file.
- CLI:

```powershell
code --install-extension vnc-studio-1.0.0.vsix --force
```

Then reload VS Code. Saved connections and remembered passwords are preserved
across upgrades.

---

## 7. Uninstalling

- UI: Extensions view, find "Vnc Studio", click the gear icon, choose "Uninstall".
- CLI:

```powershell
code --uninstall-extension agentic-console.vnc-studio
```

---

## 8. Rebuilding the artifact (for maintainers)

If you change the source and need to produce a fresh `.vsix` to share:

```powershell
# from the vnc-studio folder
npm install              # first time only
npm run package          # production build of the three bundles

# package (the script self-stages fresh dist/media/docs and syncs the manifest)
powershell -ExecutionPolicy Bypass -File build/make-vsix.ps1
```

This produces `vnc-studio-<version>.vsix` in the `vnc-studio` folder, ready to share.
The packaging script copies the freshly compiled bundles, media and metadata into
the staging folder on every run, so a stale build can never be shipped.

To bump the version, change it in **one place only** - `package.json` (`"version"`).
The build script reads that value, names the `.vsix` accordingly, and rewrites the
version in `build/vsix/extension.vsixmanifest` automatically. Then add an entry to
`CHANGELOG.md`.

---

## 9. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Extension does not appear after install | VS Code not reloaded | Reload window or restart VS Code |
| "Install from VSIX" missing | Older VS Code | Update VS Code to 1.90 or newer |
| Encrypted session fails to connect | System Node not found | Install Node.js and ensure it is on PATH, or set `vncStudio.nodePath`; run Doctor to confirm |
| `code` command not found (CLI install) | CLI not on PATH | Use the UI install method (Option A), or add VS Code to PATH |
| Connection refused / unreachable | Network or firewall | Run "Vnc Studio: Doctor (Diagnostics)" to pinpoint the layer |
