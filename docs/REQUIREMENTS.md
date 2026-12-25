# Vnc Studio - Requirements

This document captures the functional and non-functional requirements for the
Vnc Studio extension. It is the reference for future development: each requirement
has a stable ID so code, tests, and reviews can trace back to it.

- Status: living document. Update it in the same change that alters behaviour.
- Companion docs: [architecture.puml](architecture.puml) (structure and flows),
  [../README.md](../README.md) (user-facing overview),
  [../CHANGELOG.md](../CHANGELOG.md) (release history).

## 1. Purpose and scope

Vnc Studio is a Visual Studio Code extension that lets a developer view and control
remote desktops (VNC / RFB) from inside the editor, with strong default security
and the ability to reach hosts through an existing SSH configuration, including
multi-hop ProxyJump chains.

In scope:

- Embedded VNC viewer (noVNC) running in a sandboxed webview.
- Ad-hoc and saved connections, with optional remembered passwords.
- SSH Connect: discover and reach a VNC session on a remote host over SSH.
- An auth-terminating proxy that handles TLS and RFB authentication off the
  webview.
- Diagnostics and clear, actionable error reporting.

Out of scope (current): server-side VNC session creation/management, session
recording, and non-RFB remote protocols. See section 9.

## 2. Personas

- P1 Developer: connects to a lab or build host's desktop to run GUI tooling.
- P2 Operator: manages several hosts and needs reliable reconnect and status.
- P3 Security reviewer: must verify credential handling and network exposure.
- P4 Future maintainer: extends the extension and relies on this document.

## 3. Definitions

- RFB: Remote Framebuffer protocol used by VNC.
- VeNCrypt: VNC security extension that adds TLS / X509.
- LocalForward / `-L`: an SSH tunnel binding a local port to a remote target.
- ProxyJump: SSH feature that chains connections through bastion hosts.
- Askpass: OpenSSH's `SSH_ASKPASS` mechanism for prompting without a terminal.
- Display: a VNC server instance numbered `:N`, served on TCP port `5900 + N`.

## 4. Functional requirements

### 4.1 Viewer (FR-V)

- FR-V1 The extension shall render a live remote desktop in a VS Code webview
  panel using noVNC.
- FR-V2 Each session shall open in its own panel and run independently; focus
  changes between panels shall not drop or disturb other sessions.
- FR-V3 The viewer shall support view-only mode, scaling/fit, fullscreen with an
  in-editor fallback, clipboard synchronisation, screenshots, and Ctrl+Alt+Del.
- FR-V4 Toolbar controls shall be disabled until a session is connected and shall
  expose accessible labels/roles and a live connection timer.
- FR-V5 The viewer webview shall never receive raw credentials or perform
  authentication itself (see FR-S1).

### 4.2 Connections and profiles (FR-C)

- FR-C1 The extension shall support ad-hoc connections by host and port.
- FR-C2 The extension shall support named, saved connection profiles with
  create, edit, rename, duplicate, pin, and delete operations.
- FR-C3 Saved connections shall connect with a single password prompt, or none
  when the password is remembered (FR-S5).
- FR-C4 The extension shall maintain a Recent list that stores no secrets.
- FR-C5 The extension shall support multiple simultaneous sessions with a status
  bar switcher and a Disconnect All command.
- FR-C6 Connection inputs (host, port, profile name) shall be validated before
  use; invalid input shall be rejected with a clear message.

### 4.3 SSH Connect (FR-SSH)

- FR-SSH1 The extension shall list connectable hosts from the user's SSH config
  and let the user connect to a host's VNC session in one action.
- FR-SSH2 Connections shall use the system `ssh` client so that keys, agents,
  `known_hosts`, and ProxyJump bastions behave exactly as on the command line.
  The extension shall not re-implement the SSH transport.
- FR-SSH3 The extension shall discover the running VNC displays on the host and
  offer them for selection. The forwarded port shall always be derived as
  `5900 + display`.
- FR-SSH4 Discovery shall be privacy-scoped: it shall report only the hostname,
  OS, and the user's own VNC sessions, and shall not scan listening ports.
- FR-SSH5 When no display is found, the extension shall advise the user to start
  a session and retry, and shall not offer to connect to a non-running display.
- FR-SSH6 Authentication shall be key-first: key/agent authentication is tried
  first, and a password prompt is used only when the key is genuinely rejected.
- FR-SSH7 When a password or passphrase is required, prompts shall be answered
  through the VS Code UI via a loopback askpass bridge (FR-S6).
- FR-SSH8 Open SSH Terminal shall start a plain `ssh <alias>` login shell in an
  integrated terminal, with no display prompt and no viewer.
- FR-SSH9 If automatic authentication fails, the extension shall open an SSH
  terminal so the user can sign in manually and shall advise retrying.
- FR-SSH10 Each host shall show live status: idle, connecting, connected,
  reconnecting, or interrupted, with Disconnect and Reconnect actions.
- FR-SSH11 Each host shall get a unique local forward port; hosts sharing the
  same configured port shall still connect concurrently without collision.

### 4.4 Tunnel diagnostics (FR-D)

- FR-D1 After the local forward listener is up, the extension shall actively
  probe the forwarded channel (read the VNC banner through the tunnel) before
  declaring the tunnel usable.
- FR-D2 The extension shall translate SSH forwarding failures into accurate,
  distinct messages: forwarding administratively prohibited (a host has
  `AllowTcpForwarding` disabled) versus the remote VNC port refusing the forward.
- FR-D3 A diagnosed forwarding failure shall be treated as non-retryable and
  shall not trigger the automatic reconnect loop.
- FR-D4 When the tunnel is healthy but no VNC server answers, the message shall
  indicate the remote vncserver is likely stopped on that display, and shall be
  non-retryable.
- FR-D5 A local forward port already in use shall be reported by name, offering
  the user a choice to edit the SSH config or proceed once on a free port; the
  extension shall not silently move the port.

### 4.5 Security and authentication (FR-S)

- FR-S1 All RFB authentication (VNC DES and VeNCrypt TLS/X509) shall be performed
  in the extension host / proxy, never in the webview.
- FR-S2 Encryption (VeNCrypt TLS/X509) shall be preferred automatically when the
  server offers it.
- FR-S3 Connecting without authentication or encryption shall require both
  enabling `vncStudio.allowInsecure` and confirming a modal warning, per session.
- FR-S4 A per-connection "require verified server certificate" option shall
  enforce X509 verification and refuse anonymous TLS.
- FR-S5 Remembered passwords shall be stored only in the OS keychain via VS Code
  SecretStorage, never in settings, globalState, logs, or the packaged artifact,
  and only when the user opts in.
- FR-S6 The askpass bridge shall bind to loopback only, authenticate each request
  with a per-session token, bound the size of inbound requests, and never write
  secrets to disk.
- FR-S7 SSH host-key checking shall default to accept-new (trust on first use);
  accepting a changed key shall be an explicit, documented opt-in.
- FR-S8 Passwords shall be passed to the proxy child process over stdin, never as
  process arguments.
- FR-S9 Logs shall redact registered secrets and common credential patterns;
  secrets shall be cleared from memory when the last session closes.

### 4.6 Diagnostics and lifecycle (FR-L)

- FR-L1 A Doctor command shall report the Node.js runtime, anonymous-TLS
  capability, reachability, latency, RFB version, and offered security types.
- FR-L2 The extension shall provide a log output channel for the viewer, SSH, and
  proxy, governed by FR-S9.
- FR-L3 Automatic reconnect with exponential backoff shall be supported and
  bounded by a configurable maximum attempt count; an optional idle disconnect
  shall be supported.
- FR-L4 On deactivate, all live sessions, tunnels, and proxy child processes
  shall be torn down so nothing is left running.

## 5. Non-functional requirements

### 5.1 Security (NFR-SEC)

- NFR-SEC1 The product shall have no known OWASP Top 10 class vulnerabilities;
  spawns shall use argument arrays (no shell) so aliases and paths cannot be used
  for command injection.
- NFR-SEC2 All locally bound listeners (proxy WebSocket, askpass bridge) shall
  bind 127.0.0.1 only and validate a per-session token; token comparison shall be
  constant-time where it guards access.
- NFR-SEC3 The webview shall enforce a strict Content-Security-Policy:
  `default-src 'none'`, nonce-based `script-src` (no `unsafe-inline`/`unsafe-eval`
  for scripts), and `connect-src` limited to loopback WebSocket origins.
- NFR-SEC4 Production dependencies shall pass `npm audit` with no high or critical
  findings before release.
- NFR-SEC5 Forwarded VNC ports shall be bound on loopback only and never exposed
  to other hosts on the network.
- NFR-SEC6 Settings that name an executable or config path the extension spawns
  or reads (`vncStudio.sshPath`, `vncStudio.nodePath`, `vncStudio.sshConfigPath`) shall be
  `machine`-scoped and declared as restricted configurations for untrusted
  workspaces, so a workspace cannot redirect them to arbitrary programs.

### 5.2 Privacy (NFR-PRIV)

- NFR-PRIV1 Remote discovery shall expose only the hostname, OS, and the user's
  own VNC sessions; it shall not enumerate ports or other users' processes.

### 5.3 Reliability (NFR-REL)

- NFR-REL1 A tunnel that authenticates but cannot forward shall fail fast with an
  accurate message rather than hanging or looping (see FR-D1..FR-D4).
- NFR-REL2 Transient local port conflicts shall be retried automatically on a
  fresh free port at most once before surfacing an error.

### 5.4 Performance (NFR-PERF)

- NFR-PERF1 Connection attempts shall honour configurable timeouts and shall not
  block the extension host UI thread.
- NFR-PERF2 The proxy shall stream RFB traffic bidirectionally without buffering
  whole frames beyond protocol needs.

### 5.5 Compatibility (NFR-COMP)

- NFR-COMP1 The extension shall run on Windows, macOS, and Linux hosts that have
  a system OpenSSH client and a Node.js runtime available for the proxy child.
- NFR-COMP2 The SSH integration shall not assume `SSH_ASKPASS` is honoured by the
  platform `ssh`; it shall fall back to an interactive terminal when needed.
- NFR-COMP3 Legacy remote operating systems (for example RHEL/CentOS 7) shall be
  usable, with a one-time informational notice rather than a hard failure.

### 5.6 Maintainability (NFR-MAINT)

- NFR-MAINT1 Protocol, auth, error-mapping, and parsing logic shall be free of
  `vscode` imports so it can be unit tested in plain Node.
- NFR-MAINT2 Unit tests shall cover RFB/DES auth, VeNCrypt selection, SSH config
  parsing, SSH error and forward-error mapping, discovery parsing, redaction, and
  input validation. The suite shall pass before every release.
- NFR-MAINT3 User-facing text shall not name a specific third-party VNC product.
- NFR-MAINT4 The codebase and docs shall avoid emoji.

## 6. Constraints and assumptions

- C1 The webview cannot open raw TCP sockets or terminate TLS; an auth-terminating
  proxy in the extension host is required.
- C2 Electron's bundled TLS may lack the anonymous ciphers some VeNCrypt modes
  need, so the proxy runs under the system Node.js runtime.
- C3 OpenSSH binds the local `-L` listener at authentication time, before any
  forwarded channel opens; readiness of the local port alone does not prove the
  forward works (drives FR-D1).
- C4 `ClearAllForwardings` and `ExitOnForwardFailure` must not be combined with an
  explicit command-line `-L`: the former clears our own forward, and the latter
  lets unrelated config forwards tear down our tunnel.
- C5 The user's SSH config is authoritative for host names, jump chains, and
  identities; the extension reads it rather than duplicating its settings.

## 7. Configuration surface

Settings (prefix `vncStudio.`): `defaultPort`, `connectTimeoutMs`,
`viewOnlyByDefault`, `autoReconnect`, `maxReconnectAttempts`,
`idleDisconnectMinutes`, `allowInsecure`, `tlsRejectUnauthorized`,
`sshInteractiveAuth`, `sshStrictHostKey`, `sshConfigPath`, `sshPath`,
`sshConnectTimeoutMs`, `sshVerbose`.

Commands (prefix `Vnc Studio:`): Connect (Ad-hoc), Quick Connect, Add/Edit/Rename/
Duplicate/Delete Connection, Pin/Unpin, Forget Saved Password, Connect to Recent,
SSH Connect, Open SSH Terminal, SSH Disconnect, SSH Reconnect, Disconnect /
Disconnect All / Switch Session, Doctor, Show Logs, Clear Recent Connections.

## 8. Traceability (requirement -> primary source)

- FR-V*, FR-C* -> `src/connection/connectionManager.ts`,
  `src/viewer/viewerPanel.ts`, `src/connection/profileStore.ts`,
  `src/connection/connectionDialogs.ts`, `src/connection/validation.ts`.
- FR-SSH* -> `src/connection/connectionManager.ts`, `src/ssh/sshConfig.ts`,
  `src/ssh/vncDiscovery.ts`, `src/sidebar/sidebarView.ts`,
  `src/ssh/sshConfigEditorPanel.ts`, `src/ssh/askpassServer.ts`,
  `src/ssh/askpass.ts`.
- FR-D* -> `src/ssh/tunnelManager.ts`, `src/ssh/sshErrors.ts`.
- FR-S*, NFR-SEC* -> `src/ssh/askpassServer.ts`, `src/ssh/sshSecretStore.ts`,
  `src/proxy/vncProxy.ts`, `src/viewer/viewerPanel.ts`,
  `src/connection/profileStore.ts`, `src/log/logger.ts`, `src/proxy/auth/*`.
- FR-L* -> `src/connection/connectionManager.ts`, `src/diagnostics/doctor.ts`,
  `src/extension.ts`.

## 9. Out of scope (future roadmap)

- Server-side VNC session creation and management on remote Linux hosts.
- Session recording and playback.
- End-to-end automation packs and agent-assisted workflows.

## 10. Change control

Any change to behaviour shall update the affected requirement here, the
[CHANGELOG.md](../CHANGELOG.md), and the relevant tests in the same pull request.
New behaviour shall be added as a new requirement ID rather than silently
broadening an existing one.
