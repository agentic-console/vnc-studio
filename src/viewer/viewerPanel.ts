import * as vscode from "vscode";

export type ViewerMessage =
  | { type: "ready" }
  | { type: "status"; status: string; message: string }
  | { type: "clipboard"; text: string }
  | { type: "requestClipboard" }
  | { type: "activity" }
  | { type: "screenshot"; dataUrl: string }
  | { type: "desktopname"; name: string }
  | { type: "disconnected"; clean: boolean }
  | { type: "reconnectRequest" }
  | { type: "disconnectRequest" }
  | { type: "expandView" }
  | { type: "collapseView" }
  | { type: "log"; level: string; message: string };

export interface ViewerInfo {
  host: string;
  port: number;
  viewOnly: boolean;
  scaling: string;
  /** Optional friendly title (profile name) shown on the tab. */
  title?: string;
  /** Show the Ctrl+Alt+Del toolbar button (opt-in). */
  showCtrlAltDel?: boolean;
  /** Automatically forward the local clipboard to the remote on focus/paste. */
  autoClipboard?: boolean;
}

/**
 * Owns the webview panel that hosts the noVNC viewer and brokers messages
 * between the webview and the extension host.
 */
export class ViewerPanel {
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private messageHandler: ((msg: ViewerMessage) => void) | undefined;
  private onDisposeHandler: (() => void) | undefined;
  private viewStateHandler: ((active: boolean) => void) | undefined;

  constructor(private readonly context: vscode.ExtensionContext, private readonly info: ViewerInfo) {
    this.panel = vscode.window.createWebviewPanel(
      "vncStudio.viewer",
      info.title ?? `VNC: ${info.host}:${info.port}`,
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "media")],
      }
    );

    this.panel.webview.html = this.buildHtml(this.panel.webview);

    this.panel.webview.onDidReceiveMessage(
      (msg: ViewerMessage) => {
        if (msg.type === "expandView" || msg.type === "collapseView") {
          void this.handleExpand(msg.type === "expandView");
          return;
        }
        this.messageHandler?.(msg);
      },
      undefined,
      this.disposables
    );

    this.panel.onDidChangeViewState(
      (e) => this.viewStateHandler?.(e.webviewPanel.active),
      undefined,
      this.disposables
    );

    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
  }

  onMessage(handler: (msg: ViewerMessage) => void): void {
    this.messageHandler = handler;
  }

  onDidDispose(handler: () => void): void {
    this.onDisposeHandler = handler;
  }

  onDidChangeViewState(handler: (active: boolean) => void): void {
    this.viewStateHandler = handler;
  }

  get active(): boolean {
    return this.panel.active;
  }

  setTitle(title: string): void {
    this.panel.title = title;
  }

  reveal(): void {
    this.panel.reveal();
  }

  private post(message: unknown): void {
    void this.panel.webview.postMessage(message);
  }

  startConnect(url: string): void {
    this.post({
      type: "connect",
      url,
      viewOnly: this.info.viewOnly,
      scaling: this.info.scaling,
      autoClipboard: this.info.autoClipboard !== false,
    });
  }

  /**
   * Toggle an expanded layout that fills the whole monitor. We enter native
   * full screen (so the session spans the display, not just the editor tab) and
   * also hide the surrounding VS Code chrome. Collapsing reverses both toggles.
   * Pressing Esc in the webview posts collapseView, which routes back here.
   */
  private expandedLayout = false;
  private async handleExpand(expand: boolean): Promise<void> {
    if (expand === this.expandedLayout) {
      return;
    }
    this.expandedLayout = expand;
    if (expand) {
      this.panel.reveal(undefined, false);
      await vscode.commands.executeCommand("workbench.action.maximizeEditorHideSidebar");
      await vscode.commands.executeCommand("workbench.action.toggleFullScreen");
    } else {
      await vscode.commands.executeCommand("workbench.action.toggleFullScreen");
      await vscode.commands.executeCommand("workbench.action.maximizeEditorHideSidebar");
    }
  }

  reconnect(url: string): void {
    this.post({ type: "reconnect", url });
  }

  sendClipboard(text: string): void {
    this.post({ type: "clipboardContent", text });
  }

  sendCtrlAltDel(): void {
    this.post({ type: "sendCtrlAltDel" });
  }

  setViewOnly(value: boolean): void {
    this.post({ type: "setViewOnly", value });
  }

  showOverlay(message: string, busy = false): void {
    this.post({ type: "overlay", message, busy });
  }

  stop(message: string): void {
    this.post({ type: "disconnect", message });
  }

  dispose(): void {
    this.onDisposeHandler?.();
    this.onDisposeHandler = undefined;
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
    this.panel.dispose();
  }

  private buildHtml(webview: vscode.Webview): string {
    const nonce = getNonce();
    const scriptUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "viewer.js")
    );
    const styleUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "viewer.css")
    );
    const csp = [
      "default-src 'none'",
      `img-src ${webview.cspSource} data: blob:`,
      `style-src ${webview.cspSource}`,
      `font-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
      "connect-src ws://127.0.0.1:* ws://localhost:*",
    ].join("; ");

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="stylesheet" href="${styleUri}" />
  <title>Vnc Studio</title>
</head>
<body>
  <div id="app">
    <div id="toolbar" role="toolbar" aria-label="VNC session controls">
      <div class="tgroup">
        <button id="btn-viewonly" type="button" aria-pressed="false" title="Toggle view-only" aria-label="Toggle view-only mode">${svgIcon("eye")}<span class="lbl">View only</span></button>
        <label class="sr-only" for="sel-scaling">Scaling mode</label>
        <select id="sel-scaling" title="Scaling mode" aria-label="Scaling mode">
          <option value="fit">Fit (scale local)</option>
          <option value="remote">Resize remote</option>
          <option value="none">Actual size</option>
        </select>
        <button id="btn-fullscreen" type="button" aria-pressed="false" title="Toggle fullscreen" aria-label="Toggle fullscreen">${svgIcon("fullscreen")}<span class="lbl">Fullscreen</span></button>
        <button id="btn-expand" type="button" aria-pressed="false" title="Expanded view (Esc to exit)" aria-label="Expanded view">${svgIcon("expand")}<span class="lbl">Expand</span></button>
      </div>
      <div class="tgroup">
        ${this.info.showCtrlAltDel ? `<button id="btn-cad" type="button" title="Send Ctrl+Alt+Del" aria-label="Send Control Alt Delete" disabled>${svgIcon("keyboard")}<span class="lbl">Ctrl+Alt+Del</span></button>` : ""}
        ${this.info.autoClipboard === false ? `<button id="btn-clipboard" type="button" title="Send local clipboard to remote" aria-label="Send local clipboard to remote" disabled>${svgIcon("clipboard")}<span class="lbl">Send clipboard</span></button>` : ""}
        <button id="btn-screenshot" type="button" title="Capture a screenshot" aria-label="Capture a screenshot" disabled>${svgIcon("camera")}<span class="lbl">Screenshot</span></button>
      </div>
      <span class="spacer"></span>
      <div id="status" role="status" aria-live="polite">
        <span id="status-dot" aria-hidden="true"></span>
        <span id="status-text">Idle</span>
        <span id="session-name"></span>
        <span id="latency"></span>
      </div>
      <div class="tgroup">
        <button id="btn-reconnect" type="button" title="Reconnect" aria-label="Reconnect">${svgIcon("refresh")}<span class="lbl">Reconnect</span></button>
        <button id="btn-disconnect" type="button" title="Disconnect" aria-label="Disconnect">${svgIcon("power")}<span class="lbl">Disconnect</span></button>
      </div>
    </div>
    <div id="screen" tabindex="0" aria-label="Remote desktop">
      <div id="overlay" role="alert">
        <div id="spinner" class="spinner"></div>
        <div id="overlay-message" class="message">Initializing...</div>
      </div>
      <button id="btn-restore" type="button" title="Exit fullscreen" aria-label="Exit fullscreen">Exit fullscreen</button>
      <div id="esc-hint" aria-hidden="true">Press Esc to exit full screen</div>
    </div>
  </div>
  <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function getNonce(): string {
  let text = "";
  const possible = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  for (let i = 0; i < 32; i++) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

/**
 * Static, dependency-free line icons drawn with the current text colour. The
 * markup is constant (no external input), so it is safe to inline in the HTML.
 */
const ICON_PATHS: Record<string, string> = {
  eye: '<path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8Z"/><circle cx="8" cy="8" r="2"/>',
  fullscreen: '<path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"/>',
  expand: '<path d="M9.5 2H14v4.5M6.5 14H2V9.5M14 2l-5 5M2 14l5-5"/>',
  keyboard: '<rect x="1" y="4" width="14" height="8" rx="1.2"/><path d="M4 7h0M7 7h0M10 7h0M12.5 7h0M4 9.5h6"/>',
  clipboard: '<rect x="4" y="2.5" width="8" height="11" rx="1"/><path d="M6 2.5V2a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v.5M6.5 8.5h3M8 7v3"/>',
  camera: '<path d="M2 5h2l1-1.5h6L12 5h2a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z"/><circle cx="8" cy="9" r="2.4"/>',
  refresh: '<path d="M13.5 8a5.5 5.5 0 1 1-1.7-3.98M13.5 2v3h-3"/>',
  power: '<path d="M8 1.5v6M4.4 4.1a5 5 0 1 0 7.2 0"/>',
};

function svgIcon(name: string): string {
  const paths = ICON_PATHS[name] || "";
  return `<span class="ico" aria-hidden="true"><svg viewBox="0 0 16 16" focusable="false">${paths}</svg></span>`;
}
