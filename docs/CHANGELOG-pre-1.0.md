# Changelog before 1.0.0

Development history before the first public release. Current changes are in the
[changelog](../CHANGELOG.md).

## 1.0.0 - Rebrand to Vnc Studio

### Changed
- The extension is now published as "Vnc Studio" under the `agentic-console`
  publisher. Command identifiers (`vncStudio.*`),
  configuration keys (`vncStudio.*`), the activity-bar view, and keychain entries
  were renamed to the `vncStudio` namespace. Saved passwords and settings from the
  previous name are not carried over and are re-entered on first use.
- All example hosts, usernames, and IP addresses in the source, tests, and docs
  were replaced with RFC 5737 documentation values and generic placeholders.

## 0.3.0 - Method-conditional SSH auth fields, key dropdown, professional VNC UX

### Documentation
- README and the architecture diagram now document the "Create a new VNC display"
  flow (create a display when none is running, then connect) and the automatic,
  collision-free per-session local port-forward used by SSH Connect.

### Changed
- SSH authentication "Method" now shows only the selected credential control:
  - When "SSH key" is selected, only the key field is visible. If multiple keys are detected in ~/.ssh, a dropdown selector appears with all available keys, plus a "Default key" option.
  - When "Password authentication" is selected, only the SSH password field is visible.
  - This eliminates confusion by making the credential path explicit and prevents accidental entry of the wrong type of secret.
- VNC Authentication section text is now more concise and professional.
- First-time authentication prompts and saved password behavior remain intact and tested.
- Jump-host and multi-hop password scoping remains isolated by host and credential type.

### Fixed
- Selecting "SSH key" method now properly deletes any unsaved password from the config (password remains in keychain if previously saved).
- Password fields (`collect()` function) now explicitly set values to `undefined` when empty, ensuring consistent behavior.

### Architecture
- SSH login password, VNC display password, and jump-host passwords remain separate keychain secrets.
- No credentials are written into SSH config files; editor output never contains secrets.
- Method selection is UI-only; backend always attempts key first, then password, matching configured preference.

### Security hardening
- Executable and config path settings (`vncStudio.sshPath`, `vncStudio.nodePath`, `vncStudio.sshConfigPath`) are now `machine`-scoped, so a workspace cannot redirect the SSH/Node executables the extension spawns.
- Declared `capabilities.untrustedWorkspaces` as `limited`, restricting those same path settings in untrusted workspaces. All other functionality remains available.

## 0.14.0 - Clear SSH vs VNC auth, focused edit flow, streamlined forwarding

### Changed
- The SSH host editor now separates SSH login from VNC display authentication
  explicitly. A dedicated "VNC Authentication" section is always shown, with
  its own VNC display password controls (set/replace/forget) stored in the OS
  keychain. This makes SSH and VNC credentials clearly distinct in one place.
- Authentication "Method" in the SSH section is simplified to two choices:
  "SSH key" and "Password authentication".
- The Port Forwarding section is now advanced/collapsible. It is collapsed by
  default when empty and opens automatically when values are already configured,
  reducing form noise while preserving full control.
- From SSH Connect and SSH Tunnels item menus, "Edit this SSH host" now opens
  the editor focused on that exact host instead of a generic list landing.

### Security
- SSH login passwords, VNC display passwords, and jump-host passwords remain
  separate keychain secrets and are never written into SSH config files.

## 0.13.1 - SSH password field always visible on the Edit host page

### Changed
- The Edit host page now always shows both the "Identity file (SSH key)" and
  "SSH password" fields. Previously the password box was hidden unless you first
  switched the Authentication "Method" away from "SSH key", so on a key-based host
  there appeared to be no place to enter a password. The field labels and hints
  were clarified to distinguish the SSH login password from the VNC display
  password. The password is still stored only in the OS keychain, never in the
  SSH config file.

## 0.13.0 - SSH terminal auto-auth, concurrent-connection isolation

### Added
- Opening an SSH terminal ("SSH Connect") now supplies your saved SSH password
  automatically, the same way the VNC and tunnel connects do. Your SSH key is
  still tried first; only if the key is rejected is the stored password used (or
  you are prompted). The password is scoped to that terminal and cleared when it
  closes.

### Fixed
- Two or more connections opened at the same time can no longer cross each
  other's credentials. Each connect flow now carries a unique id that the askpass
  helper echoes back, so a stored password or passphrase is only ever returned to
  the connection that asked for it. Previously a single shared slot could return
  one host's secret to a second concurrent connection.

### Security
- Verified end-to-end encryption on a key-based host: key exchange
  curve25519-sha256, host key ssh-ed25519 (pinned in known_hosts), and
  ChaCha20-Poly1305 (authenticated) ciphers in both directions, with public-key
  authentication. Confirmed no plaintext passwords are written to the SSH config
  (they live only in the OS keychain) and that forwarded VNC ports bind to
  127.0.0.1 only, so VNC always rides inside the SSH tunnel.

## 0.12.0 - SSH stored passwords used everywhere, consistent auth conditions

### Fixed
- Connecting to an "SSH Tunnels" (LocalForward) host now uses the SSH password
  you saved in Edit. Previously that path only tried keys/agent and ignored the
  stored password, so you were still prompted. SSH login now resolves in stages:
  keys/agent first, then the stored password (answered unattended), then a
  prompt, then an interactive terminal fallback.
- A stored target password is no longer offered to a ProxyJump/bastion prompt it
  does not belong to, and multi-hop chains with different passwords no longer
  reuse the wrong one (answers are cached per host, not just per prompt type).

### Added
- After you type an SSH login password for a host that had none stored, Vnc Studio
  offers to remember it in the OS keychain so the next connect is prompt-free.
  This now applies to both "SSH Connect" and "SSH Tunnels" hosts.
- A redaction-safe diagnostic line records when a stored SSH password lookup runs
  (alias, host, kind, found or not) to make future auth issues easier to trace.

### Changed
- Password behaviour is now consistent across every connect path (documented as a
  matrix in the README and quality plan): key/agent logs in silently, otherwise a
  stored password is used silently, otherwise you are prompted and offered a save.
- Documentation refreshed: README architecture and security sections, the
  development plan, and the quality plan now describe credential handling and the
  password condition matrix. A security audit found no critical vulnerabilities.

## 0.11.0 - Saved passwords that actually work, clearer VNC vs SSH

### Fixed
- The connection Add/Edit dialog now asks for the VNC display password when you
  turn on "Remember password". Previously the toggle saved nothing, so you were
  prompted on every connect even after choosing to remember it. Saved passwords
  are stored in the OS keychain and connect with no prompt.
- Turning "Remember password" off in Edit now clears the stored password.

### Added
- SSH Connect can remember a host's VNC display password (offered once, after a
  successful connect) so future connections skip the prompt. Clear it any time
  with the new "Forget VNC password" action in the host's "..." menu.

### Changed
- Password prompts now clearly say whether they are for the VNC display password
  (the VNC server) or your SSH login password, so the two are no longer
  confused.
- The sidebar hides the "Recent" section until there is ad-hoc history, instead
  of always showing an empty section.
- The "SSH Connect" and "SSH Tunnels" sections now show a one-line description
  explaining what each is for.

## 0.10.0 - Unified, grouped sidebar

### Changed
- The Connections, SSH Connect and SSH Tunnels tree views have been replaced by
  a single professional sidebar rendered as one webview, styled to match the
  SSH host editor. It shows all three sections (Connections + Recent, SSH
  Connect, SSH Tunnels) with count badges, a sticky filter box that filters
  across every section, and per-row live status dots.
- SSH Connect hosts are now grouped: pinned hosts first, then any explicit SSH
  config groups (alphabetical), then Network (IP targets), Hosts (named
  targets) and Others.
- Row actions moved to a per-row "..." menu (a native quick pick). Every action
  runs the same commands as before, so connection behaviour is unchanged.

### Added
- Pin/Unpin SSH hosts so they surface under a dedicated Pinned group
  (persisted per machine).

### Security
- The sidebar webview uses a strict Content-Security-Policy with per-load
  nonces for both styles and scripts (no unsafe-inline) and sends no secrets to
  the webview - only a "password saved" flag.

## 0.9.0 - Redesigned viewer toolbar and tighter viewer security

### Added
- The VNC viewer toolbar has been redesigned to match the SSH host editor:
  controls are grouped (view controls, session tools, session actions) with
  hairline dividers, line icons drawn in the current theme colour, clear
  toggle states and keyboard focus outlines.
- Connection state is now shown as a rounded status pill (a coloured dot, the
  state text, the connected desktop name and the session timer) using theme
  colours - amber while connecting, green when connected, red on error.

### Fixed
- In the SSH host editor, the Bind address field in Port forwarding is now
  aligned with the Local port and Remote port fields regardless of how long the
  field descriptions wrap.

### Security
- The viewer's Content-Security-Policy no longer allows inline styles
  ('unsafe-inline' was removed from style-src); all styling is served from the
  bundled stylesheet, so the viewer now enforces a stricter style policy while
  scripts remain nonce-only and network access stays limited to the loopback
  tunnel.

## 0.8.0 - SSH host editor: key picker, clearer forwarding, security hardening

### Added
- Identity key picker: the Identity file field now offers the private keys found
  in your ~/.ssh directory (files with a matching .pub) and shows your config
  default in its short "~/.ssh/..." form instead of a hardcoded absolute path.
- Port forwarding is explained in plain language and split into three labelled
  fields - Local port, Bind address and Remote (display) port - so it is clear
  that a Local forward maps a local port to a remote VNC display (5900 + display).
- Dynamic forward is described as a SOCKS proxy for pointing a browser (e.g.
  Firefox) at applications on the remote network.
- Connection Port and each jump hop's Port are labelled as SSH ports (default 22),
  not the VNC port, to remove a common source of confusion.
- Advanced directives now carry one-line hints (ForwardAgent, ServerAliveInterval,
  ProxyCommand, ...) so it is obvious what each option does.
- The jump chain is drawn as a numbered "You -> bastion -> destination" flow.

### Fixed
- The Identity file hint no longer shows a machine-specific absolute path.

### Security
- Config-injection defence: every alias, keyword and value written to your SSH
  config is validated and rejected if it contains a line break or illegal
  character, so a form field can never inject extra directives into the file. An
  invalid entry stops the save with a clear message rather than being written.
- The askpass loopback token is now compared in constant time (timingSafeEqual),
  removing a theoretical timing side-channel.
- Reconfirmed: passwords are never sent to the webview (only a "has password"
  flag), never written to the config file or its backups, and live only in the
  OS keychain. The askpass bridge stays on loopback behind a 24-byte token.

## 0.7.0 - SSH host manager: groups, jump chains, stored passwords

### Added
- Redesigned SSH Hosts editor: a grouped, searchable host list and a sectioned
  detail form (Identity, Connection, Jump chain, Authentication, Forwarding,
  Advanced). Real toolbar buttons replace the floating links, and every host
  has Save, Cancel and Delete.
- Host groups: tag a host as Local, Tester, Cloud or any label; the list groups
  by it and the config records it as a portable "# VncStudio-Group:" marker.
- Jump chain editor: ProxyJump is shown as ordered hops (You -> hop -> target)
  you can add, remove and reorder, each with its own optional password.
- Full directive support: the editor surfaces common keywords as fields and
  lists every other directive (ProxyCommand, DynamicForward, ...) in an Advanced
  section with an "Add directive" picker. Saving no longer drops keywords it does
  not specially understand.
- Stored SSH passwords: optionally save a host or per-hop password in the OS
  keychain so a machine you have not shared a key with still connects unattended
  through the askpass bridge. Works even when interactive auth is disabled.

### Fixed
- Saving a host in the visual editor previously rewrote only a fixed set of
  fields, which could drop other directives (ProxyCommand, DynamicForward). The
  writer is now surgical and round-trips every directive.

### Security
- Stored SSH passwords live only in VS Code SecretStorage (OS keychain); they
  are never written to the SSH config file or its timestamped backups.

## 0.6.0 - Jump-server reliability and a visual SSH host editor

### Added
- Edit SSH Hosts: a visual editor (pencil button on the SSH views) lists every
  host in your SSH config; click one to edit HostName, User, Port, ProxyJump,
  IdentityFile and LocalForward, save, delete, or add a new host. Changes are
  written back to your real config so they work from the terminal too, and the
  previous file is copied to a timestamped .bak first.
- Jump-host diagnostics: a ProxyJump/bastion failure is now reported distinctly
  from a refused final-hop forward, so you know which hop to fix.

### Fixed
- Stale local forward ports: a tunnel is reused only when its ssh process is
  alive and the port still answers; a wedged or orphaned forward is rebuilt on a
  fresh port instead of failing the connection. Ports held by our own live
  tunnels are skipped when picking a new one.

## 0.5.0 - Second major version: SSH Connect

This is the second major version of Vnc Studio. The headline is SSH Connect: a
guided way to reach a VNC session on a remote host through your existing SSH
configuration (including multi-hop ProxyJump chains), without copying ports or
hand-writing tunnels.

### Added
- SSH Connect view: pick a host from your SSH config and connect to its VNC
  session in one step. The extension drives the system `ssh` client, so keys,
  agents, `known_hosts` and ProxyJump bastions work exactly as on the command
  line.
- Automatic display discovery: the running VNC displays on the host are detected
  and offered for selection; the forwarded port is always derived as
  5900 + display. Discovery is privacy-conscious - it reports only the hostname,
  OS and your own VNC sessions, and never scans listening ports.
- Key-first authentication: connections try key/agent authentication first and
  only fall back to a password prompt when the key is genuinely rejected, which
  keeps long-lived multi-hop tunnels stable.
- Askpass bridge: when a password or key passphrase is required, a loopback-only
  helper answers the prompt through the VS Code UI. Secrets are never written to
  disk and the bridge is protected by a per-session token.
- Open SSH Terminal: a one-click plain `ssh <alias>` login shell for a host
  (jump session), with no display prompt and no viewer - useful for quick remote
  work.
- Live SSH Connect status: each host shows idle / connecting / connected /
  reconnecting / interrupted, with Disconnect and Reconnect actions.
- Informational notice for legacy remote operating systems (RHEL/CentOS 7),
  shown once.

### Fixed
- Port-forwarding diagnostics: the SSH login can succeed and bind the local
  forward port before the forwarded channel actually opens. A working tunnel that
  cannot forward used to look like a stopped VNC server. The tunnel is now
  actively probed, and `ssh`'s own diagnostics are translated into accurate,
  actionable messages: "TCP forwarding is not allowed" (a host has
  `AllowTcpForwarding` disabled) versus "the forward to the VNC port was refused"
  (no server listening on the remote's loopback). These failures no longer loop
  the reconnect logic.
- Tunnel reliability: removed `ClearAllForwardings` and `ExitOnForwardFailure`
  from the tunnel command. `ClearAllForwardings` was clearing our own explicit
  `-L` forward (OpenSSH applies it after parsing the whole command line), so the
  local port never bound; `ExitOnForwardFailure` let an unrelated forward in the
  user's own config tear down our independent tunnel.
- Display picker no longer offers a free-form "add port" entry. Connecting to a
  display the host is not running can never succeed, so only discovered displays
  are offered; when none are found the user is told to start a session and retry.

### Security
- Dependency audit clean (`npm audit`: 0 vulnerabilities).
- The askpass bridge binds to 127.0.0.1 only, validates a per-session token, and
  caps inbound requests to guard against a local denial-of-service.
- The proxy WebSocket server binds to 127.0.0.1 only and validates its token with
  a constant-time comparison.
- Passwords continue to be passed to the proxy over stdin (never as process
  arguments) and stored only in the OS keychain through SecretStorage when the
  user opts in; in-memory secrets are cleared when the last session closes.
- SSH and proxy processes are spawned with argument arrays (no shell), so host
  aliases and paths cannot be used for command injection.
- Host-key checking defaults to accept-new (trust on first use); accepting a
  changed key is an explicit, documented opt-in.

## 0.2.0

### Added
- Saved Connections: create named connection profiles with host, port, username,
  and per-connection options. Edit, rename, duplicate, pin, and delete them from
  the Connections sidebar.
- Optional remembered passwords stored securely in the OS keychain through VS Code
  SecretStorage. Off by default and opt-in per connection.
- Streamlined login: saved connections connect with a single password prompt, or
  zero prompts when the password is remembered.
- Multiple simultaneous sessions, each in its own panel, with a status-bar session
  switcher and a Disconnect All command.
- Per-connection "require verified server certificate" option that enforces X509
  certificate verification and refuses anonymous TLS.
- Doctor now reports the Node.js runtime and whether it can perform anonymous TLS.
- Connections sidebar split into Saved and Recent sections, with a welcome view
  when empty and context actions (Connect, Edit, Rename, Duplicate, Delete, Pin,
  Forget Password, Save Recent as Connection, Remove Recent).
- Viewer toolbar improvements: buttons disabled until connected, accessible ARIA
  labels and roles, a live connection timer, and a fullscreen fallback that
  maximizes within the editor when the Fullscreen API is blocked.

### Fixed
- Switching away from a session and back no longer reports "connection lost";
  sessions are tracked independently and survive panel focus changes.
- Opening a new session no longer disconnects existing sessions.
- Redaction secrets are only cleared once the last session closes, so other live
  sessions keep their logs masked.

### Security
- All live sessions are torn down on deactivate, preventing orphaned proxy child
  processes.
- Passwords are passed to the proxy over stdin (never as process arguments) and
  remembered passwords live only in the OS keychain.

## 0.1.0

- Initial release: guided VNC viewer with VeNCrypt TLS/X509 and VNC password
  authentication, auth-terminating loopback proxy, Doctor diagnostics, recent
  connections, and a secure-by-default posture.
