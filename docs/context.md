# Vnc Studio - Product Context and User Guide

*A secure, guided remote-desktop experience built right into Visual Studio Code.*

---

## 1. Extension Overview

Vnc Studio turns Visual Studio Code into a complete, secure remote-desktop cockpit.
Instead of juggling a separate VNC viewer, a terminal for SSH tunnels, and a text
editor for your `~/.ssh/config`, your team does everything from one familiar
place - the editor they already use every day.

Point it at a remote Linux workstation or server, and Vnc Studio will:

- Connect to the machine over your existing SSH setup - including multi-hop
  jump/bastion chains - without you writing a single tunnel command.
- Automatically discover the running VNC display on that machine.
- Open the live desktop inside a VS Code tab, ready to view and control.

It is designed around one promise: **powerful remote access that is secure by
default and effortless to use.** Non-experts get a guided, form-driven
experience; power users keep full control of their SSH config and keys.

**Who it is for:** engineering teams, test labs, support desks, and anyone who
needs reliable, auditable access to remote Linux desktops from Windows, macOS,
or Linux.

---

## 2. Technology Stack

| Layer | Technology | Why it matters to you |
| --- | --- | --- |
| Extension host | TypeScript on the VS Code Extension API (`^1.90.0`) | Native, stable integration with the editor |
| Remote desktop rendering | noVNC (`@novnc/novnc`) in a sandboxed webview | Fast, standards-based RFB rendering |
| Secure transport bridge | Loopback WebSocket proxy (`ws`) | Credentials and TLS stay on the host, never in the browser layer |
| Encryption / auth engine | System Node.js (OpenSSL) child process | Real VeNCrypt / TLS / X509 support |
| SSH transport | Your system OpenSSH client (driven directly) | Your keys, agent, `known_hosts`, and ProxyJump work exactly as on the command line |
| Secret storage | VS Code SecretStorage (Windows DPAPI / macOS Keychain / Linux Secret Service) | Passwords live only in the OS keychain, never on disk |
| Build tooling | esbuild (bundled, self-contained `.vsix`) | One file to distribute, nothing to compile on the recipient's side |

**Bundled dependencies:** `@novnc/novnc`, `ws`. Everything the extension needs to
run is packaged inside the `.vsix`.

---

## 3. Requirements and Support

**Recipient machine requirements**

| Requirement | Purpose | How to verify |
| --- | --- | --- |
| VS Code 1.90 or newer | Runs the extension | Help > About |
| Node.js (LTS) on PATH | Powers the connection proxy for encrypted sessions | `node --version` |
| System OpenSSH client (`ssh`) | Opens SSH tunnels and discovers displays | `ssh -V` |

Notes:

- A standard Node.js install (OpenSSL based) is required for encrypted
  VeNCrypt / TLS sessions. If Node is not on `PATH`, set the full path in
  `vncStudio.nodePath`.
- Vnc Studio drives the OpenSSH client you already have, so anything that works with
  `ssh <host>` at the command line works here too.

**Platform support**

- Client OS: Windows, macOS, and Linux (wherever VS Code and Node run).
- Remote OS: any host running a VNC server. Display discovery is OS-agnostic and
  supports both `vncserver` and `tigervncserver` (verified against RHEL 7 and
  RHEL 9).

**Portability**

- Nothing is hardcoded to any single machine, user, or network. SSH config path,
  `ssh`/`node` executables, and all hosts/credentials are resolved at runtime or
  entered by the user. The same `.vsix` runs unchanged on any device.

---

## 4. Installation

The extension is delivered as a single, self-contained file:

```
vnc-studio-1.0.0.vsix
```

No marketplace account is required. Distribute the file by email, chat, shared
drive, artifact store, or USB - it installs fully offline.

**Option A - From the VS Code interface**

1. Open VS Code.
2. Open the Extensions view (Ctrl+Shift+X).
3. Click the "..." (More Actions) menu at the top of the view.
4. Choose "Install from VSIX...".
5. Select `vnc-studio-1.0.0.vsix`.
6. Reload VS Code when prompted.

**Option B - From the command line**

```powershell
code --install-extension vnc-studio-1.0.0.vsix --force
```

**After installing:** run **Vnc Studio: Doctor (Diagnostics)** to confirm a usable
Node runtime and reachability. To upgrade later, install the newer `.vsix` with
`--force`.

---

## 5. Usage - A Short Working Flow for Customers

Here is the fastest path from install to a live desktop:

1. **Open the Vnc Studio panel.** Click the Vnc Studio icon in the Activity Bar (left
   edge of VS Code). The Connections sidebar appears.
2. **Pick your machine.** Under **SSH Connect**, select the host you want (for
   example `lab-desktop`). If it is not there yet, open **Edit SSH Hosts** and
   add it in a few fields (see Section 11).
3. **Connect.** Click the host. Vnc Studio opens the SSH tunnel (through any jump
   hosts), discovers the running VNC display automatically, and prompts for a
   password only if one is needed and not already saved.
4. **Work.** The remote desktop opens in a VS Code tab. Use the toolbar for
   view-only mode, scaling, fullscreen, clipboard sync, screenshots, and
   Ctrl+Alt+Del.
5. **Disconnect.** Close the tab or use **Disconnect**. The tunnel and proxy are
   torn down cleanly; nothing is left running.

That is the whole loop: **choose, connect, work, disconnect.**

---

## 6. Quick-Start Checklist

- [ ] VS Code 1.90+ installed
- [ ] Node.js (LTS) available on PATH (or set `vncStudio.nodePath`)
- [ ] OpenSSH client available (`ssh -V` works)
- [ ] `vnc-studio-1.0.0.vsix` installed and VS Code reloaded
- [ ] Ran **Vnc Studio: Doctor** - Node runtime found, host reachable
- [ ] Target host added under **Edit SSH Hosts** (alias, host name, user)
- [ ] Jump/bastion hops added if your host is reached through a gateway
- [ ] (Optional) SSH / VNC passwords saved for unattended connect
- [ ] First **SSH Connect** succeeds and the desktop opens

---

## 7. Options and Support We Provide

**Connection experiences**

- **SSH Connect (Discover Display):** the recommended path - opens the tunnel and
  finds the VNC display automatically.
- **SSH Tunnels (LocalForward hosts):** for hosts with a fixed forward defined.
- **Ad-hoc Connect:** connect directly to a `host:port` for a one-off session.
- **Saved Connections:** name, edit, rename, duplicate, pin, and delete reusable
  profiles.
- **Recent Connections:** one-click reconnect to where you were (no secrets kept
  in Recents).
- **Open SSH Terminal:** a plain `ssh <alias>` login shell when you just need a
  prompt.

**In-session features**

- Multiple simultaneous sessions, each in its own tab; switch from the status bar.
- View-only mode, scaling, fullscreen (with in-editor fallback).
- Two-way clipboard sync and screenshots.
- Ctrl+Alt+Del button (optional) for login/lock screens.
- A grouped toolbar with a status pill showing state, remote desktop name, and a
  live session timer.
- Automatic reconnect with backoff, and optional idle disconnect.

**Diagnostics and configurability**

- **Doctor:** checks the Node runtime, reachability, latency, protocol version,
  and the security/encryption types a server offers.
- **Show Logs:** a dedicated output channel with secret redaction.
- Tunable settings: default port, timeouts, reconnect attempts, idle disconnect,
  host-key policy, verbose SSH diagnostics, and more.

**Key configuration settings**

| Setting | Default | What it does |
| --- | --- | --- |
| `vncStudio.defaultPort` | 5900 | VNC port used when none is specified |
| `vncStudio.connectTimeoutMs` | 15000 | VNC connect timeout |
| `vncStudio.viewOnlyByDefault` | false | Open sessions in view-only mode |
| `vncStudio.autoReconnect` | true | Reconnect automatically on drop |
| `vncStudio.maxReconnectAttempts` | 5 | Reconnect attempts before giving up |
| `vncStudio.idleDisconnectMinutes` | 0 (off) | Disconnect after N idle minutes |
| `vncStudio.allowInsecure` | false | Permit no-auth/no-encryption servers (opt-in) |
| `vncStudio.tlsRejectUnauthorized` | false | Reject unverifiable TLS certificates |
| `vncStudio.sshInteractiveAuth` | true | Prompt for a password when key auth is rejected |
| `vncStudio.sshStrictHostKey` | accept-new | Host-key checking policy |
| `vncStudio.sshConnectTimeoutMs` | 45000 | Tunnel/ProxyJump readiness timeout |
| `vncStudio.sshVerbose` | false | Add `-v` diagnostics to the SSH log |
| `vncStudio.sshPath` / `vncStudio.nodePath` / `vncStudio.sshConfigPath` | ssh / (PATH) / (default) | Override executables and config path (machine-scoped, restricted in untrusted workspaces) |

---

## 8. SSH Connectivity

Vnc Studio does not re-implement SSH. It drives your **system OpenSSH client**, so
your keys, agent, `known_hosts`, and ProxyJump bastions behave exactly as they do
on the command line. This is what makes it both trustworthy and flexible.

**How a connection is made**

1. Vnc Studio opens an SSH tunnel to your host, traversing every ProxyJump hop in
   order.
2. It discovers the active VNC display on the remote machine automatically.
3. It binds the forwarded VNC port to `127.0.0.1` only (never exposed to the
   network) and connects the viewer to it.

**Authentication ladder (applies to every path)**

1. **Keys / agent first** - if your key works, you connect silently.
2. **Stored password** - if a key is rejected and a password is saved in the
   keychain, a loopback askpass bridge answers the prompt unattended.
3. **Interactive prompt** - if nothing is stored, you are asked once (and can
   save the answer for next time).
4. **Interactive terminal fallback** - if the SSH build ignores the helper or a
   second factor is required, Vnc Studio opens a terminal so you can finish manually.

**Password vs. key jump hosts**

Vnc Studio handles both key-based and password-based bastions. When a password-only
jump host is in the chain, the tool detects the handshake stall, switches off
non-interactive mode, and supplies the stored (or prompted) jump-host password
through the askpass bridge - so gateways that require a password connect
reliably.

**Accurate diagnostics**

If a connection fails after the tunnel is up, Vnc Studio tells you the real cause -
forwarding disallowed on a host (`AllowTcpForwarding`), the remote VNC port
refusing the forward, or the VNC server simply not running on that display -
rather than a single generic error.

---

## 9. Extension Left Panel (Sidebar) Description

Click the Vnc Studio icon in the Activity Bar to open the **Connections** sidebar.
It is a single, unified panel with these areas:

**Toolbar (top of the panel)**

- **Add Connection** - create a new saved VNC connection.
- **Connect (Ad-hoc)** - connect to a `host:port` immediately.
- **Refresh** - reload connections and SSH hosts.
- **"..." overflow menu** - Edit SSH Hosts, Open SSH Config, Clear Recents,
  Disconnect All.

**Sections**

- **Saved Connections** - your named profiles. Per-row actions (connect, edit,
  rename, duplicate, pin, forget password, delete) live in a per-row menu.
- **Recent** - machines you connected to recently, for one-click reconnect. No
  secrets are stored here.
- **SSH Connect** - hosts from your SSH config that Vnc Studio can tunnel to and
  discover a display on. This is the primary way most users connect.
- **SSH Tunnels** - hosts that declare a fixed LocalForward.

**How SSH hosts are grouped**

Hosts are organized for quick scanning, in this order:

1. **Pinned** - hosts you pinned to the top.
2. **Your config groups** - the labels you assign (for example `Local`,
   `Tester`, `Cloud`), sorted alphabetically.
3. **Network** - ungrouped hosts whose target is an IP address.
4. **Hosts** - ungrouped hosts with a named target.
5. **Others** - anything else.

Each row shows the alias, the target hostname, a hop-count badge for multi-hop
hosts, a "password" tag when a login password is saved, and a live status
indicator. A filter box lets you search by alias, hostname, group, or user.

---

## 10. The Viewer Toolbar (In-Session Controls)

Once a desktop opens in its VS Code tab, a slim, grouped toolbar sits across the
top of the session. It is organized into logical clusters with clean line icons,
a live status pill in the middle, and session controls on the right. Every button
carries an accessible label and tooltip, and buttons stay disabled until the
session is actually connected - so nothing misfires before you are live.

### Left cluster - view and layout

| Control | What it does | Notes |
| --- | --- | --- |
| View only | Toggles input on/off. In view-only mode your mouse and keyboard are not sent to the remote - ideal for watching, demos, or safe observation. | Press again to take control. |
| Scaling mode | Choose how the remote screen fits your tab: Fit (scale local) shrinks the image to fit, Resize remote asks the server to match your window size, Actual size shows it 1:1 with scrollbars. | Fit is the friendliest default. |
| Fullscreen | Expands the session to your whole monitor (real OS fullscreen); press Esc to exit. | Work as if the desktop were local. |
| Expand | Expanded in-editor view that hides surrounding chrome for a bigger canvas without leaving VS Code. Esc exits. | A lighter alternative to fullscreen. |

### Middle cluster - action buttons

| Control | What it does | Availability |
| --- | --- | --- |
| Ctrl+Alt+Del | Sends the secure attention sequence to the remote - essential for login and lock screens. | Shown when `vncStudio.showCtrlAltDel` is on. |
| Send clipboard | Pushes your local clipboard to the remote desktop on demand. | Shown when auto-clipboard is off; otherwise the clipboard syncs automatically. |
| Screenshot | Captures the current desktop image and saves it locally - handy for evidence, tickets, or documentation. | Enabled once connected. |

### Center - live status pill

A status area shows, at a glance:

- A colored status dot and text (Idle, Connecting, Connected, Reconnecting,
  Disconnected).
- The remote desktop name once the session negotiates it.
- A live latency / round-trip indicator and session timer, so you always know the
  connection is healthy.

### Right cluster - session controls

| Control | What it does |
| --- | --- |
| Reconnect | Re-establishes the session instantly if it dropped or you want a clean refresh. |
| Disconnect | Ends the session and tears down the tunnel and proxy cleanly. |

### Overlay and fullscreen helpers

- A centered overlay with a spinner and message (Initializing, errors, reconnect
  notices) keeps the user informed without leaving the tab.
- In fullscreen, an Exit fullscreen button and a Press Esc to exit hint make it
  obvious how to return.

### Nice touches worth showing in a demo

- Two-way clipboard: remote-to-local copy is always synced; local-to-remote is
  automatic on focus and paste, or on demand via the button.
- Everything is keyboard-accessible with ARIA labels - a genuine accessibility
  win.
- The webview runs under a strict Content Security Policy with a per-load nonce,
  so the rendering surface is locked down.

---

## 11. Edit Host - Detailed Form Guide

Open it with **Vnc Studio: Edit SSH Hosts** (the pencil button on the SSH views).
This is a visual, form-driven editor for your `~/.ssh/config` - no manual text
editing required. Saving is *surgical*: directives the form does not show are
preserved exactly, and a timestamped `.bak` backup is written first.

The panel has three areas: a **host list** (left), the **edit form** (center),
and a read-only **Active connection** panel (shown only while connected).

Below, every input is explained with a realistic dummy value you would see in a
demonstration.

### General

| Field | Type | Required | Maps to | Purpose | Dummy value |
| --- | --- | --- | --- | --- | --- |
| Host alias | text | Yes | `Host` block name | The friendly name you connect by. No spaces or line breaks. | `lab-desktop` |
| Group | text (autocomplete) | No | `# VncStudio-Group:` comment | An organizing label that travels with the config file. | `Test-Lab` |

### Connection

| Field | Type | Required | Maps to | Purpose | Dummy value |
| --- | --- | --- | --- | --- | --- |
| Host name | text | No | `HostName` | The machine's IP or DNS name. | `10.0.0.5` or `desktop.example.com` |
| User | text | No | `User` | Your SSH login name on the host. | `alice` |
| Port | text | No | `Port` | The SSH port (not the VNC port). Defaults to 22. | `22` |

### Authentication

A segmented control chooses the method (this is a UI choice; it does not write to
the config file):

- **SSH key** (default) - login uses your configured key. If the key fails and a
  password is saved, the password is used automatically.
- **Password authentication** - login uses your saved password.

| Field | Type | Required | Maps to | Purpose | Dummy value |
| --- | --- | --- | --- | --- | --- |
| Identity file (key mode) | dropdown or text | No | `IdentityFile` | Which private key to use. Offers keys found in `~/.ssh`; blank uses your config default. | `~/.ssh/id_ed25519` |
| SSH password (password mode) | password | No | OS keychain only | The host login password, stored securely - never in the config file. Has Show/Hide and a Forget link. | `S3curePass!` (hidden as dots) |

### VNC Authentication

| Field | Type | Required | Maps to | Purpose | Dummy value |
| --- | --- | --- | --- | --- | --- |
| VNC display password | password | No | OS keychain only | The password the VNC display itself asks for (separate from SSH login). Show/Hide and Forget available. | `VncView42` (hidden as dots) |

### Jump Chain (ProxyJump / Bastion Hosts)

A visual flow shows: **You (this machine) -> Hop 1 -> Hop 2 -> Target**. Use
**Add hop** to append a bastion; hops run top to bottom. Each hop row has:

| Field | Type | Required | Maps to | Purpose | Dummy value |
| --- | --- | --- | --- | --- | --- |
| User | text | No | ProxyJump hop user | Login name on the bastion. | `jumpuser` |
| Host | text | Yes (if hop exists) | ProxyJump hop host | Bastion address. No spaces. | `bastion.example.com` or `203.0.113.9` |
| SSH port | text | No | ProxyJump hop port | Bastion SSH port. | `22` |
| Password | password | No | OS keychain only | Per-bastion login password, stored securely. Lets a password-only gateway connect unattended. | `BastionPwd!` (hidden as dots) |
| Delete (x) | button | - | - | Removes this hop. | - |

The whole chain is written as one `ProxyJump` directive, for example
`ProxyJump jumpuser@bastion.example.com,alice@10.10.0.4`.

### Port Forwarding (collapsible)

| Field | Type | Required | Maps to | Purpose | Dummy value |
| --- | --- | --- | --- | --- | --- |
| Local port | text | Paired with remote | `LocalForward` (left) | The local port to listen on. If set, remote must also be set. | `5917` |
| Bind address | text | No | `LocalForward` (left) | Which local interface to bind. Defaults to localhost. | `localhost` |
| Remote (display) port | text | Paired with local | `LocalForward` (right) | The VNC display port on the remote (5900 + display number). | `5995` (display :95) |
| Dynamic forward | text | No | `DynamicForward` | Opens a local SOCKS proxy you can point a browser at. | `5985` |

If you fill only one side of the LocalForward pair, the form blocks the save with
a clear inline message so nothing is silently lost.

### Advanced (any other SSH directive)

For directives the form does not cover (for example `ProxyCommand`,
`RemoteForward`, `ForwardAgent`). Add rows with **Add directive...**; each row has
a Keyword and a Value, with an inline hint for recognized keywords.

| Field | Type | Maps to | Dummy value |
| --- | --- | --- | --- |
| Keyword | text | SSH directive keyword | `ForwardAgent` |
| Value | text | SSH directive value | `no` |

### Action buttons

- **Save** - validates the form, writes the config (backup first), and updates the
  keychain.
- **Cancel** - reverts unsaved changes, or clears a new-host form.
- **Delete** - (existing hosts only) removes the host after a confirmation.

### Active Connection panel (read-only, live)

Appears at the top of the detail pane only while the selected host has an open
tunnel. It shows live status and is never written to the config file:

```
Active connection
Live tunnel for this host. Not saved to the SSH config - released when you disconnect.
[Connected]

Local forward     127.0.0.1:54321
Remote display    :95 (port 5995)
```

### A complete dummy host (for a demo)

```
Alias:               lab-desktop
Group:               Test-Lab
Host name:           10.0.0.5
User:                alice
Port:                22
Auth method:         SSH key
Identity file:       ~/.ssh/id_ed25519
VNC password:        (saved in keychain, shown as a "password" tag)

Jump chain:
  Hop 1: jumpuser @ bastion.example.com : 22   (password saved)
  Hop 2: alice    @ 10.10.0.4          : 22

Port forwarding:
  Local port:        5917
  Bind address:      localhost
  Remote port:       5995
```

---

## 12. Security Handling and Hardening

Security is a first-class design goal, not an afterthought.

- **Secrets stay in the OS keychain.** All passwords are held only in VS Code
  SecretStorage (Windows DPAPI, macOS Keychain, Linux Secret Service). They are
  never written to settings, the SSH config file, its backups, process
  arguments, or environment variables. The webview only ever receives a boolean
  "has secret" flag - never the value.
- **Credentials never touch the browser layer.** An auth-terminating proxy runs
  in the extension host: the viewer (noVNC) connects to a token-protected
  loopback WebSocket, and the proxy performs the full RFB handshake, TLS, and
  authentication before handing the viewer a clean, already-authenticated stream.
- **Loopback-only askpass bridge.** When `ssh` needs a password, a helper bound
  to `127.0.0.1` answers it - protected by a per-session random token, with a
  cap on request size, and never writing secrets to disk. A target's password is
  only ever offered to a prompt for that target, never leaked to a jump host.
- **Encryption preferred automatically.** VeNCrypt TLS / X509 is chosen when
  offered. Connecting to a server with no authentication or no encryption
  requires both enabling `vncStudio.allowInsecure` and confirming a modal warning.
- **Certificate verification available.** Enable "require verified server
  certificate" on a connection to insist on a verifiable X509 certificate rather
  than anonymous TLS.
- **Host-key protection.** Defaults to accept-new (trust on first use) but
  rejects a host whose key later changes. Tolerating a changed key is an
  explicit, documented opt-in.
- **Network exposure minimized.** Forwarded VNC ports bind to `127.0.0.1` only.
- **Injection-safe.** SSH processes are spawned with argument arrays (no shell),
  and every alias, keyword, and value in the host editor is validated - anything
  with a line break or illegal character is refused.
- **Workspace trust.** Executable and config-path settings are machine-scoped and
  restricted in untrusted workspaces, so a workspace cannot redirect the
  extension to run an arbitrary program.
- **Clean teardown and redacted logs.** All sessions and proxy child processes
  are torn down on deactivate; logs redact registered secrets and common
  credential patterns, and the secret registry is cleared when the last session
  closes.

Independent review found no OWASP Top-10 issues; `npm audit` reports no known
vulnerabilities in shipped dependencies.

---

## 13. Troubleshooting

| Symptom | Likely cause | What to do |
| --- | --- | --- |
| "A system Node.js runtime was not found" | Node not on PATH | Install Node LTS, or set `vncStudio.nodePath` to the full path. Re-run Doctor. |
| Connection stalls on "banner exchange timed out" | A jump host is slow, busy, or needs a password | Save the jump-host password in Edit Host, raise `vncStudio.sshConnectTimeoutMs`, and verify the chain with `ssh <alias>`. |
| Repeated "Permission denied" through a bastion | Wrong key offered first, or the account is temporarily locked (RHEL `pam_faillock`) | Set the bastion to password auth (`PubkeyAuthentication no`, `PreferredAuthentications password,keyboard-interactive`), and wait out the lock (or reset it). |
| Tunnel opens but the desktop does not | VNC server not running on that display, or forwarding disallowed | Vnc Studio reports which one. Start the display on the host, or check `AllowTcpForwarding`. |
| SSH keeps prompting even though a password is saved | Password stored for a different scope (host vs. hop) | Confirm the password is set on the correct field in Edit Host (host password vs. per-hop password). |
| Everything looks right but auth still fails on a specific machine | Machine-side account/policy issue | Use **Open SSH Terminal** to reproduce with plain `ssh`; if that fails too, it is a server-side matter, not the extension. |

**First stop for any issue:** run **Vnc Studio: Doctor (Diagnostics)** and check
**Show Logs** (enable `vncStudio.sshVerbose` for detailed SSH tracing).

---

## 14. Conclusion

Vnc Studio brings secure, guided remote-desktop access into the editor your team
already lives in. It removes the friction of hand-written SSH tunnels and
scattered VNC tools, while never compromising on security: credentials stay in
the OS keychain, encryption is preferred by default, and the whole flow is
transparent and auditable.

For newcomers, it is as simple as **choose a host and click connect.** For power
users, it respects and enhances the SSH setup they already trust - keys, agents,
and multi-hop bastions included, whether those gateways use keys or passwords.

One file to install. No servers to stand up. Secure by default. That is remote
desktop, done the modern way - inside VS Code.

---

*Product: Vnc Studio. Current artifact: `vnc-studio-1.0.0.vsix`. License: MIT.*
