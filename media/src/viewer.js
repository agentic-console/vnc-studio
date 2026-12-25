// VNC Studio viewer. Runs inside the VS Code webview. It owns the noVNC RFB
// client and bridges user-interface actions to and from the extension host.
import RFB from "@novnc/novnc";

const vscode = acquireVsCodeApi();

const els = {
  screen: document.getElementById("screen"),
  overlay: document.getElementById("overlay"),
  overlayMessage: document.getElementById("overlay-message"),
  spinner: document.getElementById("spinner"),
  statusDot: document.getElementById("status-dot"),
  statusText: document.getElementById("status-text"),
  sessionName: document.getElementById("session-name"),
  latency: document.getElementById("latency"),
  btnViewOnly: document.getElementById("btn-viewonly"),
  selScaling: document.getElementById("sel-scaling"),
  btnFullscreen: document.getElementById("btn-fullscreen"),
  btnCad: document.getElementById("btn-cad"),
  btnClipboard: document.getElementById("btn-clipboard"),
  btnScreenshot: document.getElementById("btn-screenshot"),
  btnReconnect: document.getElementById("btn-reconnect"),
  btnDisconnect: document.getElementById("btn-disconnect"),
  fsBar: document.getElementById("fsbar"),
  fsDot: document.getElementById("fs-dot"),
  fsName: document.getElementById("fs-name"),
  fsPrev: document.getElementById("fs-prev"),
  fsNext: document.getElementById("fs-next"),
  fsExit: document.getElementById("fs-exit"),
  fsDisconnect: document.getElementById("fs-disconnect"),
  toast: document.getElementById("toast"),
  toastText: document.getElementById("toast-text"),
  toastAction: document.getElementById("toast-action"),
};

let rfb = null;
let currentUrl = null;
let viewOnly = false;
let scaling = "fit";
let lastActivitySent = 0;
let connected = false;
let connectedSince = 0;
let timerHandle = null;
let autoClipboard = true;
let desktopName = "";
let layout = { fullScreen: false, mac: false, localShortcuts: true, offerHideTitleStrip: false };
let barTimer = null;
let toastTimer = null;
let toastRun = null;

function log(level, message) {
  vscode.postMessage({ type: "log", level, message });
}

// Enable or disable toolbar buttons that only make sense while connected.
function updateButtonStates() {
  const liveOnly = [els.btnCad, els.btnClipboard, els.btnScreenshot].filter(Boolean);
  for (const btn of liveOnly) {
    btn.disabled = !connected;
  }
  // Reconnect/disconnect remain available so the user can recover or close.
  els.btnReconnect.disabled = false;
  els.btnDisconnect.disabled = false;
}

function startTimer() {
  connectedSince = Date.now();
  stopTimer();
  const tick = () => {
    const secs = Math.floor((Date.now() - connectedSince) / 1000);
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    const parts = [];
    if (h > 0) {
      parts.push(String(h).padStart(2, "0"));
    }
    parts.push(String(m).padStart(2, "0"));
    parts.push(String(s).padStart(2, "0"));
    els.latency.textContent = parts.join(":");
  };
  tick();
  timerHandle = setInterval(tick, 1000);
}

function stopTimer() {
  if (timerHandle) {
    clearInterval(timerHandle);
    timerHandle = null;
  }
}

function setOverlay(visible, message, busy) {
  if (!visible) {
    els.overlay.classList.add("hidden");
    return;
  }
  els.overlay.classList.remove("hidden");
  els.overlayMessage.textContent = message || "";
  els.spinner.style.display = busy ? "block" : "none";
}

function setStatus(status, text) {
  els.statusDot.className = "";
  els.statusDot.id = "status-dot";
  els.statusDot.classList.add(status);
  els.statusText.textContent = text;
  els.fsDot.className = status;
  els.fsName.textContent = desktopName || text;
  vscode.postMessage({ type: "status", status, message: text });
}

function applyScaling() {
  if (!rfb) {
    return;
  }
  if (scaling === "fit") {
    rfb.scaleViewport = true;
    rfb.resizeSession = false;
    rfb.clipViewport = false;
  } else if (scaling === "remote") {
    rfb.scaleViewport = false;
    rfb.resizeSession = true;
    rfb.clipViewport = false;
  } else {
    rfb.scaleViewport = false;
    rfb.resizeSession = false;
    rfb.clipViewport = true;
  }
}

function reportActivity() {
  const now = Date.now();
  if (now - lastActivitySent > 2000) {
    lastActivitySent = now;
    vscode.postMessage({ type: "activity" });
  }
}

function connect(url) {
  disconnectRfb();
  currentUrl = url;
  connected = false;
  stopTimer();
  updateButtonStates();
  setStatus("connecting", "Connecting");
  setOverlay(true, "Connecting to remote desktop...", true);

  try {
    rfb = new RFB(els.screen, url, {
      shared: true,
      wsProtocols: ["binary"],
    });
  } catch (err) {
    setStatus("error", "Failed to start");
    setOverlay(true, "Could not initialize the viewer: " + err.message, false);
    log("error", "RFB init failed: " + err.message);
    return;
  }

  rfb.background = "#000";
  rfb.viewOnly = viewOnly;
  applyScaling();

  rfb.addEventListener("connect", () => {
    connected = true;
    setStatus("connected", "Connected");
    setOverlay(false);
    updateButtonStates();
    startTimer();
    rfb.focus();
    forwardClipboard();
    log("info", "Viewer connected to remote desktop");
  });

  rfb.addEventListener("disconnect", (e) => {
    const clean = e.detail && e.detail.clean;
    connected = false;
    setStatus("error", clean ? "Disconnected" : "Connection lost");
    setOverlay(true, clean ? "Disconnected from remote desktop." : "Connection lost.", false);
    els.latency.textContent = "";
    stopTimer();
    updateButtonStates();
    vscode.postMessage({ type: "disconnected", clean: !!clean });
  });

  rfb.addEventListener("securityfailure", (e) => {
    const reason = (e.detail && e.detail.reason) || "security failure";
    log("error", "Security failure: " + reason);
    setOverlay(true, "Security failure: " + reason, false);
  });

  rfb.addEventListener("clipboard", (e) => {
    if (e.detail && typeof e.detail.text === "string") {
      vscode.postMessage({ type: "clipboard", text: e.detail.text });
    }
  });

  rfb.addEventListener("desktopname", (e) => {
    if (e.detail && e.detail.name) {
      desktopName = e.detail.name;
      els.sessionName.textContent = desktopName;
      els.fsName.textContent = desktopName;
      vscode.postMessage({ type: "desktopname", name: e.detail.name });
    }
  });
}

function disconnectRfb() {
  if (rfb) {
    try {
      rfb.disconnect();
    } catch (_e) {
      /* ignore */
    }
    rfb = null;
  }
}

function takeScreenshot() {
  const canvas = els.screen.querySelector("canvas");
  if (!canvas) {
    log("warn", "No framebuffer available for screenshot");
    return;
  }
  try {
    const dataUrl = canvas.toDataURL("image/png");
    vscode.postMessage({ type: "screenshot", dataUrl });
  } catch (err) {
    log("error", "Screenshot failed: " + err.message);
  }
}

// Toolbar wiring.
function showViewOnly() {
  els.btnViewOnly.classList.toggle("active", viewOnly);
  els.btnViewOnly.setAttribute("aria-pressed", viewOnly ? "true" : "false");
  els.btnViewOnly.title = viewOnly ? "View only (input disabled)" : "Interactive (input enabled)";
}

// The extension host keeps these so a reloaded viewer comes back the same way.
function reportViewState() {
  vscode.postMessage({ type: "viewState", viewOnly, scaling });
}

els.btnViewOnly.addEventListener("click", () => {
  viewOnly = !viewOnly;
  if (rfb) {
    rfb.viewOnly = viewOnly;
  }
  showViewOnly();
  reportViewState();
});

els.selScaling.addEventListener("change", () => {
  scaling = els.selScaling.value;
  applyScaling();
  reportViewState();
});

// ------------------------------------------------------------------
// Full screen. The extension host moves this viewer into its own full
// screen window; here we only switch chrome and offer the controls.
// ------------------------------------------------------------------
function keyLabel(key) {
  return (layout.mac ? "Ctrl+Cmd+" : "Ctrl+Alt+") + key;
}

function hideToast() {
  els.toast.classList.remove("visible");
  toastRun = null;
}

function showToast(message, action, duration) {
  els.toastText.textContent = message;
  els.toastAction.hidden = !action;
  els.toastAction.textContent = action ? action.label : "";
  toastRun = action ? action.run : null;
  els.toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, duration || 3500);
}

els.toastAction.addEventListener("click", () => {
  const run = toastRun;
  hideToast();
  if (run) {
    run();
  }
  refocus();
});

function refocus() {
  if (rfb) {
    rfb.focus();
  }
}

// The bar stays while the pointer or keyboard focus is on it, then slides away.
function showBar(holdMs) {
  const hold = holdMs || 1600;
  els.fsBar.classList.add("visible");
  clearTimeout(barTimer);
  barTimer = setTimeout(() => {
    if (els.fsBar.matches(":hover, :focus-within")) {
      showBar(hold);
    } else {
      els.fsBar.classList.remove("visible");
    }
  }, hold);
}

// The outer size is the whole window in screen units, so this holds at any zoom level.
function windowFillsScreen() {
  return window.outerWidth >= screen.width && window.outerHeight >= screen.height;
}

// VS Code keeps a thin title strip above a full screen floating window unless
// the user's title bar setting hides it; then the viewport is flatter than the screen.
function titleStripVisible() {
  return windowFillsScreen() && window.innerHeight / window.innerWidth < screen.height / screen.width - 0.004;
}

function announceFullScreen() {
  showBar(3000);
  // Wait for the window to finish going full screen before measuring it.
  setTimeout(() => {
    if (!layout.fullScreen) {
      return;
    }
    if (layout.offerHideTitleStrip && titleStripVisible()) {
      vscode.postMessage({ type: "titleStripHintShown" });
      showToast(
        "Full screen. VS Code keeps a thin title strip at the top.",
        { label: "Hide it from now on", run: () => vscode.postMessage({ type: "hideTitleStripRequest" }) },
        9000
      );
    } else {
      showToast("Full screen. " + keyLabel(layout.mac ? "F" : "Enter") + " to exit.");
    }
  }, 1200);
}

function applyLayout(next) {
  if (!next) {
    return;
  }
  const entered = !!next.fullScreen && !layout.fullScreen;
  layout = { ...layout, ...next };
  document.body.classList.toggle("fullscreen", layout.fullScreen);
  if (!layout.fullScreen) {
    els.fsBar.classList.remove("visible");
  }
  if (rfb) {
    // Give the layout a tick to settle before recomputing the scale.
    setTimeout(applyScaling, 60);
  }
  if (entered) {
    announceFullScreen();
  }
}

function requestFullScreen() {
  vscode.postMessage({ type: "fullScreenRequest" });
}

function requestDisplayMove(direction) {
  vscode.postMessage({ type: "displayMoveRequest", direction });
}

els.btnFullscreen.addEventListener("click", requestFullScreen);
els.fsExit.addEventListener("click", requestFullScreen);
els.fsPrev.addEventListener("click", () => {
  requestDisplayMove("previous");
  refocus();
});
els.fsNext.addEventListener("click", () => {
  requestDisplayMove("next");
  refocus();
});
els.fsDisconnect.addEventListener("click", () => {
  vscode.postMessage({ type: "disconnectRequest" });
});

// Reveal the bar when the pointer reaches the top edge.
window.addEventListener(
  "mousemove",
  (e) => {
    if (layout.fullScreen && e.clientY <= 3) {
      showBar();
    }
  },
  { capture: true, passive: true }
);

// Control, Alt, Super and Meta, left and right.
const MODIFIER_KEYSYMS = [0xffe3, 0xffe4, 0xffe9, 0xffea, 0xffeb, 0xffec, 0xffe7, 0xffe8];

// The remote has already seen the modifiers go down; release them there so they
// are not left stuck when the shortcut is handled here instead.
function releaseRemoteModifiers() {
  if (rfb && connected) {
    for (const keysym of MODIFIER_KEYSYMS) {
      rfb.sendKey(keysym, null, false);
    }
  }
}

function localShortcut(e) {
  if (!layout.localShortcuts || e.shiftKey || e.getModifierState("AltGraph")) {
    return null;
  }
  const held = layout.mac ? e.ctrlKey && e.metaKey && !e.altKey : e.ctrlKey && e.altKey && !e.metaKey;
  if (!held) {
    return null;
  }
  if (e.code === "ArrowRight") {
    return () => requestDisplayMove("next");
  }
  if (e.code === "ArrowLeft") {
    return () => requestDisplayMove("previous");
  }
  const toggle = layout.mac ? e.code === "KeyF" : e.code === "Enter" || e.code === "NumpadEnter";
  return toggle ? requestFullScreen : null;
}

// Capture phase, so these three shortcuts are taken before the remote desktop
// sees them. Every other key, Esc included, still goes to the remote.
window.addEventListener(
  "keydown",
  (e) => {
    const run = localShortcut(e);
    if (!run) {
      return;
    }
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) {
      releaseRemoteModifiers();
      run();
    }
  },
  true
);

if (els.btnCad) {
  els.btnCad.addEventListener("click", () => {
    if (rfb && !els.btnCad.disabled) {
      rfb.sendCtrlAltDel();
    }
  });
}

// Manual clipboard push (fallback to the automatic forwarding below). The
// button is only rendered when automatic forwarding is disabled, so guard it.
if (els.btnClipboard) {
  els.btnClipboard.addEventListener("click", () => {
    if (!els.btnClipboard.disabled) {
      vscode.postMessage({ type: "requestClipboard" });
    }
  });
}

// Automatic local -> remote clipboard forwarding. Browsers only expose the OS
// clipboard on a user gesture, so we forward whenever the webview regains focus
// or the user pastes into it. Remote -> local stays automatic via RFB events.
function forwardClipboard() {
  if (autoClipboard && connected) {
    vscode.postMessage({ type: "requestClipboard" });
  }
}

window.addEventListener("focus", forwardClipboard);
els.screen.addEventListener("paste", forwardClipboard);

els.btnScreenshot.addEventListener("click", takeScreenshot);

els.btnReconnect.addEventListener("click", () => {
  vscode.postMessage({ type: "reconnectRequest" });
});

els.btnDisconnect.addEventListener("click", () => {
  vscode.postMessage({ type: "disconnectRequest" });
});

els.screen.addEventListener("mousemove", reportActivity, { passive: true });
els.screen.addEventListener("mousedown", reportActivity, { passive: true });
els.screen.addEventListener("keydown", reportActivity, { passive: true });
els.screen.addEventListener("wheel", reportActivity, { passive: true });

// Messages from the extension host.
function applyViewerState(msg) {
  viewOnly = !!msg.viewOnly;
  scaling = msg.scaling || "fit";
  autoClipboard = msg.autoClipboard !== false;
  showViewOnly();
  els.selScaling.value = scaling;
  applyLayout(msg.layout);
}

window.addEventListener("message", (event) => {
  const msg = event.data;
  switch (msg.type) {
    case "connect":
      applyViewerState(msg);
      connect(msg.url);
      break;
    case "reconnect":
      applyViewerState(msg);
      connect(msg.url);
      setStatus("connecting", "Reconnecting");
      setOverlay(true, msg.message || "Reconnecting...", true);
      break;
    case "setViewOnly":
      viewOnly = !!msg.value;
      if (rfb) {
        rfb.viewOnly = viewOnly;
      }
      showViewOnly();
      break;
    case "layout":
      applyLayout(msg.layout);
      break;
    case "toast":
      showToast(msg.message);
      break;
    case "clipboardContent":
      if (rfb && typeof msg.text === "string") {
        rfb.clipboardPasteFrom(msg.text);
      }
      break;
    case "sendCtrlAltDel":
      if (rfb) {
        rfb.sendCtrlAltDel();
      }
      break;
    case "disconnect":
      disconnectRfb();
      connected = false;
      stopTimer();
      els.latency.textContent = "";
      updateButtonStates();
      setOverlay(true, msg.message || "Disconnected.", false);
      setStatus("error", "Disconnected");
      break;
    case "overlay":
      setOverlay(true, msg.message, !!msg.busy);
      break;
    default:
      break;
  }
});

// The extension host can only make the focused window full screen and cannot see
// windows itself, so the viewer reports its own window's focus and outer size.
function windowState() {
  return {
    focused: document.hasFocus(),
    width: window.outerWidth,
    height: window.outerHeight,
    fills: windowFillsScreen(),
  };
}

function reportWindowState() {
  vscode.postMessage({ type: "windowState", ...windowState() });
}

let resizeTimer = null;
window.addEventListener("focus", reportWindowState);
window.addEventListener("blur", reportWindowState);
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(reportWindowState, 80);
});

vscode.postMessage({ type: "ready", ...windowState() });
// Focus can settle just after load without an event reaching this frame.
for (const delay of [200, 500, 1000, 1800]) {
  setTimeout(reportWindowState, delay);
}
updateButtonStates();
