# VNC Studio

**Your remote desktop. Inside your editor.**

![VNC Studio showing a remote Linux desktop in a VS Code tab, with saved SSH hosts in the sidebar](assets/marketplace/hero.png)

You already live in VS Code. Your remote machines should live there too.

VNC Studio puts a full remote desktop in an editor tab. Pick a host from your SSH config, click once, and you are looking at its screen. No tunnel commands. No port numbers. No second app.

See it in motion at [agentic-console.github.io/vnc-studio](https://agentic-console.github.io/vnc-studio/).

## Three things it does well

**It connects in one click.** VNC Studio reads your SSH config, signs in through your jump hosts, finds the VNC display that is running, opens the tunnel, and connects. If no display is running, it offers to start one.

**It keeps your passwords where they belong.** In your operating system's keychain. Never in settings, never in a file, never in a log.

**It gets out of your way.** One shortcut and the remote desktop takes the whole screen. The same shortcut brings your editor back.

## Full screen that means full screen

![The remote desktop covering the whole display, with a small control bar at the top](assets/marketplace/full-screen.png)

Press `Ctrl+Alt+Enter` (`Ctrl+Cmd+F` on macOS). The viewer leaves the editor, takes its own window, and covers the display. Not the editor area. The display.

Move the pointer to the top edge and a small bar appears: which session you are in, exit, disconnect. Then it slides away. `Esc` is not taken from you, so vim and your terminal keep working on the remote side.

## One more thing

![Animation: connect, go full screen, then move the full screen desktop to a second display](assets/marketplace/displays.gif)

Two displays? Keep your code on one and the remote desktop on the other.

On Windows, `Ctrl+Alt+Right` and `Ctrl+Alt+Left` move the full screen viewer to the next or previous display. The session stays connected while it moves.

On macOS and Linux this shortcut is not available yet. VNC Studio tells you the system shortcut to use instead.

*The images on this page are illustrations rendered from the extension's own interface styles. The hosts, users and desktop shown are fictional.*

## Get started

1. Install VNC Studio and open it from the Activity Bar.
2. Your SSH hosts are already listed. Click one. Or press **+** to add a host with the built-in form.
3. Enter the VNC password when asked. Choose to remember it and you will not be asked again.

No SSH config? Use **Add Connection** and type a host and port to connect to a VNC server directly.

## What you need

| | |
| --- | --- |
| VS Code | 1.100 or newer, on the desktop |
| On your machine | The OpenSSH client (`ssh`), for SSH hosts. It ships with Windows 10 and later, macOS and Linux. |
| On the remote machine | A VNC server such as TigerVNC. For SSH Connect, an SSH login as well. |
| Node.js | Only for servers that use anonymous TLS (VeNCrypt). Everything else uses the runtime built into VS Code. |

VNC Studio runs on your local machine. In a Remote-SSH, WSL or Dev Container window it still runs locally and connects from there.

## Shortcuts

| Action | Windows and Linux | macOS |
| --- | --- | --- |
| Enter or exit full screen | `Ctrl+Alt+Enter` | `Ctrl+Cmd+F` |
| Move to the next display | `Ctrl+Alt+Right` (Windows) | not available yet |
| Move to the previous display | `Ctrl+Alt+Left` (Windows) | not available yet |

These three shortcuts are handled by VNC Studio and are not sent to the remote desktop. Every other key is. If the remote needs them, turn off `vncStudio.viewer.localShortcuts`; the commands remain in the Command Palette.

If a thin VS Code title strip stays at the top in full screen, VNC Studio offers to hide it. That changes the VS Code setting `window.customTitleBarVisibility` to `windowed`, which also hides the title bar when VS Code itself is full screen.

## Everything else

- **SSH Connect.** Uses your own `ssh`, keys, agent, `known_hosts` and `ProxyJump` chains. Tries keys first and asks for a password only when it must.
- **Display discovery.** Lists the VNC displays running on the host, or creates a new one.
- **Saved connections.** Name, pin, edit, duplicate and delete. Recent connections are kept without secrets.
- **A visual SSH host editor.** Add and edit hosts, jump chains and port forwards. Your config file is backed up before each save and directives the form does not show are left untouched.
- **Several sessions at once.** Each in its own tab. Switch from the status bar.
- **The tools you expect.** View-only mode, three scaling modes, clipboard in both directions, screenshots, Ctrl+Alt+Del, automatic reconnect, idle disconnect.
- **Doctor.** One command that tells you whether a host is reachable, which security types it offers, and what is wrong when it is not.

## How it keeps you safe

- **Encryption first.** TLS (VeNCrypt, X509) is chosen automatically when the server offers it. Connecting without authentication or encryption needs a setting and a confirmation.
- **Credentials never reach the viewer.** A local proxy does the VNC handshake. The viewer receives pixels, not passwords.
- **Nothing listens on your network.** The proxy and the SSH forward bind to `127.0.0.1`. Each session has its own random token.
- **Passwords live in the OS keychain** through VS Code SecretStorage, and only when you ask. Logs redact them.
- **No telemetry.** VNC Studio connects only to the hosts you choose.
- **Untrusted workspaces cannot redirect it.** The paths to `ssh`, Node.js and your SSH config are machine settings that a workspace cannot override.

The details are in the [reference](docs/REFERENCE.md). To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Cloud machines

A cloud VM is an SSH host like any other. Add it to your SSH config and VNC Studio treats it the same way. The VNC port never needs to be open to the internet.

A VM with a public address:

```
Host cloud-dev
  HostName 203.0.113.24
  User alex
  IdentityFile ~/.ssh/cloud-dev
```

A private VM reached through your provider's own tunnel uses `ProxyCommand` with the provider's CLI, which must be installed and signed in:

```
# AWS, through Session Manager
Host aws-dev
  HostName i-0123456789abcdef0
  User ec2-user
  ProxyCommand aws ssm start-session --target %h --document-name AWS-StartSSHSession --parameters portNumber=%p

# Google Cloud, through Identity-Aware Proxy
Host gcp-dev
  HostName dev-vm
  User alex
  ProxyCommand gcloud compute start-iap-tunnel %h %p --listen-on-stdin --zone us-central1-a
```

These follow the providers' documented SSH setups. They have not been tested with VNC Studio on every provider, so please open an issue if one does not work for you.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `vncStudio.viewer.localShortcuts` | `true` | Handle the full screen and display shortcuts locally |
| `vncStudio.viewOnlyByDefault` | `false` | Open sessions without sending input |
| `vncStudio.autoReconnect` | `true` | Reconnect when a session drops |
| `vncStudio.maxReconnectAttempts` | `5` | How many times to try |
| `vncStudio.idleDisconnectMinutes` | `0` | Disconnect after inactivity; 0 turns it off |
| `vncStudio.autoForwardClipboard` | `true` | Send your clipboard to the remote when the viewer gains focus |
| `vncStudio.showCtrlAltDel` | `false` | Show the Ctrl+Alt+Del button |
| `vncStudio.defaultPort` | `5900` | Port used when you do not give one |
| `vncStudio.connectTimeoutMs` | `15000` | Time allowed to reach the VNC server |
| `vncStudio.sshConnectTimeoutMs` | `45000` | Time allowed for the SSH tunnel, jump hosts included |
| `vncStudio.sshStrictHostKey` | `accept-new` | Trust new hosts on first use and reject changed keys |
| `vncStudio.sshInteractiveAuth` | `true` | Ask for an SSH password when keys are rejected |
| `vncStudio.sshVerbose` | `false` | Detailed SSH output for troubleshooting |
| `vncStudio.allowInsecure` | `false` | Permit servers with no authentication or encryption |
| `vncStudio.tlsRejectUnauthorized` | `false` | Reject certificates that cannot be verified; many VNC servers are self-signed |
| `vncStudio.sshPath`, `vncStudio.sshConfigPath`, `vncStudio.nodePath` | | Override the `ssh` program, the SSH config file, or the Node.js runtime |

## When something does not work

Run **VNC Studio: Doctor (Diagnostics)** and enter the host and port. It reports reachability, protocol version and the security types on offer. **VNC Studio: Show Logs** shows what happened, with secrets removed.

Questions and bug reports: [issues](https://github.com/agentic-console/vnc-studio/issues).

## Credits

VNC Studio is built on [noVNC](https://github.com/novnc/noVNC) (MPL-2.0) and [ws](https://github.com/websockets/ws) (MIT). See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

VNC Studio is an independent project. It is not affiliated with or endorsed by RealVNC, TigerVNC, noVNC or Microsoft.

Released under the [MIT License](LICENSE).
