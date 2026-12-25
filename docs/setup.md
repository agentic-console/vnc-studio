# Getting Started with Vnc Studio

Hi, and welcome! This short guide will help you open your first remote desktop.
No deep technical knowledge is needed - just follow along, one small step at a
time. If you can fill a simple form, you can do this.

A few friendly words first:
- Your SSH login is just the username and password for the remote Linux machine.
- The VNC password is the password of the desktop screen itself. It can be
  different from your SSH login - that is normal.
- A jump host (or bastion) is a gateway you pass through to reach a machine. You
  only deal with this if your team tells you to.

Take your time. You cannot break anything by exploring.

---

## Step 1 - Install the extension

- Open Visual Studio Code.
- Install the Vnc Studio extension (from the `.vsix` file your team shared, or
  from the Extensions view).

You can also install it from a terminal:

```
code --install-extension vnc-studio-1.0.0.vsix --force
```

> IMPORTANT: Vnc Studio needs Node.js on your machine.
> It uses Node.js to make the connection secure and encrypted, and it is NOT
> bundled inside the extension. Most developer machines already have it.

Verify what you have - open a terminal and run:

```
node --version
ssh -V
```

- If both print a version (for example `v20.11.0` and `OpenSSH_9.x`), you are all
  set - skip ahead.
- `node` is required for the secure connection.
- `ssh` is required for the SSH Connect method (it is built in on most systems).

If Node.js is missing, install it:

```
# Windows (PowerShell, using winget)
winget install OpenJS.NodeJS.LTS

# macOS (using Homebrew)
brew install node

# Linux (Debian / Ubuntu)
sudo apt-get update && sudo apt-get install -y nodejs npm
```

Then reopen VS Code and check again with `node --version`.

- If Node is installed but Vnc Studio still cannot find it, ask your team to set
  the full path in the setting `vncStudio.nodePath`.

> TIP: After installing, run "Vnc Studio: Doctor (Diagnostics)" from the Command
> Palette (Ctrl+Shift+P). It confirms Node is found and that you are ready to
> connect.

---

## Step 2 - Find the icon and open the panel

- Look at the tall icon bar on the far left of VS Code.
- Click the Vnc Studio icon.
- A panel slides open. This is your home base for every connection.

If you can see the panel, the extension is working. You are ready.

---

## Step 3 - Do you already have an SSH config?

Good news: if your computer already has an SSH config file, Vnc Studio reads it
for you automatically.

- Look in the panel under the SSH Connect section.
- If your machines already appear there (for example `lab-ws-01`), you are set -
  jump to Step 5 and just click one.
- If nothing appears, no problem - you will add a machine in Step 4.

You do not have to edit any file by hand. Vnc Studio gives you a friendly form
for everything.

---

## Step 4 - Add your machine (the friendly form)

Click the pencil button "Edit SSH Hosts". A form opens. Below is exactly what
each box looks like and what to type. Required boxes are marked. Everything else
is optional - leave it blank if you are unsure.

General

```
Host alias   [ lab-ws-01                   ]   (required - the name you click)
Group        [ Test-Lab                    ]   (optional - just a label)
```

Connection

```
Host name    [ 10.0.0.5                    ]   (the machine IP or name)
User         [ alice                       ]   (your SSH username)
Port         [ 22                          ]   (leave as 22 unless told)
```

Authentication - pick one at the top

```
( o ) SSH key            ( ) Password

If SSH key:
  Identity file [ ~/.ssh/id_ed25519         ]   (optional - or leave blank)

If Password:
  SSH password  [ ..........        ] [Show]    (your Linux login password)
```

VNC password (optional, but handy)

```
VNC password  [ ..........          ] [Show]    (the desktop's own password)
```

Save it once here and Vnc Studio remembers it safely, so you are not asked
every time.

Jump host - only if your team uses a gateway (optional)

```
   You  ->  [ Hop 1 ]  ->  Target

   Click "Add hop" for each gateway, then fill:
   User [ jumpuser ]  Host [ bastion.company.com ]  Port [ 22 ]  Password [ .... ]
```

When you are done, click Save. Vnc Studio saves your settings for you and even
keeps a backup first, so your existing setup stays safe.

---

## Step 5 - Connect and answer the prompts

Click your machine (for example `lab-ws-01`) under SSH Connect. Vnc Studio now
does the hard work. It may ask you a couple of quick questions - only the ones it
truly needs. Anything you saved earlier is skipped.

You might see these, in order:

```
1) SSH password?         ->  type your login password, press Enter
                             (skipped if you saved it)

2) Jump host password?   ->  type the gateway password, press Enter
                             (only if you use a gateway, skipped if saved)

3) Which VNC display?     ->  a small list appears, for example:
                                :1   (port 5901)
                                :95  (port 5995)
                                Create a new VNC display
                             pick one, or create a new desktop
                             (auto-picked if only one exists)

4) VNC password?          ->  type the desktop password, press Enter
                             (skipped if you saved it)
```

That is the whole conversation. In most day-to-day use, you will not be asked
anything at all - it just opens.

The remote desktop then opens right inside a VS Code tab. You can move the mouse
and type as if you were sitting in front of that machine.

---

## Other ways to connect (optional)

Most people only need Step 4 and 5 above. These extra methods are here for
special cases - feel free to skip them.

Add a machine directly (no SSH)

Use this if you can reach the machine straight away. Click "Add Connection" and
fill:

```
Host          [ 10.0.0.5        ]   (machine IP or name)
Port          [ 5900            ]   (the VNC port)
Label         [ Lab Desktop 07  ]   (a friendly name)
VNC password  [ ..........      ]   (optional - tick Remember to save)
```

Save it, and it lives under Saved Connections for one-click use later.

Quick one-time connect

Use this for a fast test you do not want to save. Click "Connect (Ad-hoc)" and it
asks for Host, Port, and VNC password - one after another. Nothing is saved.

SSH Tunnels (advanced)

Only for people who already use a fixed LocalForward in their SSH config. Open the
SSH Tunnels section and click the host - Vnc Studio opens the tunnel for you.

---

## Inside the remote desktop

When the desktop opens, a small toolbar sits along the top. Here is what you can
do:

- View only - watch without sending your mouse and keyboard. Click again to take
  control.
- Scaling - Fit is the easiest (it shrinks the screen to fit your tab). Other
  options: Resize remote, Actual size.
- Fullscreen - fills your whole monitor. Press Esc to leave.
- Ctrl+Alt+Del - handy for login and lock screens.
- Send clipboard - push your copied text to the remote machine.
- Screenshot - save a picture of the desktop for a ticket or note.
- Status pill (middle) - shows Connected, the desktop name, speed, and a timer.
- Reconnect / Disconnect (right) - refresh the link, or end the session cleanly.

Copy and paste works both ways, so moving text between your machine and the
remote is easy.

---

## Your everyday routine

Once set up, connecting is a breeze:

- Open VS Code and click the Vnc Studio icon.
- Click your machine under SSH Connect or Saved Connections.
- Type a password only if it asks.
- Do your work, then click Disconnect when finished.

---

## If something does not work

Do not worry - here are the common ones in plain language.

- The desktop does not open, and it mentions no VNC server. The remote desktop
  probably is not running yet. Reconnect and choose "Create a new VNC display",
  or ask your team to start it.
- It gets stuck for a while, then times out. A gateway may be slow or waiting for
  a password. Open "Edit SSH Hosts", save the jump-host password, and try again.
- It keeps asking for a password you already saved. The password may be on the
  wrong field. In "Edit SSH Hosts", make sure the machine password and the
  gateway password are each on their own row, then Save.
- It says a port is already in use. Another session is using it. Choose "Use a
  Free Port" when offered.
- The picture feels slow. Set Scaling to Fit and close any other heavy sessions -
  usually it is just the network.
- Still stuck? Run "Vnc Studio: Doctor (Diagnostics)" and open "Show Logs". These
  give a clear picture of what happened.

---

## When you ask for help

Share these few details and support can help you fast:

- The machine name or IP (for example `lab-ws-01`).
- How you connected (SSH Connect, Saved Connection, Ad-hoc, or Tunnel).
- The exact message you saw on screen.
- Whether you go through a gateway.
- Roughly when it happened.

You are all set. Welcome aboard, and enjoy your remote desktops.
