// Real input checks for the end-to-end suite: trusted key presses, the viewer's
// DOM state and screenshots, all through the DevTools protocol.
const path = require("path");
const { Cdp, press, keyDown, keyUp } = require("./cdp");

const MAC = process.platform === "darwin";
const CHORD = MAC ? ["Control", "Meta"] : ["Control", "Alt"];
const FULL_SCREEN_KEY = MAC ? "f" : "Enter";
const XK = { a: 0x61, Escape: 0xff1b, Return: 0xff0d, ControlL: 0xffe3, AltL: 0xffe9 };
const VIEWER = "!!(document.getElementById('toolbar') && document.getElementById('fsbar'))";
const SIDEBAR = "!!(document.getElementById('filter') && document.getElementById('root'))";

exports.runRealInput = async function ({ vscode, vnc, check, note, until, sleep, groups, connect, windowRects, mainOnly }) {
  const cdp = await Cdp.connect(Number(process.env.E2E_CDP_PORT));
  const shots = process.env.E2E_SHOTS;
  let viewer;

  const keysFrom = (from) => vnc.stats.keyEvents.slice(from);
  const sawDown = (from, keysym) => keysFrom(from).some((k) => k.down && k.keysym === keysym);
  const heldAtEnd = (events, keysym) => {
    const last = events.filter((k) => k.keysym === keysym).pop();
    return !!last && last.down;
  };
  const resumed = (connections, frames) => () =>
    vnc.stats.connections > connections && vnc.stats.open === 1 && vnc.stats.framesServed > frames;
  const ev = (expression) => cdp.evaluate(viewer.sessionId, viewer.contextId, expression);
  const state = async () =>
    JSON.parse(
      await ev(`JSON.stringify({
        fullscreen: document.body.classList.contains("fullscreen"),
        toolbar: getComputedStyle(document.getElementById("toolbar")).display,
        bar: document.getElementById("fsbar").classList.contains("visible"),
        status: document.getElementById("status-text").textContent,
        toast: document.getElementById("toast").classList.contains("visible")
          ? document.getElementById("toast-text").textContent : "",
        toastAction: document.getElementById("toast-action").hidden
          ? "" : document.getElementById("toast-action").textContent,
        focus: document.hasFocus(),
        inner: innerWidth + "x" + innerHeight,
        outer: outerWidth + "x" + outerHeight,
        screen: screen.width + "x" + screen.height,
      })`)
    );
  const pages = () => cdp.targets("page");
  const shot = async (targetId, name) => {
    try {
      await cdp.screenshot(targetId, path.join(shots, name));
    } catch (err) {
      note(`screenshot ${name} failed: ${err.message}`);
    }
  };

  // Find which DevTools session delivers key presses to the focused viewer. Only
  // the viewer's own frame and the given windows are tried, so focus stays put.
  async function inputSession(pageIds) {
    await ev("(document.querySelector('#screen canvas') || document.getElementById('screen')).focus()");
    const candidates = [viewer.sessionId];
    for (const id of pageIds) {
      candidates.push(await cdp.session(id));
    }
    for (const sessionId of candidates) {
      const from = vnc.stats.keyEvents.length;
      await press(cdp, sessionId, "a").catch(() => undefined);
      if ((await until(() => sawDown(from, XK.a), 1200)) >= 0) {
        return sessionId;
      }
    }
    return undefined;
  }

  try {
    const initialPages = await pages();
    const mainPage = (initialPages.find((t) => /workbench/.test(t.url)) || initialPages[0]).targetId;
    const auxPages = async () =>
      (await pages()).map((t) => t.targetId).filter((id) => !initialPages.some((t) => t.targetId === id));

    viewer = await cdp.waitForDocument(VIEWER);
    if (!viewer) {
      const types = (await cdp.targets()).map((t) => t.type).join(", ");
      check("viewer document is reachable", false, `targets: ${types}`);
      return;
    }

    // --- Docked in the editor ---
    const docked = await state();
    note(`docked: ${JSON.stringify(docked)}`);
    check(
      "docked: toolbar visible, status Connected",
      docked.toolbar !== "none" && !docked.fullscreen && docked.status === "Connected",
      `toolbar ${docked.toolbar}, status ${docked.status}`
    );
    let input = await inputSession([mainPage]);
    check(
      "docked: a real key press reaches the remote",
      !!input,
      `viewer had focus beforehand: ${docked.focus}, input through the ${input === viewer.sessionId ? "viewer frame" : "window"}`
    );
    if (!input) {
      return;
    }
    let from = vnc.stats.keyEvents.length;
    await press(cdp, input, "Escape");
    check("docked: Esc reaches the remote", (await until(() => sawDown(from, XK.Escape), 2000)) >= 0);
    await shot(mainPage, "docked.png");

    // --- Enter full screen with the real shortcut ---
    from = vnc.stats.keyEvents.length;
    let connections = vnc.stats.connections;
    let frames = vnc.stats.framesServed;
    await keyDown(cdp, input, FULL_SCREEN_KEY, CHORD);
    const entered = await until(resumed(connections, frames), 20000);
    check("shortcut: enters full screen and the session resumes", entered >= 0, `${entered} ms`);
    // The keys come up in the new window, which is where a person's hands now are.
    viewer = await cdp.waitForDocument(VIEWER);
    await keyUp(cdp, viewer.sessionId, FULL_SCREEN_KEY, CHORD).catch((e) => note(`key release: ${e.message}`));
    await sleep(2500);
    check(
      "shortcut: toggles exactly once",
      groups() === 2 && vnc.stats.connections === connections + 1 && vnc.stats.open === 1,
      `groups ${groups()}, new connections ${vnc.stats.connections - connections}, open ${vnc.stats.open}`
    );
    const chordEvents = keysFrom(from);
    check(
      "shortcut: stays local and releases the modifiers on the remote",
      !chordEvents.some((k) => k.keysym === XK.Return) &&
        !heldAtEnd(chordEvents, XK.ControlL) &&
        !heldAtEnd(chordEvents, XK.AltL),
      chordEvents.map((k) => `${k.down ? "+" : "-"}${k.keysym.toString(16)}`).join(" ")
    );

    // --- In full screen ---
    viewer = await cdp.waitForDocument(VIEWER);
    await sleep(1500);
    const full = await state();
    note(`full screen: ${JSON.stringify(full)}`);
    check("full screen: the viewer window covers the whole screen", full.outer === full.screen, `window ${full.outer}, screen ${full.screen}, viewport ${full.inner}`);
    check(
      "full screen: toolbar hidden, hint on screen",
      full.fullscreen && full.toolbar === "none" && full.toast.length > 0,
      `hint "${full.toast}"${full.toastAction ? `, offers "${full.toastAction}"` : ""}`
    );
    const aux = await auxPages();
    if (aux[0]) {
      await shot(aux[0], "full-screen.png");
    }
    input = await inputSession(aux);
    check("full screen: a real key press reaches the remote", !!input, `viewer had focus beforehand: ${full.focus}`);
    if (!input) {
      return;
    }
    from = vnc.stats.keyEvents.length;
    await press(cdp, input, "Escape");
    const escArrived = await until(() => sawDown(from, XK.Escape), 2000);
    await sleep(800);
    check(
      "full screen: Esc goes to the remote and does not exit",
      escArrived >= 0 && groups() === 2 && (await state()).fullscreen
    );

    await sleep(2000);
    const barIdle = (await state()).bar;
    await ev("window.dispatchEvent(new MouseEvent('mousemove', { clientY: 1 }))");
    const barShown = (await state()).bar;
    await sleep(2400);
    const barAfter = (await state()).bar;
    check(
      "full screen: control bar appears at the top edge, then hides",
      !barIdle && barShown && !barAfter,
      `idle ${barIdle}, at edge ${barShown}, later ${barAfter}`
    );

    connections = vnc.stats.connections;
    const hintBefore = (await state()).toast;
    await press(cdp, input, "ArrowRight", CHORD);
    let moveToast = "";
    await until(() => {
      void state().then((s) => (moveToast = s.toast !== hintBefore ? s.toast : moveToast));
      return moveToast.length > 0;
    }, 8000);
    const afterMove = await state();
    check(
      "shortcut: display move answers on screen and keeps the session",
      moveToast.length > 0 && afterMove.fullscreen && vnc.stats.connections === connections && vnc.stats.open === 1,
      `message "${moveToast}"`
    );
    if (aux[0]) {
      await shot(aux[0], "full-screen-message.png");
    }
    // With two or more displays attached the same key press is a real move.
    if (/^Display \d+ of \d+$/.test(moveToast)) {
      const rectsBefore = windowRects ? windowRects() : "";
      await sleep(2000);
      const moved = await state();
      check(
        "display move: full screen again on the other display",
        moved.fullscreen && moved.outer === moved.screen && vnc.stats.open === 1,
        `${moveToast}, window ${moved.outer}, screen ${moved.screen}, windows ${rectsBefore}`
      );
      await press(cdp, input, "ArrowLeft", CHORD);
      await sleep(4000);
      const returned = await state();
      check(
        "display move: moves back with the opposite shortcut",
        returned.fullscreen && returned.outer === returned.screen && /^Display \d+ of \d+$/.test(returned.toast),
        `message "${returned.toast}", windows ${windowRects ? windowRects() : ""}`
      );
    } else {
      note(`display move across displays not exercised: ${moveToast}`);
    }

    // --- Leave with the on-screen button ---
    connections = vnc.stats.connections;
    frames = vnc.stats.framesServed;
    await ev("document.getElementById('fs-exit').click()");
    const left = await until(resumed(connections, frames), 20000);
    await sleep(1500);
    viewer = await cdp.waitForDocument(VIEWER);
    const back = viewer ? await state() : {};
    check(
      "exit button: back in the editor with the toolbar",
      left >= 0 && groups() === 1 && back.toolbar !== "none" && back.fullscreen === false && back.outer !== back.screen,
      `${left} ms, groups ${groups()}, toolbar ${back.toolbar}, window ${back.outer}`
    );

    // --- The user closes the full screen window instead of using the button ---
    connections = vnc.stats.connections;
    frames = vnc.stats.framesServed;
    await vscode.commands.executeCommand("vncStudio.toggleFullScreen");
    await until(resumed(connections, frames), 20000);
    await sleep(2000);
    const toClose = (await auxPages())[0];
    if (toClose) {
      await cdp.evaluate(await cdp.session(toClose), undefined, "window.close()").catch((e) => note(`close: ${e.message}`));
      await sleep(4000);
      viewer = await cdp.findDocument(VIEWER);
      let consistent;
      let detail;
      if (viewer) {
        const alive = await until(() => vnc.stats.open === 1, 10000);
        const after = await state();
        consistent = alive >= 0 && after.toolbar !== "none" && !after.fullscreen;
        detail = `viewer kept: toolbar ${after.toolbar}, full screen layout ${after.fullscreen}, connected ${alive >= 0}`;
      } else {
        consistent = vnc.stats.open === 0;
        detail = `viewer closed with the window, open connections ${vnc.stats.open}`;
      }
      check("closing the full screen window by hand leaves a consistent state", consistent, `${detail}, groups ${groups()}`);
    } else {
      check("closing the full screen window by hand leaves a consistent state", false, "no floating window found");
    }

    // --- Another window takes focus while the viewer is changing windows ---
    // VS Code applies full screen to its focused window. If that is no longer the
    // viewer's, the change must be undone, not applied to the wrong window.
    if (vnc.stats.open === 0) {
      frames = vnc.stats.framesServed;
      await connect();
      await until(() => vnc.stats.open === 1 && vnc.stats.framesServed > frames, 20000);
    }
    await sleep(1000);
    viewer = await cdp.waitForDocument(VIEWER);
    input = await inputSession([mainPage]);
    if (viewer && input) {
      await keyDown(cdp, input, FULL_SCREEN_KEY, CHORD);
      await sleep(40);
      // Releasing the keys in the main window hands it the focus.
      await keyUp(cdp, await cdp.session(mainPage), FULL_SCREEN_KEY, CHORD).catch(() => undefined);
      await sleep(8000);
      await until(() => vnc.stats.open === 1, 10000);
      viewer = await cdp.waitForDocument(VIEWER);
      const after = viewer ? await state() : {};
      const rects = windowRects ? windowRects() : undefined;
      const mainUntouched = !rects || !mainOnly || rects.includes(mainOnly.replace("windows=", ""));
      const reallyFull = after.fullscreen === true && after.outer === after.screen;
      const restored = after.fullscreen === false && after.toolbar !== "none" && groups() === 1;
      check(
        "focus lost mid-change: full screen is either real or undone, never applied to the main window",
        vnc.stats.open === 1 && mainUntouched && (reallyFull || restored),
        `${reallyFull ? "entered full screen" : restored ? "viewer put back in its tab" : "viewer stranded"}, windows ${rects}`
      );
      if (reallyFull) {
        connections = vnc.stats.connections;
        frames = vnc.stats.framesServed;
        await vscode.commands.executeCommand("vncStudio.toggleFullScreen");
        await until(resumed(connections, frames), 20000);
      }
    } else {
      check("focus lost mid-change: full screen is either real or undone, never applied to the main window", false, "no viewer");
    }

    // --- The server goes away mid-session ---
    await sleep(5500); // past the grace period that follows a full screen change
    connections = vnc.stats.connections;
    frames = vnc.stats.framesServed;
    vnc.dropAll();
    const recovered = await until(resumed(connections, frames), 20000);
    check("server drop: the session reconnects by itself", recovered >= 0, `${recovered} ms`);

    // --- Sidebar ---
    await vscode.commands.executeCommand("vncStudio.sidebar.focus");
    await sleep(1500);
    const sidebar = await cdp.waitForDocument(SIDEBAR, 5000);
    if (sidebar) {
      const side = (expression) => cdp.evaluate(sidebar.sessionId, sidebar.contextId, expression);
      const text = await side("document.getElementById('root').innerText.replace(/\\s+/g, ' ').slice(0, 400)");
      note(`sidebar: ${text}`);
      await shot(mainPage, "sidebar.png");

      const type = (value) =>
        side(`(() => { const f = document.getElementById('filter'); f.value = ${JSON.stringify(value)};
          f.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await type("zzz-no-such-host");
      const noMatches = await side("[...document.querySelectorAll('.nomatch')].map((n) => n.textContent).join(' | ')");
      const cardsLeft = await side("document.querySelectorAll('.card').length");
      await shot(mainPage, "sidebar-filter.png");
      await type("");
      check("sidebar: a filter with no hits says so", noMatches.includes("zzz-no-such-host") && cardsLeft === 0, noMatches);

      // The quick input that the command opens is the visible proof that it started.
      const quickInput = () =>
        cdp.evaluate(
          mainSession,
          undefined,
          "[...document.querySelectorAll('.quick-input-widget')].some((w) => getComputedStyle(w).display !== 'none')"
        );
      const mainSession = await cdp.session(mainPage);
      const before = await quickInput();
      const button = await side(`(() => { const b = document.querySelector('.empty [data-run="addConnection"]');
        if (b) { b.click(); } return b ? b.textContent : ""; })()`);
      await sleep(1200);
      const opened = await quickInput();
      await vscode.commands.executeCommand("workbench.action.closeQuickOpen");
      check("sidebar: the empty state button starts Add Connection", button === "Add connection" && !before && opened, `button "${button}", dialog opened ${opened}`);
    } else {
      check("sidebar: view is reachable", false);
    }
  } finally {
    cdp.close();
  }
};
