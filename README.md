# Vnc Studio

A secure, guided VNC viewer for VS Code. Connect to and control remote desktops
directly inside the editor, with strong default security and clear diagnostics.

> Sharing this extension with others? See [INSTALL.md](INSTALL.md) for how to
> distribute the `.vsix` artifact and how recipients install it.

## Features

- Embedded remote desktop viewer (noVNC) in a VS Code panel
- SSH Connect: reach a VNC session on a remote host through your existing SSH
  config, including multi-hop ProxyJump bastions, without writing tunnels by hand
  - Automatic discovery of the running VNC displays on the host
  - Create a new VNC display on the host when none is running (or add another),
    then connect to it - no manual server setup required
  - The local port-forward to the chosen display is set up automatically; each
    session gets its own free local port, so multiple displays never collide
  - Key-first authentication, with a password prompt only when the key is
    rejected
  - Open SSH Terminal for a quick plain `ssh <alias>` login shell
  - Accurate diagnostics that distinguish a forwarding problem from a stopped
    VNC server
- Saved Connections: name, store, edit, rename, duplicate, pin, and delete
  connection profiles from the sidebar
- Optional remembered passwords kept securely in the OS keychain (SecretStorage),
  off by default and opt-in per connection. Turning on "Remember password" in the
  Add/Edit dialog prompts for the VNC display password and stores it; SSH Connect
  can also remember a host's VNC password after the first successful connect
- Streamlined login: saved connections connect with a single password prompt, or
  none at all when the password is remembered. Prompts clearly distinguish the
  VNC display password from your SSH login password
- Multiple simultaneous sessions, each in its own panel; switch between them from
  the status bar without losing connections
- Authentication handled in the extension host, never exposed to the webview
  - VNC password authentication
  - VeNCrypt with TLS / X509 and username plus password (Plain / PAM)
- Secure by default: encryption preferred, insecure modes require explicit opt-in
- Optional per-connection "require verified server certificate" for strict X509
- Doctor diagnostics: Node.js runtime check, reachability, latency, protocol
  version, and the security and encryption types a server offers
- View-only mode, scaling options, fullscreen (with in-editor fallback),
  clipboard sync, screenshots, and Ctrl+Alt+Del
- A grouped viewer toolbar with themed line icons and a status pill that shows
  the connection state, the remote desktop name, and a live session timer
- Toolbar controls are disabled until a session is connected, with accessible
  labels and a live connection timer
- Automatic reconnect with backoff and optional idle disconnect
- Unified sidebar with Connections + Recent, SSH Connect and SSH Tunnels
  sections, count badges, a filter box and per-row status; SSH hosts are grouped
  (pinned, SSH config groups, network, hosts) and per-row actions live in a
  "..." menu (no secrets stored in Recents)

## Architecture

The webview cannot speak raw TCP or terminate TLS, so the extension runs an
auth-terminating proxy in the extension host:

1. The viewer (noVNC) connects to a token-protected loopback WebSocket.
2. The proxy opens a TCP connection to the remote VNC server.
3. The proxy performs the full RFB handshake, including TLS and authentication.
4. After authentication succeeds, the proxy presents the viewer a clean,
   already-authenticated stream and transparently pipes RFB traffic both ways.

This keeps credentials and TLS entirely on the extension-host side while the
viewer focuses purely on rendering and input.

### Password and secret handling

All passwords are held only in the OS keychain through VS Code SecretStorage
(Windows DPAPI, macOS Keychain, Linux Secret Service). They are never written to
settings, the SSH config file, process arguments, or environment variables, and
the webview only ever receives a `hasSecret` boolean - never the value itself.
There are two independent stores:

- VNC display passwords for saved connections (`vncStudio.pw.<id>`).
- SSH secrets: the login password per host alias (`vncStudio.ssh.host.<alias>`), a
  ProxyJump/bastion password per hostname (`vncStudio.ssh.hop.<host>`), and the VNC
  display password reached over SSH (`vncStudio.ssh.vnc.<alias>`).

When `ssh` needs a password or passphrase, a loopback-only askpass bridge answers
it: it first consults the keychain for the specific host being prompted, and only
shows an input box when nothing is stored. Answers are cached per host+kind for
the duration of one connect flow so multi-hop ProxyJump chains keep distinct
passwords apart, and the cache is purged when the flow ends. The target's stored
password is only offered to a prompt for the target itself, never to a jump host
it does not belong to. Logs redact every registered secret plus common
credential patterns, and the secret registry is cleared when the last session
closes.

The password behaviour is consistent across every connect path:

| Path | key/agent works | password stored | neither |
| --- | --- | --- | --- |
| VNC connection (saved/ad-hoc) | n/a | used silently | prompt; save if "remember" is on |
| SSH Connect (discover display) | log in silently | used silently via askpass | prompt, then offer to save |
| SSH Tunnels (LocalForward host) | log in silently | used silently via askpass | prompt, then offer to save |
| ProxyJump / bastion hop | log in silently | used silently (hop store) | prompt, then offer to save |
| VNC display over SSH | n/a | used silently | prompt, then offer to save |

## Commands

- Vnc Studio: Connect (Ad-hoc)
- Vnc Studio: Quick Connect (Test Session)
- Vnc Studio: Add Connection
- Vnc Studio: Connect to Saved Connection
- Vnc Studio: Edit / Rename / Duplicate / Delete Connection
- Vnc Studio: Pin / Unpin Connection
- Vnc Studio: Forget Saved Password
- Vnc Studio: Connect to Recent / Save Recent as Connection / Remove Recent
- Vnc Studio: Disconnect / Disconnect All Sessions / Switch Session
- Vnc Studio: SSH Connect (discover and connect to a host's VNC display)
- Vnc Studio: Open SSH Terminal (plain `ssh <alias>` login shell)
- Vnc Studio: Edit SSH Hosts (visual config editor: add / edit / delete hosts)
- Vnc Studio: SSH Disconnect / SSH Reconnect
- Vnc Studio: Doctor (Diagnostics)
- Vnc Studio: Show Logs
- Vnc Studio: Clear Recent Connections

## Settings

- `vncStudio.defaultPort` (default 5900)
- `vncStudio.connectTimeoutMs` (default 15000)
- `vncStudio.viewOnlyByDefault` (default false)
- `vncStudio.autoReconnect` (default true)
- `vncStudio.maxReconnectAttempts` (default 5)
- `vncStudio.idleDisconnectMinutes` (default 0, disabled)
- `vncStudio.allowInsecure` (default false)
- `vncStudio.tlsRejectUnauthorized` (default false)
- `vncStudio.sshInteractiveAuth` (default true) - allow a password prompt when key
  authentication is rejected
- `vncStudio.sshStrictHostKey` (default accept-new) - host-key checking policy
- `vncStudio.sshConfigPath` / `vncStudio.sshPath` / `vncStudio.nodePath` - override the SSH
  config file, the `ssh` executable, or the system Node used by the proxy. These
  three are `machine`-scoped and restricted in untrusted workspaces, so a
  workspace cannot redirect the executables the extension spawns.

## Develop, build, and run

```powershell
npm install
npm run compile
```

Press F5 to launch the Extension Development Host, then run
"Vnc Studio: Doctor (Diagnostics)" to validate a server, or
"Vnc Studio: Quick Connect (Test Session)" to open a viewer.

## Test

```powershell
npm run test:unit          # protocol, auth, and redaction unit tests
npm run test:integration   # command registration in a VS Code instance
```

## Security notes

- Encryption (VeNCrypt TLS / X509) is preferred automatically when offered.
- Connecting to servers with no authentication or no encryption requires both
  enabling `vncStudio.allowInsecure` and confirming a modal warning.
- Anonymous TLS is encrypted but does not authenticate the server. Enable
  "require verified server certificate" on a saved connection to insist on a
  verifiable X509 certificate instead.
- Remembered passwords are stored only in the OS keychain via VS Code
  SecretStorage, never in settings or on disk, and only when you opt in.
- Passwords are never logged; the log channel redacts registered secrets and
  common credential patterns.
- All live sessions are torn down on deactivate so no proxy child processes are
  left running.
- Executable and config path settings (`vncStudio.sshPath`, `vncStudio.nodePath`,
  `vncStudio.sshConfigPath`) are `machine`-scoped and declared as restricted in
  untrusted workspaces, so an untrusted workspace cannot point the extension at
  an arbitrary program to run.

### SSH Connect security and troubleshooting

- The system `ssh` client is driven directly, so your keys, agent, `known_hosts`
  and ProxyJump bastions are used exactly as on the command line. Vnc Studio never
  re-implements the SSH transport.
- When a password or key passphrase is needed, a loopback-only helper answers the
  prompt through the VS Code UI. It is protected by a per-session token, caps the
  size of incoming requests, and never writes secrets to disk.
- SSH login uses keys/agent first; only if that is rejected does Vnc Studio consult
  a stored SSH password (answered unattended) or, as a last resort, prompt you.
  A password you type is offered for saving to the keychain so the next connect
  is prompt-free. This applies to both "SSH Connect" and "SSH Tunnels" hosts.
- If `ssh` cannot use the askpass helper (some builds ignore `SSH_ASKPASS`) or
  needs a second factor, Vnc Studio falls back to an interactive terminal tunnel so
  you can complete authentication manually.
- Host-key checking defaults to accept-new (trust on first use). Accepting a
  changed key is an explicit, documented opt-in via `vncStudio.sshStrictHostKey`.
- The forwarded VNC port is bound on 127.0.0.1 only, so it is not exposed to the
  rest of the network.
- If a connection fails after the tunnel is up, Vnc Studio tells you whether the
  cause is forwarding being disallowed on a host (`AllowTcpForwarding`), the
  remote VNC port refusing the forward, or the VNC server simply not running on
  that display - instead of a single generic error.

### Managing SSH hosts

Run "Vnc Studio: Edit SSH Hosts" (the pencil button on the SSH views) to open the
visual host manager:

- Hosts are grouped by a label you choose (Local, Tester, Cloud, ...) and can be
  filtered with the search box. The group is stored in your config as a portable
  `# VncStudio-Group:` comment, so it travels with the file.
- The detail form edits the common fields plus a Jump chain (ProxyJump shown as
  ordered hops) and an Advanced section listing every other directive. Saving is
  surgical: directives the form does not show, such as `ProxyCommand` or
  `DynamicForward`, are preserved exactly. A timestamped `.bak` is written first.
- The Identity file field offers the keys found in your `~/.ssh` directory and
  falls back to your config default when left blank. Port forwarding is split into
  Local port, Bind address and Remote (display) port, and Dynamic forward is a
  SOCKS proxy you can point a browser at. Connection and jump-hop ports are the
  SSH ports (default 22), not the VNC display port.
- Every alias, keyword and value you enter is validated before it is written:
  anything containing a line break or an illegal character is refused with a
  clear message, so the editor can never inject unintended directives into your
  config file.
- You can optionally store a password for a host or an individual jump hop. This
  lets a machine you have not shared a key with connect unattended: the askpass
  bridge answers the prompt automatically. Stored passwords live only in the OS
  keychain (VS Code SecretStorage) and are never written to the config file or
  its backups. Sharing an SSH key remains the more secure option where possible.


## Roadmap

- Server-side session management on remote Linux hosts over SSH
- End-to-end automation packs and agent-assisted workflows
- Session recording
