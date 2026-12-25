// A visual editor for the user's SSH config. The left pane lists hosts grouped
// by a VNC Studio group label, with search; the right pane is a form to edit a
// host's connection, jump chain, authentication and any advanced directives,
// or to add a new one. Saves write back to the real config file (a timestamped
// .bak is kept) so the same hosts work from the terminal, and optional
// passwords are stored only in the OS keychain - never in the config.
import * as crypto from "crypto";
import * as vscode from "vscode";
import { promises as fs } from "fs";
import {
  parseHostsForEdit,
  listGroups,
  globalDefaults,
  listSshKeys,
  splitLocalForward,
  joinLocalForward,
  validateAlias,
  writeSshConfig,
  upsertHostBlock,
  deleteHostBlock,
  parseProxyJump,
  serializeProxyJump,
  defaultSshConfigPath,
  SshDirective,
  SshHop,
} from "./sshConfig";
import { SshSecretStore } from "./sshSecretStore";

/** Directives surfaced as dedicated form fields (first occurrence each). */
const COMMON_KEYS = ["HostName", "User", "Port", "IdentityFile", "LocalForward", "DynamicForward"] as const;

/** Suggestions offered by the "Add directive" picker for advanced settings. */
const SUGGESTED_KEYS = [
  "ProxyCommand",
  "RemoteForward",
  "ForwardAgent",
  "ForwardX11",
  "IdentitiesOnly",
  "ServerAliveInterval",
  "ServerAliveCountMax",
  "ConnectTimeout",
  "StrictHostKeyChecking",
  "PreferredAuthentications",
  "PubkeyAuthentication",
  "Compression",
  "RequestTTY",
  "LogLevel",
];

/** One-line, plain-language hints shown for common advanced directives. */
const DIRECTIVE_HINTS: Record<string, string> = {
  ProxyCommand: "Custom command used to open the connection (an alternative to a jump chain).",
  RemoteForward: "Forward a port on the remote back to your machine (reverse of Local forward).",
  ForwardAgent: "yes lets the remote reuse your local SSH keys. Enable only for trusted hosts.",
  ForwardX11: "yes tunnels remote graphical (X11) windows to your machine.",
  IdentitiesOnly: "yes uses only the key you set here and ignores others offered by the agent.",
  ServerAliveInterval: "Seconds between keep-alive probes to stop idle disconnects (e.g. 30).",
  ServerAliveCountMax: "How many missed keep-alives before ssh gives up (e.g. 3).",
  ConnectTimeout: "Seconds to wait for the connection before failing (e.g. 15).",
  StrictHostKeyChecking: "How unknown host keys are handled: accept-new, yes or no.",
  PreferredAuthentications: "Order of auth methods to try, e.g. publickey,password.",
  PubkeyAuthentication: "yes or no - whether to try key-based login.",
  Compression: "yes compresses the connection; can help on slow links.",
  RequestTTY: "Whether to request a terminal: yes, no, force or auto.",
  LogLevel: "ssh verbosity: QUIET, ERROR, INFO, VERBOSE or DEBUG.",
};

interface HopForm {
  user?: string;
  host: string;
  port?: number;
  hasPassword?: boolean;
  /** Save direction only: string to set, null to forget, undefined to keep. */
  password?: string | null;
}

/** Map a raw LocalForward string to the three form fields the editor exposes. */
function splitToLf(value: string | undefined): {
  lfLocalPort: string;
  lfBindAddress: string;
  lfRemotePort: string;
} {
  const p = splitLocalForward(value || "");
  return { lfLocalPort: p.localPort, lfBindAddress: p.bindAddress, lfRemotePort: p.remotePort };
}

interface HostForm {
  alias: string;
  group?: string;
  hostName?: string;
  user?: string;
  port?: string;
  identityFile?: string;
  /** LocalForward split into its three user-facing parts. */
  lfLocalPort?: string;
  lfBindAddress?: string;
  lfRemotePort?: string;
  dynamicForward?: string;
  hops: HopForm[];
  advanced: SshDirective[];
  hasPassword?: boolean;
  /** Save direction only. */
  password?: string | null;
  hasVncPassword?: boolean;
  /** Save direction only. */
  vncPassword?: string | null;
}

interface InMessage {
  type: "ready" | "save" | "delete" | "openFile";
  host?: HostForm;
  alias?: string;
}

export class SshConfigEditorPanel {
  private static current: SshConfigEditorPanel | undefined;
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private focusAlias: string | undefined;
  private activeTimer: ReturnType<typeof setInterval> | undefined;
  private knownAliases: string[] = [];

  static show(
    context: vscode.ExtensionContext,
    secrets: SshSecretStore,
    onSaved: () => void,
    focusAlias?: string,
    getActive?: (alias: string) => { localPort: number; remotePort: number } | undefined
  ): void {
    if (SshConfigEditorPanel.current) {
      SshConfigEditorPanel.current.panel.reveal(vscode.ViewColumn.Active);
      if (focusAlias && focusAlias.trim()) {
        SshConfigEditorPanel.current.focusAlias = focusAlias.trim();
      }
      void SshConfigEditorPanel.current.sendData();
      return;
    }
    SshConfigEditorPanel.current = new SshConfigEditorPanel(
      context,
      secrets,
      onSaved,
      focusAlias?.trim(),
      getActive
    );
  }

  private constructor(
    _context: vscode.ExtensionContext,
    private readonly secrets: SshSecretStore,
    private readonly onSaved: () => void,
    focusAlias?: string,
    private readonly getActive?: (alias: string) => { localPort: number; remotePort: number } | undefined
  ) {
    this.focusAlias = focusAlias;
    this.panel = vscode.window.createWebviewPanel(
      "vncStudio.sshConfigEditor",
      "VNC Studio: SSH Hosts",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] }
    );
    this.panel.webview.html = this.buildHtml();
    this.panel.webview.onDidReceiveMessage((m: InMessage) => this.handle(m), undefined, this.disposables);
    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
    // Push live "alive" forward details to the view so the Active connection
    // section reflects the currently open tunnels without clobbering edits.
    if (this.getActive) {
      this.activeTimer = setInterval(() => this.sendActiveForwards(), 2500);
    }
  }

  private configPath(): string {
    return vscode.workspace.getConfiguration("vncStudio").get<string>("sshConfigPath", "") || "";
  }

  private async handle(m: InMessage): Promise<void> {
    try {
      if (m.type === "ready") {
        await this.sendData();
      } else if (m.type === "save" && m.host) {
        await this.save(m.host);
      } else if (m.type === "delete" && m.alias) {
        await this.delete(m.alias);
      } else if (m.type === "openFile") {
        await this.openFile();
      }
    } catch (err) {
      vscode.window.showErrorMessage(`VNC Studio: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async readText(): Promise<string> {
    const path = this.configPath();
    const target = path && path.trim() ? path.trim() : defaultSshConfigPath();
    try {
      return await fs.readFile(target, "utf8");
    } catch {
      return "";
    }
  }

  private async sendData(): Promise<void> {
    const text = await this.readText();
    const records = parseHostsForEdit(text);
    const hosts: HostForm[] = [];
    for (const rec of records) {
      hosts.push(await this.toForm(rec.alias, rec.group, rec.directives));
    }
    const defaults = globalDefaults(text);
    const focusAlias = this.focusAlias;
    this.focusAlias = undefined;
    this.knownAliases = hosts.map((h) => h.alias).filter((a): a is string => !!a);
    void this.panel.webview.postMessage({
      type: "data",
      hosts,
      groups: listGroups(text),
      defaultIdentityFiles: defaults.identityFiles,
      availableKeys: await listSshKeys(),
      focusAlias,
    });
    // Immediately follow with the live forward snapshot so the Active
    // connection section is populated without waiting for the next tick.
    this.sendActiveForwards();
  }

  /** Split a host's directives into form fields, hops and advanced rows. */
  private async toForm(alias: string, group: string | undefined, directives: SshDirective[]): Promise<HostForm> {
    const common: Record<string, string> = {};
    const advanced: SshDirective[] = [];
    let proxyJump: string | undefined;
    for (const d of directives) {
      const kl = d.keyword.toLowerCase();
      if (kl === "proxyjump" && proxyJump === undefined) {
        proxyJump = d.value;
        continue;
      }
      const match = COMMON_KEYS.find((c) => c.toLowerCase() === kl);
      if (match && common[match] === undefined) {
        common[match] = d.value;
        continue;
      }
      advanced.push({ keyword: d.keyword, value: d.value });
    }
    const hops: HopForm[] = [];
    for (const hop of proxyJump ? parseProxyJump(proxyJump) : []) {
      hops.push({
        user: hop.user,
        host: hop.host,
        port: hop.port,
        hasPassword: (await this.secrets.getHopPassword(hop.host)) !== undefined,
      });
    }
    return {
      alias,
      group,
      hostName: common.HostName,
      user: common.User,
      port: common.Port,
      identityFile: common.IdentityFile,
      ...splitToLf(common.LocalForward),
      dynamicForward: common.DynamicForward,
      hops,
      advanced,
      hasPassword: await this.secrets.hasHostPassword(alias),
      hasVncPassword: (await this.secrets.getDisplayPassword(alias)) !== undefined,
    };
  }

  /** Reassemble a host's directives from the form and write the config. */
  private async save(host: HostForm): Promise<void> {
    const alias = (host.alias || "").trim();
    const aliasError = validateAlias(alias);
    if (aliasError) {
      throw new Error(aliasError);
    }
    const directives: SshDirective[] = [];
    const push = (keyword: string, value: string | undefined): void => {
      if (value && value.trim()) {
        directives.push({ keyword, value: value.trim() });
      }
    };
    push("HostName", host.hostName);
    push("User", host.user);
    push("Port", host.port);
    const cleanHops = (host.hops || []).filter((h) => h.host && h.host.trim());
    for (const h of cleanHops) {
      if (/\s/.test(h.host.trim())) {
        throw new Error(`Jump host "${h.host}" must not contain spaces.`);
      }
      if (h.user && /\s/.test(h.user.trim())) {
        throw new Error(`Jump user "${h.user}" must not contain spaces.`);
      }
    }
    const hops: SshHop[] = cleanHops.map((h) => ({ user: h.user, host: h.host, port: h.port }));
    if (hops.length) {
      directives.push({ keyword: "ProxyJump", value: serializeProxyJump(hops) });
    }
    push("IdentityFile", host.identityFile);
    push(
      "LocalForward",
      joinLocalForward({
        localPort: host.lfLocalPort || "",
        bindAddress: host.lfBindAddress || "",
        remotePort: host.lfRemotePort || "",
      })
    );
    push("DynamicForward", host.dynamicForward);
    for (const d of host.advanced || []) {
      if (d.keyword && d.keyword.trim()) {
        directives.push({ keyword: d.keyword.trim(), value: (d.value || "").trim() });
      }
    }

    const text = await this.readText();
    // upsertHostBlock -> renderHostBlock validates every keyword/value and
    // refuses line breaks, so a malicious field cannot inject config lines.
    await writeSshConfig(this.configPath(), upsertHostBlock(text, { alias, group: host.group, directives }));

    // Passwords go to the keychain only. undefined = unchanged; null = forget.
    if (host.password === null) {
      await this.secrets.setHostPassword(alias, undefined);
    } else if (typeof host.password === "string" && host.password.length) {
      await this.secrets.setHostPassword(alias, host.password);
    }
    if (host.vncPassword === null) {
      await this.secrets.setDisplayPassword(alias, undefined);
    } else if (typeof host.vncPassword === "string" && host.vncPassword.length) {
      await this.secrets.setDisplayPassword(alias, host.vncPassword);
    }
    for (const h of host.hops || []) {
      if (!h.host || !h.host.trim()) {
        continue;
      }
      if (h.password === null) {
        await this.secrets.setHopPassword(h.host, undefined);
      } else if (typeof h.password === "string" && h.password.length) {
        await this.secrets.setHopPassword(h.host, h.password);
      }
    }

    await this.sendData();
    this.onSaved();
    vscode.window.showInformationMessage(`VNC Studio: saved SSH host "${alias}".`);
  }

  private async delete(alias: string): Promise<void> {
    const confirm = await vscode.window.showWarningMessage(
      `Delete SSH host "${alias}" from your config?`,
      { modal: true },
      "Delete"
    );
    if (confirm !== "Delete") {
      return;
    }
    const text = await this.readText();
    await writeSshConfig(this.configPath(), deleteHostBlock(text, alias));
    await this.secrets.setHostPassword(alias, undefined);
    await this.sendData();
    this.onSaved();
  }

  private async openFile(): Promise<void> {
    const path = this.configPath();
    const target = path && path.trim() ? path.trim() : defaultSshConfigPath();
    const doc = await vscode.workspace.openTextDocument(target);
    await vscode.window.showTextDocument(doc);
  }

  private dispose(): void {
    SshConfigEditorPanel.current = undefined;
    if (this.activeTimer) {
      clearInterval(this.activeTimer);
      this.activeTimer = undefined;
    }
    while (this.disposables.length) {
      try {
        this.disposables.pop()?.dispose();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Push the current set of live ("alive") local forwards to the webview. Only
   * hosts with an open tunnel are included; the view shows the randomly
   * allocated local port and the remote display it maps to. Nothing here is
   * written to the SSH config - it disappears when the tunnel is torn down.
   */
  private sendActiveForwards(): void {
    if (!this.getActive) {
      return;
    }
    const map: Record<string, { localPort: number; remotePort: number; display: number }> = {};
    for (const alias of this.knownAliases) {
      const active = this.getActive(alias);
      if (active) {
        map[alias] = {
          localPort: active.localPort,
          remotePort: active.remotePort,
          display: active.remotePort - 5900,
        };
      }
    }
    void this.panel.webview.postMessage({ type: "activeForwards", map });
  }

  private buildHtml(): string {
    const nonce = crypto.randomBytes(16).toString("hex");
    const suggested = JSON.stringify(SUGGESTED_KEYS);
    const keyInfo = JSON.stringify(DIRECTIVE_HINTS);
    const csp = ["default-src 'none'", "style-src 'unsafe-inline'", `script-src 'nonce-${nonce}'`].join("; ");
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<style>${STYLE}</style></head><body>
<div id="app">
  <aside id="side">
    <div class="side-head">
      <div class="title">SSH Hosts</div>
      <div class="toolbar">
        <button id="add" class="btn primary"><span class="ico">+</span> Add Host</button>
        <button id="open" class="btn ghost" title="Open the raw config file">Open File</button>
      </div>
      <input id="search" class="search" type="text" placeholder="Search hosts, groups, hostnames" />
    </div>
    <div id="list" class="list"></div>
  </aside>
  <main id="detail" class="detail"><div class="empty">Select a host, or add a new one.</div></main>
</div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const SUGGESTED = ${suggested};
const HINTS = ${keyInfo};
let hosts = [], groups = [], defaultKeys = [], availKeys = [], sel = null, draft = null, filter = "";
let activeMap = {};

function send(m){ vscode.postMessage(m); }
function esc(s){ return String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c])); }
function clone(o){ return JSON.parse(JSON.stringify(o)); }
function blank(){ return { alias:"", group:"", hostName:"", user:"", port:"22", identityFile:"", lfLocalPort:"", lfBindAddress:"localhost", lfRemotePort:"", dynamicForward:"", hops:[], advanced:[], hasPassword:false, password:undefined, _auth:"key", _new:true }; }

function deriveAuth(h){
  return h.hasPassword && (!h.identityFile || !h.identityFile.trim()) && !defaultKeys.length ? "password" : "key";
}
function segBtn(m,label,cur){ return '<button type="button" class="seg-btn'+(cur===m?" on":"")+'" data-m="'+m+'">'+esc(label)+'</button>'; }
function section(title,desc,body,headBtn){ return '<section class="sec"><div class="sec-head"><div class="sec-titles"><h3>'+esc(title)+'</h3>'+(desc?'<p class="sec-desc">'+esc(desc)+'</p>':"")+'</div>'+(headBtn||"")+'</div>'+body+'</section>'; }
function authExplain(m){
  if(m==="password") return 'Password Authentication: SSH login uses your saved password. If key authentication is configured, ssh may try it first based on ssh client settings.';
  return 'SSH Key: SSH login uses your configured key. If key auth fails and a password is saved, the password is used automatically.';
}

function selectHost(alias){
  sel = alias;
  const h = hosts.find(x=>x.alias===alias);
  draft = h ? clone(h) : null;
  if (draft){ draft.password = undefined; draft._auth = deriveAuth(draft); }
  renderList(); renderDetail();
}
function addHost(){ sel=null; draft=blank(); renderList(); renderDetail(); }

function groupsOf(){
  const map = new Map();
  for(const h of hosts){
    const g = (h.group && h.group.trim()) ? h.group.trim() : "Ungrouped";
    if(!map.has(g)) map.set(g, []);
    map.get(g).push(h);
  }
  return [...map.entries()].sort((a,b)=> a[0]==="Ungrouped"?1: b[0]==="Ungrouped"?-1: a[0].localeCompare(b[0]));
}
function matches(h){
  if(!filter) return true;
  const f = filter.toLowerCase();
  return [h.alias,h.hostName,h.group,h.user].some(v=> (v||"").toLowerCase().includes(f));
}

function renderList(){
  const el = document.getElementById("list"); el.innerHTML = "";
  for(const [group, items] of groupsOf()){
    const shown = items.filter(matches);
    if(!shown.length) continue;
    const gh = document.createElement("div"); gh.className="group";
    gh.innerHTML = '<span class="chev">v</span><span class="gname">'+esc(group)+'</span><span class="count">'+shown.length+'</span>';
    el.appendChild(gh);
    const wrap = document.createElement("div"); wrap.className="group-items";
    for(const h of shown){
      const d = document.createElement("div");
      d.className = "item"+(h.alias===sel?" sel":"");
      const badge = h.hops && h.hops.length ? '<span class="tag">'+h.hops.length+' hop'+(h.hops.length>1?"s":"")+'</span>' : "";
      const key = h.hasPassword ? '<span class="tag">password</span>' : "";
      d.innerHTML = '<div class="row"><span class="alias">'+esc(h.alias)+'</span>'+badge+key+'</div>'+
        '<div class="sub">'+esc(h.hostName||"(no hostname)")+'</div>';
      d.onclick = ()=> selectHost(h.alias);
      wrap.appendChild(d);
    }
    gh.onclick = ()=>{ wrap.style.display = wrap.style.display==="none"?"":"none"; gh.querySelector(".chev").textContent = wrap.style.display==="none"?">":"v"; };
    el.appendChild(wrap);
  }
  if(!el.children.length){ el.innerHTML = '<div class="empty small">No matching hosts.</div>'; }
}

function field(label, key, value, opts){
  opts = opts || {};
  const type = opts.password ? "password" : "text";
  const ph = opts.placeholder ? ' placeholder="'+esc(opts.placeholder)+'"' : "";
  const list = opts.list ? ' list="'+esc(opts.list)+'"' : "";
  const desc = opts.desc ? '<div class="field-desc">'+esc(opts.desc)+'</div>' : "";
  return '<div class="field"><label class="field-label" for="f_'+key+'">'+esc(label)+'</label>'+desc+
    '<input id="f_'+key+'" data-k="'+key+'" type="'+type+'" value="'+esc(value)+'"'+ph+list+'></div>';
}

function renderDetail(){
  const d = document.getElementById("detail");
  if(!draft){ d.innerHTML = '<div class="empty">Select a host on the left, or add a new one.</div>'; return; }
  const h = draft;
  const groupOpts = groups.map(g=>'<option value="'+esc(g)+'"></option>').join("");
  const title = h._new ? "New host" : "Edit host";

  const general = section("General", "",
    field("Host alias","alias",h.alias,{desc:"The name you type after ssh, and how this host appears in the list."})+
    '<div class="field"><label class="field-label" for="f_group">Group</label>'+
      '<div class="field-desc">Organise hosts under a label such as Local, Tester or Cloud.</div>'+
      '<input id="f_group" list="groupList" data-k="group" value="'+esc(h.group||"")+'" placeholder="Ungrouped"></div>'+
      '<datalist id="groupList">'+groupOpts+'</datalist>'
  );

  const connection = section("Connection", "",
    field("Host name","hostName",h.hostName,{desc:"The address ssh connects to (IP or DNS name).",placeholder:"e.g. 10.0.0.5 or server.example.com"})+
    field("User","user",h.user,{placeholder:"login name"})+
    field("Port","port",h.port,{desc:"The SSH port of this machine (default 22). This is not the VNC display port.",placeholder:"22"})
  );

  const hasForwarding = !!(
    (h.lfLocalPort && h.lfLocalPort.trim()) ||
    (h.lfRemotePort && h.lfRemotePort.trim()) ||
    (h.dynamicForward && h.dynamicForward.trim())
  );

  // Only show the relevant credential field based on selected Method.
  let authFields = "";
  if(h._auth === "key"){
    if(availKeys.length > 1){
      const keyOpts = '<option value="">Default key</option>'+availKeys.map(k=>'<option value="'+esc(k)+'"'+(h.identityFile===k?' selected':'')+'>'+esc(k)+'</option>').join("")+(h.identityFile && !availKeys.includes(h.identityFile) ? '<option value="'+esc(h.identityFile)+'" selected>'+esc(h.identityFile)+' (custom)</option>' : "");
      const def = defaultKeys.length ? defaultKeys.join(", ") : "";
      authFields += '<div class="field"><label class="field-label" for="f_identityFile">Identity file (SSH key)</label>'+
        '<div class="field-desc">SSH key found in ~/.ssh'+( def ? ' or leave blank for default ('+def+')' : '')+'. If multiple keys exist, select one or type a path.</div>'+
        '<select id="f_identityFile" data-k="identityFile">'+keyOpts+'</select></div>';
    }else{
      const keyList = availKeys.map(k=>'<option value="'+esc(k)+'"></option>').join("");
      const def = defaultKeys.length ? defaultKeys.join(", ") : "";
      const keyHint = !(h.identityFile&&h.identityFile.trim()) && def
        ? "SSH key found in ~/.ssh or leave blank for default ("+def+")."
        : "SSH key found in ~/.ssh, or type a path. Blank uses default.";
      authFields += field("Identity file (SSH key)","identityFile",h.identityFile,{desc:keyHint,placeholder:"~/.ssh/id_ed25519",list:keyList?"keyList":undefined})+(keyList?'<datalist id="keyList">'+keyList+'</datalist>':'');
    }
  }else if(h._auth === "password"){
    authFields +=
      '<div class="field"><label class="field-label" for="pwInput">SSH password</label>'+
      '<div class="field-desc">SSH login password, stored securely in keychain. Used when key authentication is rejected or password auth is preferred.</div>'+
      '<div class="pw-row"><input id="pwInput" data-k="password" type="password" value="" placeholder="'+(h.hasPassword?"Saved - type to replace":"Enter SSH password")+'">'+
        '<button id="pwToggle" type="button" class="btn ghost small">Show</button></div>'+
      (h.hasPassword?'<div class="field-note"><span class="tag">Saved in keychain</span><button id="forgetPw" type="button" class="linkbtn">Forget</button></div>':"")+
      '</div>';
  }
  const authentication = section("Authentication", "How VNC Studio signs in to this machine.",
    '<div class="field"><label class="field-label">Method</label>'+
      '<div class="seg" id="authSeg">'+
        segBtn("key","SSH key",h._auth)+segBtn("password","Password authentication",h._auth)+
      '</div>'+
      '<div class="field-desc">'+esc(authExplain(h._auth))+'</div></div>'+
    authFields
  );

  const vncAuthentication = section(
    "VNC Authentication",
    "",
    '<div class="field"><label class="field-label" for="vncPwInput">VNC display password</label>'+
      '<div class="field-desc">VNC display password, stored securely in keychain.</div>'+
      '<div class="pw-row"><input id="vncPwInput" data-k="vncPassword" type="password" value="" placeholder="'+(h.hasVncPassword?"Saved - type to replace":"Enter VNC display password")+'">'+
        '<button id="vncPwToggle" type="button" class="btn ghost small">Show</button></div>'+
      (h.hasVncPassword?'<div class="field-note"><span class="tag">Saved in keychain</span><button id="forgetVncPw" type="button" class="linkbtn">Forget</button></div>':"")+
      '</div>'
  );

  const hopHead = h.hops.length
    ? '<div class="hophead"><span>User</span><span></span><span>Host</span><span>SSH port</span><span>Password (optional)</span><span></span></div>'
    : "";
  const jump = section("Jump chain", "Reach this machine through one or more bastion hosts, connected in order. The port here is each bastion's SSH port (default 22), not the VNC port.",
    '<div class="flow">'+flowNodes(h.hops, h.alias)+'</div>'+
    hopHead+'<div id="hops">'+h.hops.map((hop,i)=>hopRow(hop,i)).join("")+'</div>'+
    (h.hops.length?"":'<div class="field-desc">No jump hosts. This is a direct connection.</div>'),
    '<button id="addHop" type="button" class="btn ghost small">Add hop</button>'
  );

  const forwarding = section("Port forwarding", "Optional tunnels opened together with this host. VNC Studio also creates its own tunnel automatically when you connect, so you only need these for manual or extra forwards.",
    '<details class="adv-block"'+(hasForwarding?' open':'')+'>'+
      '<summary>'+(hasForwarding?'Configured for this host':'Optional (expand to configure)')+'</summary>'+
      '<div class="adv-content">'+
        '<div class="lf-grid">'+
          '<div class="field"><label class="field-label" for="f_lfLocalPort">Local port</label>'+
            '<div class="field-desc">Port opened on this machine, e.g. 5917.</div>'+
            '<input id="f_lfLocalPort" data-k="lfLocalPort" value="'+esc(h.lfLocalPort||"")+'" placeholder="5917"></div>'+
          '<div class="field"><label class="field-label" for="f_lfBindAddress">Bind address</label>'+
            '<div class="field-desc">Usually localhost.</div>'+
            '<input id="f_lfBindAddress" data-k="lfBindAddress" value="'+esc(h.lfBindAddress||"")+'" placeholder="localhost"></div>'+
          '<div class="field"><label class="field-label" for="f_lfRemotePort">Remote (display) port</label>'+
            '<div class="field-desc">VNC display port on the remote, 5900 + display (e.g. :95 = 5995).</div>'+
            '<input id="f_lfRemotePort" data-k="lfRemotePort" value="'+esc(h.lfRemotePort||"")+'" placeholder="5995"></div>'+
        '</div>'+
        '<div id="lfError" style="display:none;color:var(--vscode-errorForeground,#f14c4c);margin:4px 0 8px;font-size:12px;"></div>'+
        field("Dynamic forward (SOCKS)","dynamicForward",h.dynamicForward,{desc:"Opens a SOCKS proxy on this local port. Point a browser (e.g. Firefox) at localhost:this-port to reach applications on the remote network.",placeholder:"5985"})+
      '</div>'+
    '</details>'
  );

  const advanced = section("Advanced", "Any other SSH directive, kept exactly as written. Use the picker for common options, or type a keyword and value. Unknown directives you add elsewhere are always preserved.",
    '<div id="adv">'+h.advanced.map((a,i)=>advRow(a,i)).join("")+'</div>'+
    (h.advanced.length?"":'<div class="field-desc">Nothing extra set for this host.</div>'),
    '<span class="adder"><select id="advKey"><option value="">Add directive...</option>'+
      SUGGESTED.map(k=>'<option'+(HINTS[k]?' title="'+esc(HINTS[k])+'"':"")+'>'+esc(k)+'</option>').join("")+'</select></span>'
  );

  d.innerHTML =
    '<div class="dhead"><div class="dtitle"><h2>'+esc(title)+'</h2>'+(h._new?"":'<span class="dsub">'+esc(h.alias)+'</span>')+'</div>'+
      '<div class="dactions">'+(h._new?"":'<button id="del" class="btn danger small">Delete</button>')+
      '<button id="cancel" class="btn ghost">Cancel</button>'+
      '<button id="save" class="btn primary">Save</button></div></div>'+
    '<div id="activeConn"></div>'+
    general+connection+authentication+vncAuthentication+jump+forwarding+advanced;

  wire();
  renderActive();
}

/**
 * Render the read-only "Active connection" panel for the selected host. Shows
 * only "alive" data: the randomly allocated local forward port and the remote
 * display it maps to, for a tunnel that is currently open. Nothing here is part
 * of the saved SSH config; the panel disappears when the tunnel is torn down.
 * Patches only the #activeConn element so in-progress edits are never clobbered.
 */
function renderActive(){
  const el = document.getElementById("activeConn");
  if(!el) return;
  const alias = draft && draft.alias;
  const a = alias ? activeMap[alias] : null;
  if(!a){ el.innerHTML = ""; return; }
  el.innerHTML =
    '<section class="sec active-conn"><div class="sec-head"><div class="sec-titles">'+
      '<h3>Active connection</h3>'+
      '<p class="sec-desc">Live tunnel for this host. Not saved to the SSH config - it is released when you disconnect.</p>'+
    '</div><span class="tag live">Connected</span></div>'+
    '<div class="active-grid">'+
      '<div><span class="active-k">Local forward</span><span class="active-v">127.0.0.1:'+esc(a.localPort)+'</span></div>'+
      '<div><span class="active-k">Remote display</span><span class="active-v">:'+esc(a.display)+' (port '+esc(a.remotePort)+')</span></div>'+
    '</div></section>';
}

function flowNode(kind, num, label, sub){
  return '<span class="node '+kind+'"><span class="node-num">'+num+'</span>'+
    '<span class="node-body"><span class="node-label">'+esc(label)+'</span>'+
    (sub?'<span class="node-sub">'+esc(sub)+'</span>':"")+'</span></span>';
}
function flowNodes(hops, alias){
  let out = flowNode("me", 1, "You", "this machine");
  hops.forEach((hop,i)=>{
    out += '<span class="link"></span>'+flowNode("hop", i+2, hop.host||"hop", (hop.user?hop.user+"@":"")+"bastion");
  });
  out += '<span class="link"></span>'+flowNode("dest", hops.length+2, alias||"target", "destination");
  return out;
}
function hopRow(hop,i){
  return '<div class="hoprow" data-i="'+i+'">'+
    '<input class="h-user" placeholder="user" value="'+esc(hop.user||"")+'">'+
    '<span class="at">@</span>'+
    '<input class="h-host" placeholder="host" value="'+esc(hop.host||"")+'">'+
    '<input class="h-port" placeholder="port" value="'+esc(hop.port||"")+'">'+
    '<input class="h-pw" type="password" placeholder="'+(hop.hasPassword?"saved":"password")+'" value="">'+
    '<button class="iconbtn h-del" title="Remove hop">x</button>'+
  '</div>';
}
function advRow(a,i){
  const hint = HINTS[a.keyword] ? '<div class="adv-hint">'+esc(HINTS[a.keyword])+'</div>' : "";
  return '<div class="advwrap"><div class="advrow" data-i="'+i+'">'+
    '<input class="a-key" placeholder="Keyword" value="'+esc(a.keyword||"")+'">'+
    '<input class="a-val" placeholder="Value" value="'+esc(a.value||"")+'">'+
    '<button class="iconbtn a-del" title="Remove">x</button>'+
  '</div>'+hint+'</div>';
}

function collect(){
  const d = document.getElementById("detail");
  d.querySelectorAll("input[data-k],select[data-k]").forEach(el=>{
    const k = el.getAttribute("data-k");
    if(k==="password"){ draft.password = el.value.length ? el.value : undefined; }
    else if(k==="vncPassword"){ draft.vncPassword = el.value.length ? el.value : undefined; }
    else draft[k] = el.value;
  });
  draft.hops = [...d.querySelectorAll(".hoprow")].map(r=>{
    const pw = r.querySelector(".h-pw").value;
    const existing = draft.hops[Number(r.getAttribute("data-i"))] || {};
    return { user:r.querySelector(".h-user").value, host:r.querySelector(".h-host").value,
      port: r.querySelector(".h-port").value? Number(r.querySelector(".h-port").value): undefined,
      hasPassword: existing.hasPassword, password: pw.length? pw : undefined };
  });
  draft.advanced = [...d.querySelectorAll(".advrow")].map(r=>({ keyword:r.querySelector(".a-key").value, value:r.querySelector(".a-val").value }))
    .filter(a=>a.keyword.trim());
}

function wire(){
  document.getElementById("save").onclick = ()=>{ collect();
    if(!draft.alias.trim()){ return; }
    // Validate the LocalForward pair: it needs BOTH a local port and a remote
    // (display) port. If only one side is filled, the value is serialized to an
    // empty string and the whole LocalForward - including the port the user
    // just typed - is silently dropped on save. Block the save with a clear
    // inline message and keep the typed value instead of losing it.
    const lfLocal = (draft.lfLocalPort||"").trim();
    const lfRemote = (draft.lfRemotePort||"").trim();
    const lfErr = document.getElementById("lfError");
    if((lfLocal && !lfRemote) || (!lfLocal && lfRemote)){
      if(lfErr){
        lfErr.textContent = lfLocal
          ? "Enter the Remote (display) port too (e.g. 5995), or clear the Local port. A port forward needs both."
          : "Enter the Local port too (e.g. 5917), or clear the Remote (display) port. A port forward needs both.";
        lfErr.style.display = "";
      }
      const det = document.querySelector(".adv-block"); if(det){ det.open = true; }
      const f = document.getElementById(lfLocal ? "f_lfRemotePort" : "f_lfLocalPort"); if(f){ f.focus(); }
      return;
    }
    if(lfErr){ lfErr.style.display = "none"; }
    const out = clone(draft); delete out._new; delete out._auth;
    if(draft._auth==="key"){ delete out.password; }
    send({type:"save", host: out});
  };
  document.getElementById("cancel").onclick = ()=>{ if(sel) selectHost(sel); else { draft=null; renderDetail(); } };
  const del = document.getElementById("del"); if(del) del.onclick = ()=> send({type:"delete", alias: sel});
  document.getElementById("addHop").onclick = ()=>{ collect(); draft.hops.push({user:"",host:"",port:undefined}); renderDetail(); };
  const adv = document.getElementById("advKey"); adv.onchange = ()=>{ if(!adv.value) return; collect(); draft.advanced.push({keyword:adv.value,value:""}); renderDetail(); };
  const fpw = document.getElementById("forgetPw"); if(fpw) fpw.onclick = ()=>{ collect(); draft.password=null; draft.hasPassword=false; renderDetail(); };
  const fvnc = document.getElementById("forgetVncPw"); if(fvnc) fvnc.onclick = ()=>{ collect(); draft.vncPassword=null; draft.hasVncPassword=false; renderDetail(); };
  document.querySelectorAll("#authSeg .seg-btn").forEach(b=> b.onclick = ()=>{ collect(); draft._auth = b.getAttribute("data-m"); renderDetail(); });
  const tog = document.getElementById("pwToggle"); if(tog) tog.onclick = ()=>{ const i=document.getElementById("pwInput"); const show=i.type==="password"; i.type=show?"text":"password"; tog.textContent=show?"Hide":"Show"; };
  const vncTog = document.getElementById("vncPwToggle"); if(vncTog) vncTog.onclick = ()=>{ const i=document.getElementById("vncPwInput"); const show=i.type==="password"; i.type=show?"text":"password"; vncTog.textContent=show?"Hide":"Show"; };
  document.querySelectorAll(".h-del").forEach(b=> b.onclick = (e)=>{ collect(); const i=Number(e.target.closest(".hoprow").getAttribute("data-i")); draft.hops.splice(i,1); renderDetail(); });
  document.querySelectorAll(".a-del").forEach(b=> b.onclick = (e)=>{ collect(); const i=Number(e.target.closest(".advrow").getAttribute("data-i")); draft.advanced.splice(i,1); renderDetail(); });
  // Mirror every keystroke straight into the draft so an in-flight password can
  // never be lost by a handler that re-renders before calling collect(). This
  // makes the value durable regardless of ordering; restorePasswords() then
  // re-applies it to the freshly rendered inputs.
  const pwLive = document.getElementById("pwInput");
  if(pwLive){ pwLive.addEventListener("input", ()=>{ draft.password = pwLive.value.length ? pwLive.value : undefined; }); }
  const vncLive = document.getElementById("vncPwInput");
  if(vncLive){ vncLive.addEventListener("input", ()=>{ draft.vncPassword = vncLive.value.length ? vncLive.value : undefined; }); }
  document.querySelectorAll(".hoprow").forEach(r=>{
    const i = Number(r.getAttribute("data-i"));
    const el = r.querySelector(".h-pw");
    if(el){ el.addEventListener("input", ()=>{ if(draft.hops[i]){ draft.hops[i].password = el.value.length ? el.value : undefined; } }); }
  });
  restorePasswords();
}

// The detail pane is re-rendered from scratch (innerHTML) whenever a hop or
// advanced directive is added/removed or the auth method changes. Password
// inputs are always emitted with an empty value so a stored secret is never
// written into the HTML string. That means an in-flight password the user
// typed but has not saved yet would be wiped on the next re-render (and, worse,
// lost on Save because collect() would then read the blank field). Re-apply any
// value that collect() has already captured into the draft so typing survives
// adding a hop. Only genuinely typed values (non-empty strings) are restored;
// a saved-but-untyped secret stays blank behind its "Saved - type to replace"
// placeholder, and a forgotten one (null) stays blank too.
function restorePasswords(){
  const d = document.getElementById("detail");
  if(!d){ return; }
  const pw = d.querySelector('#pwInput');
  if(pw && typeof draft.password === "string" && draft.password.length){ pw.value = draft.password; }
  const vnc = d.querySelector('#vncPwInput');
  if(vnc && typeof draft.vncPassword === "string" && draft.vncPassword.length){ vnc.value = draft.vncPassword; }
  d.querySelectorAll(".hoprow").forEach(r=>{
    const i = Number(r.getAttribute("data-i"));
    const hop = draft.hops[i];
    const el = r.querySelector(".h-pw");
    if(el && hop && typeof hop.password === "string" && hop.password.length){ el.value = hop.password; }
  });
}

document.getElementById("add").onclick = addHost;
document.getElementById("open").onclick = ()=> send({type:"openFile"});
document.getElementById("search").addEventListener("input", e=>{ filter = e.target.value; renderList(); });
window.addEventListener("message", e=>{
  if(e.data.type==="data"){ hosts = e.data.hosts; groups = e.data.groups||[]; defaultKeys = e.data.defaultIdentityFiles||[]; availKeys = e.data.availableKeys||[];
    if(e.data.focusAlias && hosts.find(h=>h.alias===e.data.focusAlias)){
      selectHost(e.data.focusAlias);
      return;
    }
    if(sel && !hosts.find(h=>h.alias===sel)) sel=null;
    if(sel) selectHost(sel); else { renderList(); if(!draft) renderDetail(); }
  } else if(e.data.type==="activeForwards"){
    activeMap = e.data.map || {};
    renderActive();
  }
});
send({type:"ready"});
</script></body></html>`;
  }
}

const STYLE = `
*{box-sizing:border-box}
body{font-family:var(--vscode-font-family);color:var(--vscode-foreground);margin:0;font-size:13px}
#app{display:flex;height:100vh}

/* Sidebar */
#side{width:280px;min-width:240px;border-right:1px solid var(--vscode-panel-border);display:flex;flex-direction:column;background:var(--vscode-sideBar-background)}
.side-head{padding:12px;border-bottom:1px solid var(--vscode-panel-border)}
.title{font-size:11px;text-transform:uppercase;letter-spacing:.08em;opacity:.7;margin-bottom:8px}
.toolbar{display:flex;gap:8px;margin-bottom:8px}
.search{width:100%;padding:6px 8px;border-radius:4px;border:1px solid var(--vscode-input-border);background:var(--vscode-input-background);color:var(--vscode-input-foreground)}
.list{overflow:auto;flex:1;padding:6px}
.group{display:flex;align-items:center;gap:6px;padding:6px;cursor:pointer;font-size:11px;text-transform:uppercase;letter-spacing:.06em;opacity:.85}
.group .chev{width:10px;display:inline-block}
.group .gname{flex:1;font-weight:600}
.group .count{opacity:.6}
.group-items{display:flex;flex-direction:column;gap:2px;margin:0 0 6px 4px}
.item{padding:7px 9px;border-radius:6px;cursor:pointer;border:1px solid transparent}
.item:hover{background:var(--vscode-list-hoverBackground)}
.item.sel{background:var(--vscode-list-activeSelectionBackground);color:var(--vscode-list-activeSelectionForeground);border-color:var(--vscode-focusBorder)}
.item .row{display:flex;align-items:center;gap:6px}
.item .alias{font-weight:600;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.item .sub{font-size:11px;opacity:.65;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tag{font-size:10px;padding:1px 7px;border-radius:10px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground)}
.tag.live{background:var(--vscode-testing-iconPassed,#2e7d32);color:#fff}
.active-conn{border:1px solid var(--vscode-panel-border);border-radius:6px;padding:12px;margin-bottom:14px;background:var(--vscode-editorWidget-background,rgba(127,127,127,.06))}
.active-grid{display:flex;gap:24px;flex-wrap:wrap;margin-top:6px}
.active-grid>div{display:flex;flex-direction:column;gap:2px}
.active-k{font-size:11px;opacity:.7}
.active-v{font-family:var(--vscode-editor-font-family,monospace);font-size:12.5px}

/* Detail */
.detail{flex:1;overflow:auto;padding:0 28px 28px}
.empty{opacity:.6;padding:48px;text-align:center}
.empty.small{padding:16px;text-align:left}
.dhead{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 0;border-bottom:1px solid var(--vscode-panel-border);position:sticky;top:0;background:var(--vscode-editor-background);z-index:5}
.dtitle{display:flex;align-items:baseline;gap:10px;min-width:0}
.dtitle h2{font-size:16px;margin:0}
.dsub{opacity:.55;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dactions{display:flex;gap:8px;flex-shrink:0}

/* Sections */
.sec{padding:20px 0;border-top:1px solid var(--vscode-panel-border)}
.sec:first-of-type{border-top:0}
.sec-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:16px}
.sec-titles{min-width:0}
.sec-head h3{margin:0;font-size:11px;text-transform:uppercase;letter-spacing:.08em;opacity:.85}
.sec-desc{margin:5px 0 0;font-size:12px;opacity:.65;max-width:540px;line-height:1.45}

/* Fields */
.field{margin-bottom:16px;max-width:540px}
.field-label{display:block;font-size:13px;margin-bottom:3px}
.field-desc{font-size:11.5px;opacity:.62;margin:0 0 7px;line-height:1.45}
.field-note{display:flex;align-items:center;gap:8px;margin-top:8px;font-size:11.5px}
input,select{width:100%;background:var(--vscode-input-background);color:var(--vscode-input-foreground);border:1px solid var(--vscode-input-border);padding:6px 9px;border-radius:4px;font-size:13px}
input:focus,select:focus{outline:1px solid var(--vscode-focusBorder);border-color:var(--vscode-focusBorder)}
input::placeholder{color:var(--vscode-input-placeholderForeground)}

/* Segmented control */
.seg{display:inline-flex;border:1px solid var(--vscode-input-border);border-radius:5px;overflow:hidden;margin-bottom:8px}
.seg-btn{width:auto;background:transparent;color:var(--vscode-foreground);border:0;border-right:1px solid var(--vscode-input-border);padding:6px 14px;cursor:pointer;font-size:12px}
.seg-btn:last-child{border-right:0}
.seg-btn:hover:not(.on){background:var(--vscode-toolbar-hoverBackground)}
.seg-btn.on{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}

/* Password row */
.pw-row{display:flex;gap:8px}
.pw-row input{flex:1}
.linkbtn{background:transparent;border:0;color:var(--vscode-textLink-foreground);cursor:pointer;padding:0;font-size:11.5px;text-decoration:underline}
.linkbtn:hover{color:var(--vscode-textLink-activeForeground)}

/* Advanced/collapsible blocks */
.adv-block{max-width:560px;border:1px solid var(--vscode-input-border);border-radius:6px;background:var(--vscode-editorWidget-background,var(--vscode-editor-background));padding:0 10px}
.adv-block summary{cursor:pointer;list-style:none;padding:10px 2px;font-size:12px;font-weight:600;outline:none}
.adv-block summary::-webkit-details-marker{display:none}
.adv-block summary::before{content:"\u25B6";display:inline-block;margin-right:6px;opacity:.7;transition:transform .15s ease}
.adv-block[open] summary::before{transform:rotate(90deg)}
.adv-content{padding:6px 2px 2px}

/* Jump chain */
.flow{display:flex;align-items:stretch;flex-wrap:wrap;gap:6px 0;margin-bottom:16px}
.node{display:flex;align-items:center;gap:9px;padding:7px 13px 7px 8px;border-radius:9px;border:1px solid var(--vscode-input-border);background:var(--vscode-editorWidget-background,var(--vscode-editor-background))}
.node-num{display:flex;align-items:center;justify-content:center;width:20px;height:20px;border-radius:50%;font-size:11px;font-weight:600;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground);flex-shrink:0}
.node-body{display:flex;flex-direction:column;line-height:1.2}
.node-label{font-size:12.5px;font-weight:600;white-space:nowrap}
.node-sub{font-size:10px;opacity:.55;white-space:nowrap}
.node.me{border-style:dashed;opacity:.9}
.node.dest{border-color:var(--vscode-focusBorder)}
.node.dest .node-num{background:var(--vscode-focusBorder);color:var(--vscode-button-foreground)}
.link{align-self:center;width:26px;height:2px;background:linear-gradient(90deg,var(--vscode-input-border),var(--vscode-focusBorder));flex-shrink:0;position:relative;opacity:.8}
.link::after{content:"";position:absolute;right:-1px;top:-3px;border:4px solid transparent;border-left-color:var(--vscode-focusBorder)}
.hophead{display:grid;grid-template-columns:1fr 14px 1.5fr .7fr 1.2fr 30px;gap:8px;font-size:11px;opacity:.6;margin-bottom:5px;padding:0 2px}
.hoprow{display:grid;grid-template-columns:1fr 14px 1.5fr .7fr 1.2fr 30px;gap:8px;align-items:center;margin-bottom:7px}
.hoprow .at{text-align:center;opacity:.5}

/* Port forwarding */
.lf-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px;max-width:560px;margin-bottom:16px;align-items:end}
.lf-grid .field{margin-bottom:0;display:flex;flex-direction:column;height:100%}
.lf-grid .field input{margin-top:auto}

/* Advanced */
.advwrap{margin-bottom:9px}
.advrow{display:grid;grid-template-columns:1fr 1.6fr 30px;gap:8px}
.adv-hint{font-size:11px;opacity:.6;margin:4px 0 0 2px;line-height:1.4}
.adder select{width:auto;min-width:170px}
.iconbtn{background:transparent;border:1px solid var(--vscode-input-border);border-radius:4px;cursor:pointer;color:var(--vscode-foreground);height:30px;width:30px;padding:0}
.iconbtn:hover{background:var(--vscode-toolbar-hoverBackground)}

/* Buttons */
.btn{border:0;border-radius:5px;padding:6px 14px;cursor:pointer;font-size:12px;display:inline-flex;align-items:center;gap:5px;white-space:nowrap}
.btn .ico{font-weight:700}
.btn.small{padding:4px 11px;font-size:11px}
.btn.primary{background:var(--vscode-button-background);color:var(--vscode-button-foreground)}
.btn.primary:hover{background:var(--vscode-button-hoverBackground)}
.btn.ghost{background:transparent;border:1px solid var(--vscode-input-border);color:var(--vscode-foreground)}
.btn.ghost:hover{background:var(--vscode-toolbar-hoverBackground)}
.btn.danger{background:transparent;border:1px solid var(--vscode-input-border);color:var(--vscode-errorForeground,#f48771)}
.btn.danger:hover{background:var(--vscode-inputValidation-errorBackground,rgba(190,17,0,.12));border-color:var(--vscode-inputValidation-errorBorder,#be1100)}
`;
