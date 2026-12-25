// Unified VNC Studio sidebar rendered as a single WebviewView. It replaces the
// three former native tree views (Connections, SSH Connect, SSH Tunnels) with
// one grouped, filterable panel that matches the SSH host editor's styling.
//
// The view is presentation only: every action is carried out by executing the
// existing extension commands with a lightweight node-shaped argument
// ({ profile } / { entry } / { recent }), so no connection behaviour changes.
import * as crypto from "crypto";
import * as vscode from "vscode";
import { ProfileStore, RecentConnection } from "../connection/profileStore";
import { SshHostEntry, primaryForward } from "../ssh/sshConfig";
import { SshConnectStatus } from "../ssh/sshStatus";
import { TunnelStatus } from "../ssh/tunnelManager";
import {
  categorizeSshHosts,
  hostTarget,
  portDisplay,
  relativeTime,
} from "./sidebarModel";

export interface SidebarHooks {
  getSshConnectHosts(): SshHostEntry[];
  getTunnelHosts(): SshHostEntry[];
  getSshStatus(alias: string): SshConnectStatus;
  getTunnelStatus(alias: string): TunnelStatus;
  getPinnedSsh(): ReadonlySet<string>;
}

/** Data pushed to the webview. Never contains secrets - only a hasSecret flag. */
interface SidebarData {
  type: "data";
  profiles: {
    id: string;
    name: string;
    subtitle: string;
    meta: string;
    hasSecret: boolean;
    pinned: boolean;
  }[];
  recents: { key: string; title: string; subtitle: string; meta: string }[];
  sshGroups: {
    label: string;
    icon: string;
    count: number;
    hosts: { alias: string; subtitle: string; status: SshConnectStatus; pinned: boolean }[];
  }[];
  tunnels: { alias: string; subtitle: string; status: TunnelStatus }[];
  counts: { profiles: number; recents: number; sshConnect: number; tunnels: number };
}

type InboundMessage =
  | { type: "ready" }
  | { type: "connect"; target: string; id: string }
  | { type: "menu"; target: string; id: string }
  | { type: "run"; id: string };

/** Commands the empty states may start; the webview sends only the key. */
const EMPTY_STATE_COMMANDS = new Map([
  ["addConnection", "vncStudio.addConnection"],
  ["editSshConfig", "vncStudio.editSshConfig"],
]);

export class SidebarViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = "vncStudio.sidebar";

  private view: vscode.WebviewView | undefined;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly store: ProfileStore,
    private readonly hooks: SidebarHooks
  ) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "media")],
    };
    webviewView.webview.html = this.buildHtml(webviewView.webview);
    webviewView.webview.onDidReceiveMessage((msg: InboundMessage) => this.onMessage(msg));
    webviewView.onDidDispose(() => {
      if (this.view === webviewView) {
        this.view = undefined;
      }
    });
  }

  /** Re-sends the current data if the view is live. */
  refresh(): void {
    if (this.view) {
      void this.postData();
    }
  }

  // --- Message handling ---------------------------------------------------

  private async onMessage(msg: InboundMessage): Promise<void> {
    if (msg.type === "ready") {
      await this.postData();
      return;
    }
    if (msg.type === "connect") {
      await this.runConnect(msg.target, msg.id);
      return;
    }
    if (msg.type === "menu") {
      await this.showItemMenu(msg.target, msg.id);
      return;
    }
    if (msg.type === "run") {
      const command = EMPTY_STATE_COMMANDS.get(msg.id);
      if (command) {
        await vscode.commands.executeCommand(command);
      }
    }
  }

  private async runConnect(target: string, id: string): Promise<void> {
    switch (target) {
      case "profile": {
        const profile = this.store.getProfile(id);
        if (profile) {
          await vscode.commands.executeCommand("vncStudio.connectProfile", { profile });
        }
        return;
      }
      case "recent": {
        const recent = this.findRecent(id);
        if (recent) {
          await vscode.commands.executeCommand("vncStudio.connectRecent", { recent });
        }
        return;
      }
      case "sshConnect": {
        const entry = this.hooks.getSshConnectHosts().find((h) => h.alias === id);
        if (entry) {
          await vscode.commands.executeCommand("vncStudio.sshConnectHost", { entry });
        }
        return;
      }
      case "tunnel": {
        const entry = this.hooks.getTunnelHosts().find((h) => h.alias === id);
        if (entry) {
          await vscode.commands.executeCommand("vncStudio.connectSshHost", { entry });
        }
        return;
      }
    }
  }

  private async showItemMenu(target: string, id: string): Promise<void> {
    if (target === "profile") {
      const profile = this.store.getProfile(id);
      if (!profile) {
        return;
      }
      await this.runQuickPick(profile.name, [
        { label: "$(plug) Connect", cmd: "vncStudio.connectProfile", arg: { profile } },
        { label: "$(edit) Edit", cmd: "vncStudio.editConnection", arg: { profile } },
        { label: "$(pencil) Rename", cmd: "vncStudio.renameConnection", arg: { profile } },
        { label: "$(files) Duplicate", cmd: "vncStudio.duplicateConnection", arg: { profile } },
        {
          label: profile.pinned ? "$(pinned) Unpin" : "$(pin) Pin",
          cmd: "vncStudio.togglePin",
          arg: { profile },
        },
        { label: "$(key) Forget saved password", cmd: "vncStudio.forgetPassword", arg: { profile } },
        { label: "$(trash) Delete", cmd: "vncStudio.deleteConnection", arg: { profile } },
      ]);
      return;
    }
    if (target === "recent") {
      const recent = this.findRecent(id);
      if (!recent) {
        return;
      }
      await this.runQuickPick(`${recent.host}:${recent.port}`, [
        { label: "$(plug) Connect", cmd: "vncStudio.connectRecent", arg: { recent } },
        { label: "$(save) Save as connection", cmd: "vncStudio.saveRecentAsProfile", arg: { recent } },
        { label: "$(close) Remove from recents", cmd: "vncStudio.removeRecent", arg: { recent } },
      ]);
      return;
    }
    if (target === "sshConnect") {
      const entry = this.hooks.getSshConnectHosts().find((h) => h.alias === id);
      if (!entry) {
        return;
      }
      const pinned = this.hooks.getPinnedSsh().has(entry.alias);
      const status = this.hooks.getSshStatus(entry.alias);
      const items: QuickAction[] = [
        { label: "$(vm) Connect (VNC)", cmd: "vncStudio.sshConnectHost", arg: { entry } },
        { label: "$(terminal) Open SSH terminal", cmd: "vncStudio.sshConnectTerminal", arg: { entry } },
        {
          label: pinned ? "$(pinned) Unpin" : "$(pin) Pin",
          cmd: "vncStudio.togglePinSshHost",
          arg: { entry },
        },
      ];
      if (status === "connected" || status === "connecting" || status === "reconnecting") {
        items.push({ label: "$(debug-disconnect) Disconnect", cmd: "vncStudio.sshDisconnectHost", arg: { entry } });
      }
      if (status === "interrupted") {
        items.push({ label: "$(refresh) Reconnect", cmd: "vncStudio.sshReconnectHost", arg: { entry } });
      }
      items.push({ label: "$(key) Forget VNC password", cmd: "vncStudio.forgetSshVncPassword", arg: { entry } });
      items.push({ label: "$(edit) Edit this SSH host", cmd: "vncStudio.editSshConfig", arg: { entry } });
      await this.runQuickPick(entry.alias, items);
      return;
    }
    if (target === "tunnel") {
      const entry = this.hooks.getTunnelHosts().find((h) => h.alias === id);
      if (!entry) {
        return;
      }
      await this.runQuickPick(entry.alias, [
        { label: "$(vm) Connect", cmd: "vncStudio.connectSshHost", arg: { entry } },
        { label: "$(edit) Edit this SSH host", cmd: "vncStudio.editSshConfig", arg: { entry } },
        { label: "$(go-to-file) Open SSH config", cmd: "vncStudio.openSshConfig" },
      ]);
    }
  }

  private async runQuickPick(title: string, actions: QuickAction[]): Promise<void> {
    const pick = await vscode.window.showQuickPick(
      actions.map((a) => ({ label: a.label, action: a })),
      { title, ignoreFocusOut: true }
    );
    if (!pick) {
      return;
    }
    if (pick.action.arg !== undefined) {
      await vscode.commands.executeCommand(pick.action.cmd, pick.action.arg);
    } else {
      await vscode.commands.executeCommand(pick.action.cmd);
    }
  }

  private findRecent(key: string): RecentConnection | undefined {
    return this.store.listRecents().find((r) => `${r.host}::${r.port}` === key);
  }

  // --- Data feed ----------------------------------------------------------

  private async postData(): Promise<void> {
    if (!this.view) {
      return;
    }
    const now = Date.now();
    const profiles = this.store.listProfiles();
    const profileViews: SidebarData["profiles"] = [];
    for (const p of profiles) {
      const hasSecret = p.rememberPassword && (await this.store.getPassword(p.id)) !== undefined;
      const bits = [`${p.host} ${portDisplay(p.port)}`];
      if (p.username) {
        bits.push(p.username);
      }
      profileViews.push({
        id: p.id,
        name: p.name,
        subtitle: bits.join("  \u00b7  "),
        meta: relativeTime(p.lastUsed, now),
        hasSecret,
        pinned: p.pinned,
      });
    }

    const recents = this.store.listRecents();
    const recentViews = recents.map((r) => ({
      key: `${r.host}::${r.port}`,
      title: `${r.host}:${r.port}`,
      subtitle: r.username ?? "",
      meta: relativeTime(r.lastUsed, now),
    }));

    const sshConnectHosts = this.hooks.getSshConnectHosts();
    const pinned = this.hooks.getPinnedSsh();
    const groups = categorizeSshHosts(sshConnectHosts, pinned);
    const sshGroups = groups.map((g) => ({
      label: g.label,
      icon: g.icon,
      count: g.hosts.length,
      hosts: g.hosts.map((h) => ({
        alias: h.alias,
        subtitle: h.proxyJump ? `${hostTarget(h)}  (via jump)` : hostTarget(h),
        status: this.hooks.getSshStatus(h.alias),
        pinned: pinned.has(h.alias),
      })),
    }));

    const tunnelHostList = this.hooks.getTunnelHosts();
    const tunnels = tunnelHostList.map((h) => {
      const fwd = primaryForward(h);
      const subtitle = fwd
        ? `:${fwd.bindPort} \u2192 ${fwd.remoteHost}:${fwd.remotePort}`
        : "no forward";
      return { alias: h.alias, subtitle, status: this.hooks.getTunnelStatus(h.alias) };
    });

    const data: SidebarData = {
      type: "data",
      profiles: profileViews,
      recents: recentViews,
      sshGroups,
      tunnels,
      counts: {
        profiles: profileViews.length,
        recents: recentViews.length,
        sshConnect: sshConnectHosts.length,
        tunnels: tunnels.length,
      },
    };
    void this.view.webview.postMessage(data);
  }

  // --- HTML ---------------------------------------------------------------

  private buildHtml(webview: vscode.Webview): string {
    const nonce = makeNonce();
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource}`,
      `style-src 'nonce-${nonce}'`,
      `script-src 'nonce-${nonce}'`,
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style nonce="${nonce}">${STYLE}</style>
  <title>VNC Studio</title>
</head>
<body>
  <div class="filterbar">
    <span class="filter-ico" aria-hidden="true">${ICON.filter}</span>
    <input id="filter" type="text" placeholder="Filter connections" aria-label="Filter connections" />
  </div>
  <div id="root"></div>
  <script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>`;
  }
}

interface QuickAction {
  label: string;
  cmd: string;
  arg?: unknown;
}

function makeNonce(): string {
  return crypto.randomBytes(16).toString("hex");
}

const ICON = {
  filter: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2 3h12l-4.5 5.5V13L6.5 11V8.5L2 3Z"/></svg>',
};

const STYLE = `
*{box-sizing:border-box}
body{margin:0;padding:0;color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:13px}
svg{fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}

.filterbar{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:7px;padding:8px 10px;
  background:var(--vscode-sideBar-background);border-bottom:1px solid var(--vscode-panel-border)}
.filter-ico{opacity:.55;display:flex}
#filter{flex:1;background:var(--vscode-input-background);color:var(--vscode-input-foreground);
  border:1px solid var(--vscode-input-border,transparent);border-radius:5px;padding:5px 9px;font-size:12.5px}
#filter:focus{outline:1px solid var(--vscode-focusBorder);border-color:var(--vscode-focusBorder)}
#filter::placeholder{color:var(--vscode-input-placeholderForeground)}

.section{padding:6px 0 2px}
.section-head{display:flex;align-items:center;gap:7px;padding:8px 12px 4px;font-size:11px;
  text-transform:uppercase;letter-spacing:.07em;font-weight:600;opacity:.7}
.section-desc{padding:0 12px 4px;font-size:11px;opacity:.5;line-height:1.4}

.group-head{display:flex;align-items:center;gap:8px;padding:6px 12px;cursor:default;opacity:.9}
.group-ico{display:flex;opacity:.75}
.group-name{flex:1;font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.count{min-width:20px;height:18px;padding:0 6px;border-radius:9px;display:inline-flex;align-items:center;
  justify-content:center;font-size:10.5px;font-weight:600;background:var(--vscode-badge-background);
  color:var(--vscode-badge-foreground)}

.cards{display:flex;flex-direction:column;gap:3px;padding:2px 8px 4px}
.card{display:flex;align-items:center;gap:10px;padding:8px 9px;border-radius:7px;cursor:pointer;
  border:1px solid transparent;background:transparent}
.card:hover{background:var(--vscode-list-hoverBackground)}
.card:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:-1px}
.card-ico{position:relative;display:flex;align-items:center;justify-content:center;width:26px;height:26px;
  flex:0 0 auto;border-radius:6px;background:var(--vscode-editorWidget-background,rgba(127,127,127,.12));opacity:.9}
.card-body{flex:1;min-width:0}
.card-title{font-size:13px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card-sub{font-size:11.5px;opacity:.62;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:1px}
.card-meta{font-size:10.5px;opacity:.55;flex:0 0 auto;white-space:nowrap}
.badge-key{font-size:9.5px;opacity:.7;flex:0 0 auto;display:flex}

.dot{position:absolute;right:-2px;bottom:-2px;width:9px;height:9px;border-radius:50%;
  border:2px solid var(--vscode-sideBar-background);background:var(--vscode-descriptionForeground)}
.dot.connecting{background:var(--vscode-charts-yellow,#d7ba7d)}
.dot.connected,.dot.up{background:var(--vscode-charts-green,#89d185)}
.dot.interrupted,.dot.error{background:var(--vscode-errorForeground,#f48771)}
.dot.reconnecting{background:var(--vscode-charts-yellow,#d7ba7d)}
.dot.idle,.dot.down{display:none}

.menu-btn{flex:0 0 auto;display:flex;align-items:center;justify-content:center;width:24px;height:24px;
  border-radius:5px;border:0;background:transparent;color:var(--vscode-foreground);cursor:pointer;opacity:0;padding:0}
.card:hover .menu-btn,.card:focus-visible .menu-btn,.menu-btn:focus-visible{opacity:.85}
.menu-btn:hover{background:var(--vscode-toolbar-hoverBackground);opacity:1}

.empty{margin:4px 12px 10px;padding:14px;border:1px dashed var(--vscode-panel-border);border-radius:7px;
  font-size:12px;color:var(--vscode-descriptionForeground);text-align:center;line-height:1.5}
.empty button{display:block;margin:10px auto 0;padding:4px 12px;border-radius:4px;cursor:pointer;font:inherit;
  border:1px solid var(--vscode-button-border,transparent);background:var(--vscode-button-background);
  color:var(--vscode-button-foreground)}
.empty button:hover{background:var(--vscode-button-hoverBackground)}
.empty button:focus-visible{outline:1px solid var(--vscode-focusBorder);outline-offset:2px}
.nomatch{padding:2px 12px 10px;font-size:12px;color:var(--vscode-descriptionForeground)}
.hidden{display:none}
`;

const SCRIPT = `
const vscode = acquireVsCodeApi();
let DATA = null;
let filter = "";

const ICONS = {
  server: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="2" y="2.5" width="12" height="4.5" rx="1"/><rect x="2" y="9" width="12" height="4.5" rx="1"/><path d="M4.5 4.75h0M4.5 11.25h0"/></svg>',
  vm: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="1.5" y="2.5" width="13" height="8" rx="1"/><path d="M5.5 13.5h5M8 10.5v3"/></svg>',
  history: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8 3.5a4.5 4.5 0 1 1-4.24 3M3 2.5V5h2.5"/><path d="M8 5.5V8l2 1.3"/></svg>',
  terminal: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M4.5 6l2 2-2 2M8.5 10.5h3.5"/></svg>',
  tunnel: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="1.5" y="3" width="13" height="8" rx="2"/><path d="M5.5 13.5h5M4.5 7h7"/></svg>',
  pinned: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M6 2h4l-.5 4 2 2v1H4.5V8l2-2L6 2ZM8 9v5"/></svg>',
  globe: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 2 2 10 0 12M8 2c-2 2-2 10 0 12"/></svg>',
  folder: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M2 4.5A1 1 0 0 1 3 3.5h3l1.2 1.4H13a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z"/></svg>',
  dots: '<svg viewBox="0 0 16 16" width="15" height="15" style="stroke:none;fill:currentColor"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>',
};

function esc(s){ return String(s==null?"":s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
function matches(text){ return !filter || String(text).toLowerCase().includes(filter); }

function card(o){
  // o: {target,id,icon,title,subtitle,meta,status}
  const dot = o.status ? '<span class="dot '+esc(o.status)+'"></span>' : "";
  const meta = o.meta ? '<span class="card-meta">'+esc(o.meta)+'</span>' : "";
  return '<div class="card" role="button" tabindex="0" data-target="'+esc(o.target)+'" data-id="'+esc(o.id)+'" title="'+esc(o.title)+'">'
    + '<span class="card-ico">'+(ICONS[o.icon]||ICONS.server)+dot+'</span>'
    + '<span class="card-body"><div class="card-title">'+esc(o.title)+'</div>'
    + (o.subtitle?'<div class="card-sub">'+esc(o.subtitle)+'</div>':"")+'</span>'
    + meta
    + '<button class="menu-btn" data-menu="1" title="More actions" aria-label="More actions">'+ICONS.dots+'</button>'
    + '</div>';
}

function groupHead(icon,label,count){
  return '<div class="group-head"><span class="group-ico">'+(ICONS[icon]||ICONS.folder)+'</span>'
    + '<span class="group-name">'+esc(label)+'</span><span class="count">'+count+'</span></div>';
}

function sectionHead(label,count){
  return '<div class="section-head"><span>'+esc(label)+'</span><span class="count">'+count+'</span></div>';
}

function sectionDesc(text){
  return '<div class="section-desc">'+esc(text)+'</div>';
}

function empty(text, run, label){
  const button = run ? '<button type="button" data-run="'+esc(run)+'">'+esc(label)+'</button>' : "";
  return '<div class="empty">'+esc(text)+button+'</div>';
}

function noMatch(){
  return '<div class="nomatch">No matches for "'+esc(filter)+'".</div>';
}

function render(){
  const root = document.getElementById("root");
  if(!DATA){ root.innerHTML = ""; return; }
  let h = "";

  // Connections: saved profiles + recents.
  h += '<div class="section">'+sectionHead("Connections", DATA.counts.profiles);
  const profs = DATA.profiles.filter(p=>matches(p.name)||matches(p.subtitle));
  if(DATA.profiles.length===0){
    h += empty("No saved connections yet.", "addConnection", "Add connection");
  } else if(profs.length===0){
    h += noMatch();
  } else {
    h += '<div class="cards">'+profs.map(p=>card({
      target:"profile", id:p.id, icon:"vm", title:p.name, subtitle:p.subtitle,
      meta:p.meta
    })).join("")+'</div>';
  }
  // Recent: only shown once there is ad-hoc history, so profile-only users are
  // not confused by a permanently empty section.
  if(DATA.counts.recents > 0){
    h += sectionHead("Recent", DATA.counts.recents);
    const recents = DATA.recents.filter(r=>matches(r.title)||matches(r.subtitle));
    h += recents.length===0 ? noMatch() : '<div class="cards">'+recents.map(r=>card({
      target:"recent", id:r.key, icon:"history", title:r.title, subtitle:r.subtitle, meta:r.meta
    })).join("")+'</div>';
  }
  h += '</div>';

  // SSH Connect: grouped hosts.
  h += '<div class="section">'+sectionHead("SSH Connect", DATA.counts.sshConnect);
  h += sectionDesc("Open a VNC display on a host over SSH. The display is found for you.");
  if(DATA.counts.sshConnect===0){
    h += empty("No SSH hosts in your SSH config yet.", "editSshConfig", "Add an SSH host");
  } else {
    let shown = 0;
    for(const g of DATA.sshGroups){
      const hosts = g.hosts.filter(x=>matches(x.alias)||matches(x.subtitle));
      if(filter && hosts.length===0) continue;
      shown += hosts.length;
      h += groupHead(g.icon, g.label, g.count);
      h += '<div class="cards">'+hosts.map(x=>card({
        target:"sshConnect", id:x.alias, icon:"terminal", title:x.alias, subtitle:x.subtitle, status:x.status
      })).join("")+'</div>';
    }
    if(shown===0) h += noMatch();
  }
  h += '</div>';

  // SSH Tunnels.
  h += '<div class="section">'+sectionHead("SSH Tunnels", DATA.counts.tunnels);
  h += sectionDesc("Hosts with a LocalForward in your SSH config. Connect through that preset port forward.");
  if(DATA.counts.tunnels===0){
    h += empty("No host in your SSH config has a LocalForward.");
  } else {
    const tuns = DATA.tunnels.filter(t=>matches(t.alias)||matches(t.subtitle));
    h += tuns.length===0 ? noMatch() : '<div class="cards">'+tuns.map(t=>card({
      target:"tunnel", id:t.alias, icon:"tunnel", title:t.alias, subtitle:t.subtitle, status:t.status
    })).join("")+'</div>';
  }
  h += '</div>';

  root.innerHTML = h;
}

function onActivate(el, isMenu){
  const card = el.closest(".card");
  if(!card) return;
  const target = card.getAttribute("data-target");
  const id = card.getAttribute("data-id");
  vscode.postMessage({ type: isMenu?"menu":"connect", target, id });
}

document.getElementById("root").addEventListener("click", e=>{
  const run = e.target.closest("[data-run]");
  if(run){ vscode.postMessage({ type: "run", id: run.getAttribute("data-run") }); return; }
  const menuBtn = e.target.closest("[data-menu]");
  if(menuBtn){ e.stopPropagation(); onActivate(menuBtn, true); return; }
  const card = e.target.closest(".card");
  if(card){ onActivate(card, false); }
});
document.getElementById("root").addEventListener("keydown", e=>{
  if(e.key!=="Enter" && e.key!==" ") return;
  const card = e.target.closest(".card");
  if(card){ e.preventDefault(); onActivate(card, false); }
});
document.getElementById("filter").addEventListener("input", e=>{ filter = e.target.value.trim().toLowerCase(); render(); });

window.addEventListener("message", e=>{
  if(e.data && e.data.type==="data"){ DATA = e.data; render(); }
});
vscode.postMessage({ type: "ready" });
`;
