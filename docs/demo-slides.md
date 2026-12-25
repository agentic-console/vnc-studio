# Vnc Studio - Customer Demo Deck

*Speaker-ready slide content. Each "Slide" is one page. Presenter notes are in
italics under the content. Professional showcase tone, no emojis.*

---

## Slide 1 - Title

# Vnc Studio
### Secure Remote Desktops, Right Inside VS Code

Your desktop. Their machine. One click. Zero exposed ports.

*Presenter: Open strong. "Today I'll show you how your team can reach any remote
Linux desktop securely, without leaving the editor they already use - and without
a single hand-written SSH tunnel."*

---

## Slide 2 - The Problem Today

**Remote desktop access is slower and riskier than it should be.**

- Engineers juggle three tools: a VNC viewer, a terminal for SSH tunnels, and an
  editor for the SSH config file.
- Multi-hop jump and bastion chains are typed by hand and easy to get wrong.
- Passwords end up in scripts, notes, and shell history.
- When a connection fails, the error is a cryptic one-liner.

*Presenter: These are the daily frustrations. Everyone in the room has hit at
least one of them.*

---

## Slide 3 - The Solution

**Vnc Studio brings the whole workflow into VS Code.**

- Pick a host, click connect - the tunnel, jump hosts, and display discovery are
  automatic.
- The live desktop opens as a tab you can view and control.
- Credentials live only in the OS keychain.
- Clear, actionable diagnostics when something is off.

One extension. One file to install. Secure by default.

*Presenter: This is the before-and-after moment - collapse three tools into one.*

---

## Slide 4 - Product at a Glance

- Embedded viewer (noVNC) inside a VS Code tab
- SSH Connect with automatic VNC display discovery
- Multi-hop ProxyJump support - key and password bastions
- Guided host editor - no manual config editing
- Encryption preferred by default (VeNCrypt / TLS / X509)
- Doctor diagnostics and redacted logs
- Multiple simultaneous sessions

*Presenter: A quick inventory. We will go deeper on each.*

---

## Slide 5 - Architecture (Why It Is Secure)

**An auth-terminating proxy keeps credentials off the browser layer.**

1. The viewer connects to a token-protected loopback WebSocket.
2. The proxy opens the TCP connection to the remote VNC server.
3. The proxy performs the full RFB handshake - including TLS and authentication.
4. The viewer receives a clean, already-authenticated stream.

Credentials and TLS never leave the extension host.

*Presenter: This is the architectural differentiator. Security teams love this
slide.*

---

## Slide 6 - Technology Stack

| Layer | Technology |
| --- | --- |
| Extension | TypeScript, VS Code API 1.90+ |
| Rendering | noVNC in a sandboxed webview |
| Transport bridge | Loopback WebSocket proxy |
| Encryption engine | System Node.js (OpenSSL) |
| SSH transport | Your system OpenSSH client |
| Secret storage | OS keychain via VS Code SecretStorage |

Bundled and self-contained - one .vsix, nothing to compile.

*Presenter: Note we reuse the customer's own OpenSSH - we do not reinvent SSH.*

---

## Slide 7 - Requirements

**Minimal, standard, cross-platform.**

- VS Code 1.90 or newer
- Node.js LTS on PATH (for encrypted sessions)
- System OpenSSH client
- Client OS: Windows, macOS, or Linux
- Remote: any host with a VNC server (RHEL 7 and RHEL 9 verified)

Nothing hardcoded - the same file runs unchanged on any machine.

*Presenter: Emphasize "no servers to stand up on our side."*

---

## Slide 8 - Installation in Under a Minute

**One file. Fully offline.**

- From VS Code: Extensions view, "..." menu, Install from VSIX, select the file.
- Or command line: `code --install-extension vnc-studio-1.0.0.vsix --force`
- Reload VS Code.
- Run Vnc Studio: Doctor to confirm readiness.

*Presenter: This is where you can do a live install if the room is technical.*

---

## Slide 9 - The Core Workflow

**Choose. Connect. Work. Disconnect.**

1. Open the Vnc Studio panel from the Activity Bar.
2. Select your host under SSH Connect.
3. Vnc Studio tunnels, discovers the display, and prompts only if needed.
4. The desktop opens in a tab - work as if local.
5. Disconnect; everything is torn down cleanly.

*Presenter: This is the heartbeat of the product. Keep it simple.*

---

## Slide 10 - Live Demo: First Connection

**Demo checklist (do this live):**

- Show the sidebar and the grouped host list.
- Click a host; show the automatic discovery in the output channel.
- The desktop appears. Move the mouse, open an app.

*Presenter: Narrate what is NOT happening - "notice I never typed an ssh command,
never opened a terminal, never edited a config file."*

---

## Slide 11 - The Sidebar

**One unified control center.**

- Saved Connections - named, reusable profiles.
- Recent - one-click reconnect (no secrets stored).
- SSH Connect - discover-and-connect hosts.
- SSH Tunnels - fixed-forward hosts.
- Hosts grouped: Pinned, your labels, Network, Hosts, Others.
- Search box, status per row, hop-count and password badges.

*Presenter: Point out how a large fleet stays organized and scannable.*

---

## Slide 12 - The Viewer Toolbar

**Everything you need, one click away.**

- View only - watch safely without sending input.
- Scaling - Fit, Resize remote, or Actual size.
- Fullscreen and Expand - work as if the desktop were local.
- Ctrl+Alt+Del - for login and lock screens.
- Clipboard sync - two-way, automatic or on demand.
- Screenshot - capture evidence instantly.
- Live status pill - state, desktop name, latency, timer.
- Reconnect and Disconnect - clean session control.

*Presenter: Demo the scaling dropdown and fullscreen live - they always land well.*

---

## Slide 13 - Guided Host Editor

**No more editing SSH config by hand.**

- Visual form for alias, host, user, port, identity, and passwords.
- A jump-chain builder shows You to Hop 1 to Hop 2 to Target.
- Port forwarding and any advanced directive, with inline hints.
- Saving is surgical: untouched directives are preserved, a backup is written.
- Every value is validated - no accidental config injection.

*Presenter: Open Edit Host live and add a host in 20 seconds.*

---

## Slide 14 - SSH Connectivity That Just Works

**We drive your real OpenSSH - keys, agent, known_hosts, ProxyJump.**

- Keys and agent first; password only if needed.
- Stored passwords answered unattended via a loopback askpass bridge.
- Works through both key-based and password-based jump hosts.
- Accurate failure diagnosis: forwarding disallowed vs. port refused vs. VNC
  server not running.

*Presenter: This is the reliability story - highlight the password jump-host
capability, a common enterprise blocker we solved.*

---

## Slide 15 - Security by Default

**Hardened from the ground up.**

- Passwords only in the OS keychain - never in files, arguments, or environment.
- Encryption (VeNCrypt TLS / X509) preferred automatically.
- Insecure modes require explicit opt-in plus a modal warning.
- Host-key checking defaults to trust-on-first-use, rejects changed keys.
- Forwarded ports bound to 127.0.0.1 only.
- Injection-safe process spawning; strict webview CSP.

No OWASP Top-10 issues found; npm audit clean.

*Presenter: Slow down here for CISO and security stakeholders.*

---

## Slide 16 - Diagnostics and Reliability

**Fewer support tickets, faster answers.**

- Doctor: Node runtime, reachability, latency, protocol, and offered security
  types.
- Show Logs: a dedicated channel with secret redaction.
- Automatic reconnect with backoff; optional idle disconnect.
- Clear, human error messages instead of generic failures.

*Presenter: Frame this as lower total cost of ownership.*

---

## Slide 17 - Multiple Sessions and Productivity

**Run many desktops at once, switch instantly.**

- Each session is its own tab.
- Switch from the status bar without losing connections.
- Pin frequent hosts; reconnect recents in one click.
- Two-way clipboard, screenshots, view-only for pairing and demos.

*Presenter: This is the power-user slide - great for support and QA teams.*

---

## Slide 18 - Who It Is For

- Engineering teams managing remote Linux workstations.
- Test and QA labs with fleets of machines behind bastions.
- Support desks that need fast, safe, auditable access.
- Regulated environments that require encryption and no local secrets.

*Presenter: Tie the persona in the room to one of these.*

---

## Slide 19 - Deployment and Rollout

**Simple to distribute, easy to govern.**

- Share one .vsix by email, drive, artifact store, or USB.
- Installs fully offline; upgrade in place with --force.
- Machine-scoped, restricted settings for executables in untrusted workspaces.
- No backend to operate - it uses each user's own SSH and Node.

*Presenter: Address IT and procurement concerns about rollout and control.*

---

## Slide 20 - Competitive Differentiators

- In-editor - no context switching.
- Auth-terminating proxy - credentials never touch the browser layer.
- Real OpenSSH reuse - your keys and bastions, unchanged.
- Password jump-host support - works where naive tunnels stall.
- Guided, validated config editor - safe for non-experts.
- Secure by default - encryption preferred, secrets in the keychain.

*Presenter: This is your "why us" slide. Land two or three points hardest.*

---

## Slide 21 - Roadmap

**Where we are going next.**

- Server-side session management on remote Linux hosts over SSH.
- End-to-end automation packs and agent-assisted workflows.
- Session recording.

*Presenter: Show momentum and vision without over-promising.*

---

## Slide 22 - Value Summary

**Faster. Safer. Simpler.**

- Faster: one click instead of three tools and manual tunnels.
- Safer: keychain-only secrets, encryption by default, hardened design.
- Simpler: guided host editor, clear diagnostics, no backend to run.

One extension. Any device. Secure by default.

*Presenter: Recap the three pillars before the ask.*

---

## Slide 23 - Call to Action

**Let's get your team connected.**

- Start a pilot with one team this week.
- We provide the .vsix, the install guide, and onboarding.
- Success criteria: first secure connection in under 10 minutes.

**Thank you. Questions?**

*Presenter: End with a concrete next step and a clear ask.*

---

## Appendix A - Demo Script (Detailed)

1. Install the .vsix (or show it pre-installed).
2. Run Vnc Studio: Doctor - point out the green checks.
3. Open the sidebar; show grouped hosts and search.
4. Open Edit SSH Hosts; add a host with a jump chain live.
5. Click SSH Connect; narrate automatic discovery.
6. In-session: toggle View only, change scaling, go fullscreen, take a
   screenshot, sync clipboard.
7. Disconnect; show the clean teardown.
8. Optional: break something (wrong display) to show the precise error message.

---

## Appendix B - Objection Handling

| Objection | Response |
| --- | --- |
| "We already use a VNC client." | Vnc Studio removes the separate tunnel and config steps and keeps secrets in the keychain - it complements or replaces the client with far less friction. |
| "Is it secure enough for us?" | Auth-terminating proxy, keychain-only secrets, encryption by default, loopback-only ports, no OWASP Top-10 issues. |
| "We use password bastions." | Fully supported - Vnc Studio detects the handshake stall and supplies the jump-host password securely. |
| "Rollout will be hard." | One offline .vsix, no backend, uses each user's own SSH and Node. |
| "What about audit and logging?" | Dedicated log channel with secret redaction and clear, human-readable diagnostics. |

---

## Appendix C - One-Line Positioning Statements

- "Remote desktop, done the modern way - inside VS Code."
- "Your keys. Your bastions. Zero exposed ports."
- "Three tools collapsed into one click."
- "Secure by default, simple by design."
