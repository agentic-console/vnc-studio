// Vnc Studio viewer. Runs inside the VS Code webview. It owns the noVNC RFB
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
  btnExpand: document.getElementById("btn-expand"),
  btnCad: document.getElementById("btn-cad"),
  btnClipboard: document.getElementById("btn-clipboard"),
  btnScreenshot: document.getElementById("btn-screenshot"),
  btnReconnect: document.getElementById("btn-reconnect"),
  btnDisconnect: document.getElementById("btn-disconnect"),
  btnRestore: document.getElementById("btn-restore"),
};

let rfb = null;
let currentUrl = null;
let viewOnly = false;
let scaling = "fit";
let lastActivitySent = 0;
let connected = false;
let connectedSince = 0;
let timerHandle = null;
let expanded = false;
let autoClipboard = true;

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
      if (els.sessionName) {
        els.sessionName.textContent = e.detail.name;
      }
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
els.btnViewOnly.addEventListener("click", () => {
  viewOnly = !viewOnly;
  if (rfb) {
    rfb.viewOnly = viewOnly;
  }
  els.btnViewOnly.classList.toggle("active", viewOnly);
  els.btnViewOnly.setAttribute("aria-pressed", viewOnly ? "true" : "false");
  els.btnViewOnly.title = viewOnly ? "View only (input disabled)" : "Interactive (input enabled)";
});

els.selScaling.addEventListener("change", () => {
  scaling = els.selScaling.value;
  applyScaling();
});

// Apply or clear the CSS "maximized" fallback (used when the Fullscreen API is
// blocked by the webview). This hides the toolbar so the desktop fills the tab.
function setMaximized(on) {
  document.body.classList.toggle("maximized", on);
  els.btnFullscreen.setAttribute("aria-pressed", on ? "true" : "false");
  if (rfb) {
    applyScaling();
  }
}

// True OS/browser fullscreen (fills the monitor). Falls back to the CSS
// maximized layout when the webview blocks the Fullscreen API.
els.btnFullscreen.addEventListener("click", () => {
  const isFs = !!document.fullscreenElement;
  const isMax = document.body.classList.contains("maximized");
  if (isFs || isMax) {
    if (isFs) {
      document.exitFullscreen().catch(() => undefined);
    }
    if (isMax) {
      setMaximized(false);
    }
    return;
  }
  const requestFs = els.screen.requestFullscreen || document.documentElement.requestFullscreen;
  if (typeof requestFs === "function") {
    Promise.resolve(requestFs.call(els.screen))
      .then(() => els.btnFullscreen.setAttribute("aria-pressed", "true"))
      .catch(() => setMaximized(true));
  } else {
    setMaximized(true);
  }
});

document.addEventListener("fullscreenchange", () => {
  const on = !!document.fullscreenElement;
  els.btnFullscreen.setAttribute("aria-pressed", on ? "true" : "false");
});

// Expanded view: ask the extension host to maximize the editor group and hide
// the surrounding VS Code chrome so the session fills the window. Press Esc to
// return to the normal tab layout.
function setExpanded(on) {
  expanded = on;
  if (els.btnExpand) {
    els.btnExpand.classList.toggle("active", on);
    els.btnExpand.setAttribute("aria-pressed", on ? "true" : "false");
  }
  document.body.classList.toggle("expanded", on);
  vscode.postMessage({ type: on ? "expandView" : "collapseView" });
  if (rfb) {
    // Give the layout a tick to settle before recomputing the scale.
    setTimeout(applyScaling, 60);
  }
}

if (els.btnExpand) {
  els.btnExpand.addEventListener("click", () => setExpanded(!expanded));
}

els.btnRestore.addEventListener("click", () => {
  if (document.body.classList.contains("maximized")) {
    setMaximized(false);
  }
});

// Single Esc exits whichever expanded layout is active. When no layout is
// active the key is left untouched so it still reaches the remote desktop.
window.addEventListener(
  "keydown",
  (e) => {
    if (e.key !== "Escape") {
      return;
    }
    let handled = false;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
      handled = true;
    }
    if (document.body.classList.contains("maximized")) {
      setMaximized(false);
      handled = true;
    }
    if (expanded) {
      setExpanded(false);
      handled = true;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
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
window.addEventListener("message", (event) => {
  const msg = event.data;
  switch (msg.type) {
    case "connect":
      viewOnly = !!msg.viewOnly;
      scaling = msg.scaling || "fit";
      autoClipboard = msg.autoClipboard !== false;
      els.btnViewOnly.classList.toggle("active", viewOnly);
      els.btnViewOnly.setAttribute("aria-pressed", viewOnly ? "true" : "false");
      els.selScaling.value = scaling;
      connect(msg.url);
      break;
    case "reconnect":
      setStatus("connecting", "Reconnecting");
      setOverlay(true, "Reconnecting...", true);
      connect(msg.url);
      break;
    case "setViewOnly":
      viewOnly = !!msg.value;
      if (rfb) {
        rfb.viewOnly = viewOnly;
      }
      els.btnViewOnly.classList.toggle("active", viewOnly);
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

vscode.postMessage({ type: "ready" });
updateButtonStates();
