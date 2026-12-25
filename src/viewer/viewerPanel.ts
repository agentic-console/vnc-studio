import * as crypto from "crypto";
import * as vscode from "vscode";
import { DisplayDirection, DisplayMoveResult, describeDisplayMove } from "./displayLayout";
import { DisplayMover } from "./displayMover";

export type ViewerMessage =
  | { type: "ready"; focused?: boolean; width?: number; height?: number; fills?: boolean }
  | { type: "windowState"; focused?: boolean; width?: number; height?: number; fills?: boolean }
  | { type: "status"; status: string; message: string }
  | { type: "clipboard"; text: string }
  | { type: "requestClipboard" }
  | { type: "activity" }
  | { type: "screenshot"; dataUrl: string }
  | { type: "desktopname"; name: string }
  | { type: "disconnected"; clean: boolean }
  | { type: "reconnectRequest" }
  | { type: "disconnectRequest" }
  | { type: "fullScreenRequest" }
  | { type: "displayMoveRequest"; direction: DisplayDirection }
  | { type: "viewState"; viewOnly: boolean; scaling: string }
  | { type: "titleStripHintShown" }
  | { type: "hideTitleStripRequest" }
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
  /** Keep the full screen and display shortcuts local instead of sending them to the remote. */
  localShortcuts?: boolean;
}

const SCALING_MODES = ["fit", "remote", "none"];
const TITLE_STRIP_HINT_KEY = "vncStudio.titleStripHintCount";
const TITLE_STRIP_HINT_LIMIT = 3;
// Ignores the second of two near-simultaneous requests (webview key handler plus keybinding).
const TOGGLE_COOLDOWN_MS = 500;
// How long after a full screen change a webview reload counts as expected.
const RELOAD_GRACE_MS = 5000;
// How long the viewer's new window gets to take keyboard focus, and then to grow.
const FOCUS_WAIT_MS = 3000;
const RESIZE_WAIT_MS = 3000;

interface WindowSize {
  width: number;
  height: number;
  /** At least as large as the screen it is on. */
  fills: boolean;
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const MAC = process.platform === "darwin";
const KEY_FULL_SCREEN = MAC ? "Ctrl+Cmd+F" : "Ctrl+Alt+Enter";
const KEY_PREVIOUS_DISPLAY = MAC ? "Ctrl+Cmd+Left" : "Ctrl+Alt+Left";
const KEY_NEXT_DISPLAY = MAC ? "Ctrl+Cmd+Right" : "Ctrl+Alt+Right";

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
  private fullScreen = false;
  private transitioning = false;
  private lastToggle = 0;
  private reloadExpectedUntil = 0;
  private homeColumn: vscode.ViewColumn = vscode.ViewColumn.One;
  /** Reported by the viewer: its document, and so its window, has keyboard focus. */
  private viewerFocused = false;
  /** Reported by the viewer: the outer size of the window it is in, when known. */
  private viewerWindow: WindowSize | undefined;
  /** Set while the viewer changes windows; reports from the document being replaced are stale. */
  private awaitingReload = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly info: ViewerInfo,
    private readonly displays: DisplayMover
  ) {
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
      (msg: ViewerMessage) => this.handleMessage(msg),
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

  /** Messages the panel answers itself; everything else goes to the session owner. */
  private handleMessage(msg: ViewerMessage): void {
    switch (msg.type) {
      case "ready":
        this.awaitingReload = false;
        this.noteWindowState(msg);
        this.messageHandler?.(msg);
        return;
      case "windowState":
        if (!this.awaitingReload) {
          this.noteWindowState(msg);
        }
        return;
      case "fullScreenRequest":
        void this.toggleFullScreen();
        return;
      case "displayMoveRequest":
        if (msg.direction === "next" || msg.direction === "previous") {
          void this.moveToDisplay(msg.direction);
        }
        return;
      case "viewState":
        this.info.viewOnly = msg.viewOnly === true;
        if (SCALING_MODES.includes(msg.scaling)) {
          this.info.scaling = msg.scaling;
        }
        return;
      case "titleStripHintShown":
        void this.context.globalState.update(TITLE_STRIP_HINT_KEY, this.titleStripHintCount() + 1);
        return;
      case "hideTitleStripRequest":
        void this.hideTitleStrip();
        return;
      default:
        this.messageHandler?.(msg);
    }
  }

  private noteWindowState(state: { focused?: boolean; width?: number; height?: number; fills?: boolean }): void {
    this.viewerFocused = state.focused === true;
    const { width, height } = state;
    const known = typeof width === "number" && typeof height === "number" && width > 0 && height > 0;
    this.viewerWindow = known ? { width, height, fills: state.fills === true } : undefined;
  }

  /** The viewer's window is full screen now, judged against its size before the command. */
  private viewerWindowWentFullScreen(before: WindowSize): boolean {
    const now = this.viewerWindow;
    return !!now && (now.fills || now.width > before.width * 1.03 || now.height > before.height * 1.03);
  }

  private async waitFor(check: () => boolean, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (!check() && Date.now() < deadline) {
      await delay(50);
    }
    return check();
  }

  /** Everything a freshly loaded webview needs to pick up where the last one stopped. */
  private viewerState(url: string): Record<string, unknown> {
    return {
      url,
      viewOnly: this.info.viewOnly,
      scaling: this.info.scaling,
      autoClipboard: this.info.autoClipboard !== false,
      layout: this.layout(),
    };
  }

  private layout(): Record<string, unknown> {
    return {
      fullScreen: this.fullScreen,
      mac: MAC,
      localShortcuts: this.info.localShortcuts !== false,
      offerHideTitleStrip: this.canOfferHideTitleStrip(),
    };
  }

  startConnect(url: string): void {
    this.post({ type: "connect", ...this.viewerState(url) });
  }

  get isFullScreen(): boolean {
    return this.fullScreen;
  }

  /** True while a full screen change is reloading the webview, so the brief drop is not a lost connection. */
  get expectsReload(): boolean {
    return Date.now() < this.reloadExpectedUntil;
  }

  /** Whether the reload that just happened came from a full screen change; clears the expectation. */
  takeExpectedReload(): boolean {
    const expected = this.expectsReload;
    this.reloadExpectedUntil = 0;
    return expected;
  }

  /**
   * Full screen moves the viewer into its own floating window and makes that
   * window full screen, so the desktop covers the monitor instead of sharing it
   * with the editor. VS Code reloads a webview that changes windows, so the
   * session owner resumes the connection when the new webview reports ready.
   */
  async toggleFullScreen(): Promise<void> {
    if (this.transitioning || Date.now() - this.lastToggle < TOGGLE_COOLDOWN_MS) {
      return;
    }
    this.transitioning = true;
    this.reloadExpectedUntil = Date.now() + RELOAD_GRACE_MS;
    try {
      if (this.fullScreen) {
        this.fullScreen = false;
        // Revealing in a main window column also closes the emptied floating window.
        this.panel.reveal(this.homeColumn, false);
      } else {
        this.homeColumn = this.panel.viewColumn ?? vscode.ViewColumn.One;
        // Set first: the webview reloads during the move and asks for its layout.
        this.fullScreen = true;
        this.awaitingReload = true;
        this.viewerFocused = false;
        this.panel.reveal(undefined, false);
        await vscode.commands.executeCommand("workbench.action.moveEditorToNewWindow");
        this.panel.reveal(undefined, false);
        // The next two commands act on whichever window has focus, so give the new window
        // time to take it. The size check afterwards catches the case where it did not.
        const focused = await this.waitFor(() => this.viewerFocused, FOCUS_WAIT_MS);
        const windowed = this.viewerWindow;
        if (!focused && !windowed) {
          throw new Error("the viewer window did not take focus");
        }
        await vscode.commands.executeCommand("workbench.action.enableCompactAuxiliaryWindow");
        await vscode.commands.executeCommand("workbench.action.toggleFullScreen");
        // Only checked when the viewer could measure its window; otherwise assume it worked.
        if (windowed && !(await this.waitFor(() => this.viewerWindowWentFullScreen(windowed), RESIZE_WAIT_MS))) {
          // The command went to some other window. Sending it again undoes it there.
          await vscode.commands.executeCommand("workbench.action.toggleFullScreen");
          throw new Error("another window had focus");
        }
      }
    } catch (err) {
      // Put the viewer back in its tab rather than leave it stranded in a small window.
      this.fullScreen = false;
      this.reloadExpectedUntil = Date.now() + RELOAD_GRACE_MS;
      this.panel.reveal(this.homeColumn, false);
      const message = err instanceof Error ? err.message : String(err);
      vscode.window.showWarningMessage(
        `VNC Studio: could not enter full screen - ${message}. Click the viewer and try again.`
      );
    } finally {
      this.awaitingReload = false;
      this.transitioning = false;
      this.lastToggle = Date.now();
    }
    this.post({ type: "layout", layout: this.layout() });
  }

  /** Move the full screen viewer to the neighbouring display and tell the user where it landed. */
  async moveToDisplay(direction: DisplayDirection): Promise<void> {
    const result = await this.runDisplayMove(direction);
    this.post({ type: "toast", message: describeDisplayMove(result, direction, process.platform) });
  }

  private async runDisplayMove(direction: DisplayDirection): Promise<DisplayMoveResult> {
    if (!this.fullScreen) {
      return { status: "windowed" };
    }
    if (this.transitioning) {
      return { status: "failed", message: "another change is still in progress" };
    }
    this.transitioning = true;
    try {
      this.panel.reveal(undefined, false);
      // Everything below acts on the focused window, so it must be the viewer's.
      if (!(await this.waitFor(() => this.viewerFocused, 1000))) {
        return { status: "failed", message: "click the viewer first" };
      }
      const plan = await this.displays.plan(direction);
      if (!("rect" in plan)) {
        return plan;
      }
      // A full screen window ignores moves, so leave full screen, move, and re-enter.
      await vscode.commands.executeCommand("workbench.action.toggleFullScreen");
      try {
        return await this.displays.apply(plan);
      } finally {
        await vscode.commands.executeCommand("workbench.action.toggleFullScreen");
      }
    } catch (err) {
      return { status: "failed", message: err instanceof Error ? err.message : String(err) };
    } finally {
      this.transitioning = false;
    }
  }

  private titleStripHintCount(): number {
    return this.context.globalState.get<number>(TITLE_STRIP_HINT_KEY, 0);
  }

  /** VS Code keeps a thin title strip in full screen unless this window setting says otherwise. */
  private canOfferHideTitleStrip(): boolean {
    const visibility = vscode.workspace.getConfiguration("window").get<string>("customTitleBarVisibility");
    return visibility === "auto" && this.titleStripHintCount() < TITLE_STRIP_HINT_LIMIT;
  }

  private async hideTitleStrip(): Promise<void> {
    try {
      await vscode.workspace
        .getConfiguration("window")
        .update("customTitleBarVisibility", "windowed", vscode.ConfigurationTarget.Global);
      await this.context.globalState.update(TITLE_STRIP_HINT_KEY, TITLE_STRIP_HINT_LIMIT);
      this.post({ type: "toast", message: "Done. The title strip is hidden the next time you enter full screen." });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.post({ type: "toast", message: `Could not change the setting: ${message}` });
    }
  }

  reconnect(url: string, message?: string): void {
    this.post({ type: "reconnect", message, ...this.viewerState(url) });
  }

  sendClipboard(text: string): void {
    this.post({ type: "clipboardContent", text });
  }

  sendCtrlAltDel(): void {
    this.post({ type: "sendCtrlAltDel" });
  }

  setViewOnly(value: boolean): void {
    this.info.viewOnly = value;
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
  <title>VNC Studio</title>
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
        <button id="btn-fullscreen" type="button" title="Full screen (${KEY_FULL_SCREEN})" aria-label="Enter full screen" aria-keyshortcuts="${ariaKeys(KEY_FULL_SCREEN)}">${svgIcon("fullscreen")}<span class="lbl">Full screen</span></button>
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
      <div id="fsbar" role="toolbar" aria-label="Full screen controls">
        <span id="fs-dot" aria-hidden="true"></span>
        <span id="fs-name"></span>
        <button id="fs-prev" type="button" title="Move to the display on the left (${KEY_PREVIOUS_DISPLAY})" aria-label="Move to the display on the left" aria-keyshortcuts="${ariaKeys(KEY_PREVIOUS_DISPLAY)}">${svgIcon("left")}</button>
        <button id="fs-next" type="button" title="Move to the display on the right (${KEY_NEXT_DISPLAY})" aria-label="Move to the display on the right" aria-keyshortcuts="${ariaKeys(KEY_NEXT_DISPLAY)}">${svgIcon("right")}</button>
        <button id="fs-exit" type="button" title="Exit full screen (${KEY_FULL_SCREEN})" aria-label="Exit full screen" aria-keyshortcuts="${ariaKeys(KEY_FULL_SCREEN)}">${svgIcon("exitFullscreen")}<span class="lbl">Exit full screen</span></button>
        <button id="fs-disconnect" type="button" title="Disconnect" aria-label="Disconnect">${svgIcon("power")}</button>
      </div>
      <div id="toast" role="status" aria-live="polite">
        <span id="toast-text"></span>
        <button id="toast-action" type="button" hidden></button>
      </div>
    </div>
  </div>
  <script type="module" nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }
}

function getNonce(): string {
  return crypto.randomBytes(16).toString("hex");
}

/** "Ctrl+Alt+Enter" to the aria-keyshortcuts form "Control+Alt+Enter". */
function ariaKeys(shortcut: string): string {
  return shortcut.replace("Ctrl", "Control").replace("Cmd", "Meta").replace("Left", "ArrowLeft").replace("Right", "ArrowRight");
}

/**
 * Static, dependency-free line icons drawn with the current text colour. The
 * markup is constant (no external input), so it is safe to inline in the HTML.
 */
const ICON_PATHS: Record<string, string> = {
  eye: '<path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8Z"/><circle cx="8" cy="8" r="2"/>',
  fullscreen: '<path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4"/>',
  exitFullscreen: '<path d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4"/>',
  left: '<path d="M10 3 5 8l5 5"/>',
  right: '<path d="m6 3 5 5-5 5"/>',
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
