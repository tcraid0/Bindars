const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const React = require("react");
const { act } = React;
const { createRoot } = require("react-dom/client");
const { mockIPC, clearMocks } = require("@tauri-apps/api/mocks");
const store = require("../.tmp/workspace-tests/src/lib/store.js");
const {
  shouldAskAboutUpdates,
  downloadPercent,
  installFailureMessage,
} = require("../.tmp/workspace-tests/src/lib/updates.js");
const { useUpdates } = require("../.tmp/workspace-tests/src/hooks/useUpdates.js");
const { UpdateLine } = require("../.tmp/workspace-tests/src/components/UpdateLine.js");
const { ToastProvider, useToast } = require("../.tmp/workspace-tests/src/components/ToastProvider.js");
const { Header } = require("../.tmp/workspace-tests/src/components/Header.js");
const { renderComponent, click } = require("./_helpers/component-view.cjs");
const { installDom } = require("./_helpers/dom.cjs");

const AVAILABLE = { kind: "available", current: "1.6.4", version: "1.6.5", installable: true };
const READY = { kind: "ready", current: "1.6.4", version: "1.6.5" };
const DOWNLOADING_TOAST = "Downloading Bindars 1.6.5. Restart to Update will appear in the toolbar when it\u2019s ready.";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
});

/** Mounts the hook on macOS with the given native answers. */
async function mountUpdates(t, { ipc = {}, storeGet = async () => null, storeSet = async () => true, restartResult = "accepted" } = {}) {
  Object.defineProperty(navigator, "platform", { configurable: true, value: "MacIntel" });
  const saved = [];
  t.mock.method(store, "storeGet", storeGet);
  t.mock.method(store, "storeSet", async (key, value) => {
    saved.push([key, value]);
    return storeSet(key, value);
  });
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  const commands = [];
  mockIPC((command, args) => {
    if (command === "plugin:event|listen") return 1;
    if (command === "plugin:event|unlisten") return null;
    commands.push([command, args]);
    if (command === "plugin:event|emit") return null;
    if (command in ipc) return ipc[command](args);
    throw new Error(`Unexpected IPC command: ${command}`);
  });
  t.after(clearMocks);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const mounted = {
    api: null, restartRequests: 0, notifications: [], saved, commands, unmounted: false,
    alerts: () => Array.from(host.querySelectorAll('[role="alert"]'), el => el.textContent),
  };
  function Probe() {
    const { toast } = useToast();
    mounted.toast = toast;
    mounted.api = useUpdates({
      requestRestartForUpdate: () => { mounted.restartRequests += 1; return restartResult; },
      notify: (message, variant) => {
        mounted.notifications.push([message, variant]);
        return toast(message, variant);
      },
      currentVersion: "1.6.4",
    });
    return React.createElement("div");
  }
  mounted.unmount = async () => {
    if (mounted.unmounted) return;
    mounted.unmounted = true;
    await act(async () => root.unmount());
    host.remove();
  };
  await act(async () => root.render(React.createElement(ToastProvider, null, React.createElement(Probe))));
  t.after(mounted.unmount);
  await settle();
  return mounted;
}

const called = (mounted, command) => mounted.commands.filter(([name]) => name === command);
const emitted = (mounted, event) => called(mounted, "plugin:event|emit")
  .filter(([, args]) => args.event === event)
  .map(([, args]) => args.payload);

test("the one-time update question is asked from the second launch on and only while unchecked", () => {
  assert.equal(shouldAskAboutUpdates(null, false), false);
  assert.equal(shouldAskAboutUpdates(0, false), false);
  assert.equal(shouldAskAboutUpdates(1, false), true);
  assert.equal(shouldAskAboutUpdates(5, true), false);
});

test("download progress rounds down to whole percent and needs a total", () => {
  assert.equal(downloadPercent(50, 200), 25);
  assert.equal(downloadPercent(300, 200), 100);
  assert.equal(downloadPercent(10, null), null);
  assert.equal(downloadPercent(10, 0), null);
});

test("install failures explain where the previous Bindars went", () => {
  const keptPath = "/Users/a/Bindars (previous version).app";
  assert.match(
    installFailureMessage({ kind: "previous-app-kept", path: keptPath }),
    new RegExp(keptPath.replace(/[()]/g, "\\$&")),
  );
  assert.equal(
    installFailureMessage({ kind: "failed", detail: "x" }),
    "The update could not be completed. Bindars has not restarted.",
  );
  assert.equal(
    installFailureMessage(new Error("x")),
    "The update could not be completed. Bindars has not restarted.",
  );
});

test("the update feature adds no network surface beyond the release endpoint", () => {
  const root = path.join(__dirname, "..");
  const capabilities = fs.readFileSync(path.join(root, "src-tauri/capabilities/default.json"), "utf8");
  assert.ok(!capabilities.includes("updater"), "the updater must not appear in the capability list");
  const packageJson = fs.readFileSync(path.join(root, "package.json"), "utf8");
  assert.ok(!packageJson.includes("plugin-updater"), "no npm updater package may be added");
  const tauriConf = JSON.parse(fs.readFileSync(path.join(root, "src-tauri/tauri.conf.json"), "utf8"));
  assert.ok(tauriConf.app.security.csp.includes("connect-src 'none'"));
  assert.deepEqual(
    tauriConf.plugins.updater.endpoints,
    ["https://github.com/tcraid0/Bindars/releases/latest/download/latest.json"],
  );
  assert.equal(tauriConf.plugins.updater.requireSignedVersion, true);
});

test("a manual check from the Home line finds an update, downloads it, and stays quiet", async (t) => {
  const mounted = await mountUpdates(t, { ipc: { check_for_update: () => AVAILABLE, download_update: () => null } });
  await act(async () => { mounted.api.checkNow("inline"); });
  await settle();
  assert.deepEqual(mounted.api.phase, READY);
  assert.deepEqual(mounted.notifications, []);
  assert.equal(mounted.restartRequests, 0, "a finished download never restarts by itself");
  assert.equal(called(mounted, "download_update").length, 1);
});

test("a manual check from the menu announces the download as a toast", async (t) => {
  const mounted = await mountUpdates(t, { ipc: { check_for_update: () => AVAILABLE, download_update: () => null } });
  await act(async () => { mounted.api.checkNow("toast"); });
  await settle();
  assert.deepEqual(mounted.api.phase, READY);
  assert.deepEqual(mounted.notifications, [[DOWNLOADING_TOAST, "info"]]);
});

test("an automatic check downloads an installable update quietly", async (t) => {
  const mounted = await mountUpdates(t, { ipc: { check_for_update: () => AVAILABLE, download_update: () => null } });
  await act(async () => { mounted.api.answerQuestion(true); });
  await settle();
  assert.deepEqual(mounted.api.phase, READY);
  assert.equal(mounted.api.autoCheck, true);
  assert.deepEqual(mounted.notifications, [], "an automatic flow never reports");
});

test("an automatic download that fails stays quiet and keeps the update available", async (t) => {
  const mounted = await mountUpdates(t, {
    ipc: { check_for_update: () => AVAILABLE, download_update: () => Promise.reject({ kind: "failed", detail: "x" }) },
  });
  t.mock.method(console, "warn", () => {});
  await act(async () => { mounted.api.answerQuestion(true); });
  await settle();
  assert.deepEqual(mounted.api.phase, AVAILABLE);
  assert.deepEqual(mounted.notifications, []);
});

test("an automatic check that finds nothing changes nothing", async (t) => {
  const mounted = await mountUpdates(t, { ipc: { check_for_update: () => ({ kind: "up-to-date", current: "1.6.4" }) } });
  await act(async () => { mounted.api.answerQuestion(true); });
  await settle();
  assert.deepEqual(mounted.api.phase, { kind: "idle" });
  assert.deepEqual(mounted.notifications, []);
});

test("a manual up-to-date answer says so as a toast", async (t) => {
  const mounted = await mountUpdates(t, { ipc: { check_for_update: () => ({ kind: "up-to-date", current: "1.6.4" }) } });
  await act(async () => { mounted.api.checkNow("toast"); });
  await settle();
  assert.deepEqual(mounted.api.phase, { kind: "up-to-date", current: "1.6.4" });
  assert.deepEqual(mounted.notifications, [["Bindars 1.6.4 is up to date.", "info"]]);
});

test("a manual up-to-date answer shows for a moment and then makes way", async (t) => {
  const mounted = await mountUpdates(t, { ipc: { check_for_update: () => ({ kind: "up-to-date", current: "1.6.4" }) } });
  // The four-second notice is held here and fired by hand, so the test does
  // not depend on how fast the machine is. Other timers keep running.
  const realSetTimeout = window.setTimeout;
  const held = [];
  window.setTimeout = (handler, timeout, ...rest) => {
    if (timeout === 4000) {
      held.push(handler);
      return -1;
    }
    return realSetTimeout(handler, timeout, ...rest);
  };
  t.after(() => { window.setTimeout = realSetTimeout; });
  await act(async () => { mounted.api.checkNow("inline"); });
  await settle();
  assert.deepEqual(mounted.api.phase, { kind: "up-to-date", current: "1.6.4" });
  assert.deepEqual(mounted.notifications, []);
  assert.equal(held.length, 1);
  await act(async () => { held[0](); });
  assert.deepEqual(mounted.api.phase, { kind: "idle" });
});

test("a re-check that finds the ready update again keeps it ready without downloading twice", async (t) => {
  const mounted = await mountUpdates(t, { ipc: { check_for_update: () => AVAILABLE, download_update: () => null } });
  await act(async () => { mounted.api.checkNow("toast"); });
  await settle();
  await act(async () => { mounted.api.checkNow("toast"); });
  await settle();
  assert.deepEqual(mounted.api.phase, READY);
  assert.equal(called(mounted, "download_update").length, 1);
  assert.deepEqual(mounted.notifications, [
    [DOWNLOADING_TOAST, "info"],
    ["Bindars 1.6.5 is ready. Choose Restart to Update in the toolbar.", "info"],
  ]);
});

test("an offline recheck retains the downloaded update and its restart action", async (t) => {
  let online = true;
  const mounted = await mountUpdates(t, {
    ipc: {
      check_for_update: () => online ? AVAILABLE : Promise.reject({ kind: "failed", detail: "offline" }),
      download_update: () => null,
    },
  });
  t.mock.method(console, "warn", () => {});
  await act(async () => mounted.api.checkNow("inline"));
  await settle();
  online = false;
  await act(async () => mounted.api.checkNow("toast"));
  await settle();
  assert.deepEqual(mounted.api.phase, READY);
  assert.equal(mounted.api.problem, "Couldn't check for updates.");
  await act(async () => mounted.api.restart());
  assert.equal(mounted.restartRequests, 1);
  assert.equal(called(mounted, "download_update").length, 1);
});

test("checking again during a download reports it and leaves the download alone", async (t) => {
  const download = deferred();
  const mounted = await mountUpdates(t, {
    ipc: { check_for_update: () => AVAILABLE, download_update: () => download.promise },
  });
  await act(async () => { mounted.api.checkNow("inline"); });
  await settle();
  assert.equal(mounted.api.phase.kind, "downloading");
  await act(async () => { mounted.api.checkNow("inline"); });
  await act(async () => { mounted.api.checkNow("toast"); });
  await settle();
  assert.equal(mounted.api.phase.kind, "downloading");
  assert.equal(called(mounted, "check_for_update").length, 1);
  assert.deepEqual(mounted.notifications, [[DOWNLOADING_TOAST, "info"]]);
  await act(async () => { download.resolve(null); });
  await settle();
  assert.deepEqual(mounted.api.phase, READY);
});

test("a withdrawn update stops being offered", async (t) => {
  const answers = [AVAILABLE, { kind: "up-to-date", current: "1.6.4" }];
  const mounted = await mountUpdates(t, {
    ipc: { check_for_update: () => answers.shift(), download_update: () => null },
  });
  await act(async () => { mounted.api.checkNow("inline"); });
  await settle();
  assert.deepEqual(mounted.api.phase, READY);
  await act(async () => { mounted.api.checkNow("toast"); });
  await settle();
  assert.equal(mounted.api.phase.kind, "up-to-date");
  assert.equal(called(mounted, "check_for_update").length, 2);
});

test("a check that cannot run or fails says so, and a busy one stays silent", async (t) => {
  const failed = await mountUpdates(t, {
    ipc: { check_for_update: () => { throw { kind: "failed", detail: "offline" }; } },
  });
  t.mock.method(console, "warn", () => {});
  await act(async () => { failed.api.checkNow("toast"); });
  await settle();
  assert.equal(failed.api.phase.kind, "idle");
  assert.equal(failed.api.problem, "Couldn't check for updates.");
  assert.deepEqual(failed.notifications, [["Couldn't check for updates. Try again later.", "error"]]);
  assert.deepEqual(failed.alerts(), ["Couldn't check for updates. Try again later."]);
  await act(async () => { failed.api.checkNow("inline"); });
  await settle();
  assert.deepEqual(failed.alerts(), [], "Home now reports the result inline");

  const inline = await mountUpdates(t, {
    ipc: { check_for_update: () => { throw { kind: "failed", detail: "offline" }; } },
  });
  t.mock.method(console, "warn", () => {});
  await act(async () => { inline.api.checkNow("inline"); });
  await settle();
  assert.equal(inline.api.problem, "Couldn't check for updates.");
  assert.deepEqual(inline.notifications, [], "the Home line shows the failure without a toast");

  const busy = await mountUpdates(t, {
    ipc: { check_for_update: () => { throw { kind: "busy" }; } },
  });
  await act(async () => { busy.api.checkNow("toast"); });
  await settle();
  assert.equal(busy.api.problem, null);
  assert.deepEqual(busy.notifications, []);
});

test("retrying a failed download clears only its own alert, even after repeated failures", async (t) => {
  let download = deferred();
  const mounted = await mountUpdates(t, {
    ipc: { check_for_update: () => AVAILABLE, download_update: () => download.promise },
  });
  t.mock.method(console, "warn", () => {});
  await act(async () => { mounted.api.checkNow("inline"); });
  await settle();
  assert.equal(mounted.api.phase.kind, "downloading");
  await act(async () => { download.reject({ kind: "failed", detail: "connection lost" }); });
  await settle();
  assert.deepEqual(mounted.api.phase, AVAILABLE);
  assert.deepEqual(mounted.notifications, [["Couldn't download the update. Try again later.", "error"]]);
  assert.deepEqual(mounted.alerts(), ["Couldn't download the update. Try again later."]);
  await act(async () => { mounted.toast("Couldn't save the document.", "error"); });

  download = deferred();
  await act(async () => { mounted.api.retryDownload(); });
  await settle();
  assert.deepEqual(mounted.alerts(), ["Couldn't save the document."], "the stale warning leaves when retry starts");
  await act(async () => { download.reject({ kind: "failed", detail: "connection lost" }); });
  await settle();
  assert.deepEqual(mounted.alerts(), ["Couldn't save the document.", "Couldn't download the update. Try again later."]);

  download = deferred();
  await act(async () => { mounted.api.retryDownload(); });
  await settle();
  assert.equal(mounted.api.phase.kind, "downloading");
  await act(async () => { download.resolve(null); });
  await settle();
  assert.deepEqual(mounted.api.phase, READY);
  assert.deepEqual(mounted.alerts(), ["Couldn't save the document."]);
  assert.equal(mounted.restartRequests, 0);
});

test("two quick presses start one check and one download", async (t) => {
  const download = deferred();
  const mounted = await mountUpdates(t, {
    ipc: { check_for_update: () => AVAILABLE, download_update: () => download.promise },
  });
  await act(async () => {
    mounted.api.checkNow("inline");
    mounted.api.checkNow("inline");
  });
  await settle();
  assert.equal(called(mounted, "check_for_update").length, 1);
  assert.equal(called(mounted, "download_update").length, 1);

  await act(async () => { download.reject({ kind: "failed", detail: "x" }); });
  await settle();
  await act(async () => {
    mounted.api.retryDownload();
    mounted.api.retryDownload();
  });
  await settle();
  assert.equal(called(mounted, "download_update").length, 2);
});

test("a download that finishes after the app view is gone asks for no restart", async (t) => {
  const download = deferred();
  const mounted = await mountUpdates(t, {
    ipc: { check_for_update: () => AVAILABLE, download_update: () => download.promise },
  });
  await act(async () => { mounted.api.checkNow("inline"); });
  await settle();
  await mounted.unmount();
  download.resolve(null);
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(mounted.restartRequests, 0);
});

test("Restart to Update records where the update came from and hands over to the guard", async (t) => {
  const mounted = await mountUpdates(t, { ipc: { check_for_update: () => AVAILABLE, download_update: () => null } });
  await act(async () => { mounted.api.checkNow("inline"); });
  await settle();
  await act(async () => { mounted.api.restart(); });
  await settle();
  assert.equal(mounted.restartRequests, 1);
  assert.deepEqual(
    mounted.saved.filter(([key]) => key === "updates:updated-from"),
    [["updates:updated-from", "1.6.4"]],
  );
});

test("a restart that cannot start yet is reported, and one off a download is refused", async (t) => {
  const busy = await mountUpdates(t, {
    ipc: { check_for_update: () => AVAILABLE, download_update: () => null },
    restartResult: "busy",
  });
  await act(async () => { busy.api.checkNow("inline"); });
  await settle();
  await act(async () => { busy.api.restart(); });
  await settle();
  assert.deepEqual(busy.notifications, [["Bindars is finishing another file action. Try again in a moment.", "error"]]);

  const idle = await mountUpdates(t, {});
  await act(async () => { idle.api.restart(); });
  await settle();
  assert.equal(idle.restartRequests, 0, "there is nothing to restart before a download finished");
});

test("a completed update greets the new version and clears its note", async (t) => {
  const mounted = await mountUpdates(t, {
    storeGet: async (key) => (key === "updates:updated-from" ? "1.6.3" : null),
    ipc: { check_for_update: () => Promise.reject({ kind: "failed", detail: "offline" }) },
  });
  await settle();
  assert.equal(mounted.api.justUpdated, "1.6.4");
  assert.deepEqual(mounted.notifications, [["Bindars is updated to 1.6.4.", "success"]]);
  assert.ok(
    mounted.saved.some(([key, value]) => key === "updates:updated-from" && value === null),
    "the note is cleared once shown",
  );
  t.mock.method(console, "warn", () => {});
  await act(async () => mounted.api.checkNow("inline"));
  await settle();
  assert.equal(mounted.api.justUpdated, null);
  assert.equal(mounted.api.problem, "Couldn't check for updates.");

  const same = await mountUpdates(t, {
    storeGet: async (key) => (key === "updates:updated-from" ? "1.6.4" : null),
  });
  await settle();
  assert.equal(same.api.justUpdated, null);
  assert.deepEqual(same.notifications, []);
  assert.ok(same.saved.some(([key, value]) => key === "updates:updated-from" && value === null));
});

test("the saved choice keeps the menu checkmark in step", async (t) => {
  const mounted = await mountUpdates(t, {});
  await settle();
  assert.deepEqual(emitted(mounted, "bindars://auto-check"), [false]);
  await act(async () => { mounted.api.setAutoCheck(true); });
  await settle();
  assert.deepEqual(emitted(mounted, "bindars://auto-check"), [false, true]);
});

test("a choice that cannot be saved is undone, reported, and reverts the checkmark", async (t) => {
  const mounted = await mountUpdates(t, {
    storeSet: async (key) => key !== "updates:auto-check",
  });
  await act(async () => { mounted.api.answerQuestion(true); });
  await settle();
  assert.equal(mounted.api.autoCheck, false);
  assert.deepEqual(mounted.notifications, [["Couldn't save that choice. Try again.", "error"]]);
  // The unsaved value is put back, so the native gate does not keep reading it.
  assert.deepEqual(
    mounted.saved.filter(([key]) => key === "updates:auto-check"),
    [["updates:auto-check", true], ["updates:auto-check", false]],
  );
  assert.equal(called(mounted, "check_for_update").length, 0);
  assert.deepEqual(emitted(mounted, "bindars://auto-check"), [false, true, false]);
});

test("turning automatic checks on saves the choice before the first check", async (t) => {
  const order = [];
  const mounted = await mountUpdates(t, {
    ipc: { check_for_update: (args) => { order.push(`check:${args.manual}`); return AVAILABLE; }, download_update: () => null },
    storeSet: async (key, value) => {
      if (key === "updates:auto-check") order.push(`save:${value}`);
      return true;
    },
  });
  await act(async () => { mounted.api.answerQuestion(true); });
  await settle();
  assert.deepEqual(order, ["save:true", "check:false"]);
  assert.equal(mounted.api.autoCheck, true);
  assert.deepEqual(mounted.api.phase, READY);
});

test("a choice made before the saved setting loads is not overwritten by it", async (t) => {
  const firstRead = deferred();
  const mounted = await mountUpdates(t, {
    storeGet: async (key) => (key === "updates:auto-check" ? firstRead.promise : null),
  });
  await act(async () => { mounted.api.setAutoCheck(true); });
  await settle();
  await act(async () => { firstRead.resolve(false); });
  await settle();
  assert.equal(mounted.api.autoCheck, true);
});

// --- The version line on Home ---

function lineCalls() {
  return { checks: [], restarts: 0, retries: 0, pages: 0 };
}

function buttonWithLabelText(host, label) {
  const button = Array.from(host.querySelectorAll("button"))
    .find((candidate) => candidate.textContent.trim() === label);
  assert.ok(button, `expected a ${label} button`);
  return button;
}

function lineUpdates(calls, { phase = { kind: "idle" }, problem = null, justUpdated = null, supported = true } = {}) {
  return {
    supported,
    phase,
    problem,
    justUpdated,
    checkNow: (report) => { calls.checks.push(report); },
    restart: () => { calls.restarts += 1; },
    retryDownload: () => { calls.retries += 1; },
    openDownloadPage: () => { calls.pages += 1; },
  };
}

function lineButton(host, label) {
  return Array.from(host.querySelectorAll("button")).find((button) => button.textContent === label);
}

async function renderLine(props = {}) {
  const view = renderComponent(UpdateLine, { version: "1.8.2", firstRun: false, ...props });
  return view;
}

test("the resting line shows the version and a labeled button that checks in place", async (t) => {
  await installDom();
  const calls = lineCalls();
  const view = await renderLine({ updates: lineUpdates(calls) });
  try {
    assert.match(view.host.textContent, /Bindars 1\.8\.2/);
    assert.ok(view.host.querySelector('[role="status"]'), "the changing text is announced politely");
    const check = view.host.querySelector('button[aria-label="Check for Updates"]');
    assert.equal(check.textContent, "Check for Updates");
    assert.equal(check.getAttribute("title"), "Check for Updates");
    click(check);
    assert.deepEqual(calls.checks, ["inline"]);
  } finally { view.cleanup(); }
});

test("a failed check explains itself and offers Try Again", async (t) => {
  await installDom();
  const calls = lineCalls();
  const view = await renderLine({ updates: lineUpdates(calls, { problem: "Couldn't check for updates.", justUpdated: "1.8.2" }) });
  try {
    assert.equal(view.host.querySelector('[role="status"]').textContent, "Bindars 1.8.2 · Couldn't check for updates.");
    assert.ok(!view.host.querySelector('button[aria-label="Check for Updates"]'), "the button makes way for the answer");
    click(lineButton(view.host, "Try Again"));
    assert.deepEqual(calls.checks, ["inline"]);
  } finally { view.cleanup(); }
});

test("a check in flight shows that it is working", async (t) => {
  await installDom();
  const view = await renderLine({ updates: lineUpdates(lineCalls(), { phase: { kind: "checking" } }) });
  try {
    assert.equal(view.host.querySelector('[role="status"]').textContent, "Bindars 1.8.2 · Checking…");
    assert.ok(!view.host.querySelector('button[aria-label="Check for Updates"]'));
    assert.deepEqual(Array.from(view.host.querySelectorAll("button")), []);
  } finally { view.cleanup(); }
});

test("an up-to-date answer is a brief note", async (t) => {
  await installDom();
  const view = await renderLine({
    updates: lineUpdates(lineCalls(), { phase: { kind: "up-to-date", current: "1.8.2" } }),
  });
  try {
    assert.equal(view.host.querySelector('[role="status"]').textContent, "Bindars 1.8.2 · ✓ Up to date");
    const mark = Array.from(view.host.querySelectorAll('[role="status"] span'))
      .find((span) => span.textContent === "✓");
    assert.ok(mark, "the check mark is its own span");
    assert.equal(mark.getAttribute("aria-hidden"), "true");
    assert.deepEqual(Array.from(view.host.querySelectorAll("button")), []);
  } finally { view.cleanup(); }
});

test("a download in flight shows its progress", async (t) => {
  await installDom();
  const known = await renderLine({
    updates: lineUpdates(lineCalls(), { phase: { kind: "downloading", current: "1.8.2", version: "1.8.3", percent: 42 } }),
  });
  try {
    assert.equal(known.host.querySelector(".download-progress > span").style.transform, "scaleX(0.42)");
    assert.equal(known.host.querySelector(".download-progress").parentElement.textContent, "Downloading 1.8.3… 42%");
    assert.equal(known.host.querySelector('[role="status"]').textContent, "Bindars 1.8.2 · Downloading 1.8.3… 42%");
  } finally { known.cleanup(); }

  const unknown = await renderLine({
    updates: lineUpdates(lineCalls(), { phase: { kind: "downloading", current: "1.8.2", version: "1.8.3", percent: null } }),
  });
  try {
    assert.ok(unknown.host.querySelector('.download-progress > [data-indeterminate="true"]'));
    assert.equal(unknown.host.querySelector('[role="status"]').textContent, "Bindars 1.8.2 · Downloading 1.8.3…");
  } finally { unknown.cleanup(); }
});

test("a ready update offers the restart and the release notes", async (t) => {
  await installDom();
  const calls = lineCalls();
  const view = await renderLine({ updates: lineUpdates(calls, { phase: READY }) });
  try {
    assert.equal(view.host.querySelector('[role="status"]').textContent, "Bindars 1.6.5 is ready");
    click(lineButton(view.host, "Restart to Update"));
    click(lineButton(view.host, "What\u2019s New"));
    assert.deepEqual([calls.restarts, calls.pages], [1, 1]);
    assert.deepEqual(calls.checks, []);
  } finally { view.cleanup(); }
});

test("a download that failed offers Download Again", async (t) => {
  await installDom();
  const calls = lineCalls();
  const view = await renderLine({ updates: lineUpdates(calls, { phase: AVAILABLE }) });
  try {
    assert.equal(view.host.querySelector('[role="status"]').textContent, "Bindars 1.6.5 is available");
    click(lineButton(view.host, "Download Again"));
    click(lineButton(view.host, "What\u2019s New"));
    assert.deepEqual([calls.retries, calls.pages], [1, 1]);
  } finally { view.cleanup(); }
});

test("an update outside Applications points the way instead", async (t) => {
  await installDom();
  const calls = lineCalls();
  const view = await renderLine({
    updates: lineUpdates(calls, { phase: { ...AVAILABLE, installable: false } }),
  });
  try {
    assert.equal(
      view.host.querySelector('[role="status"]').textContent,
      "Bindars 1.6.5 is available · Move Bindars to Applications to update.",
    );
    click(lineButton(view.host, "What\u2019s New"));
    assert.deepEqual([calls.retries, calls.pages], [0, 1]);
    assert.ok(!lineButton(view.host, "Download Again"));
  } finally { view.cleanup(); }
});

test("a finished update leads with its greeting", async (t) => {
  await installDom();
  const calls = lineCalls();
  const view = await renderLine({ updates: lineUpdates(calls, { justUpdated: "1.8.3" }) });
  try {
    assert.equal(view.host.querySelector('[role="status"]').textContent, "Updated to Bindars 1.8.3");
    click(lineButton(view.host, "What\u2019s New"));
    click(view.host.querySelector('button[aria-label="Check for Updates"]'));
    assert.deepEqual([calls.pages, calls.checks], [1, ["inline"]]);
  } finally { view.cleanup(); }
});

test("where Bindars cannot update itself, the line shows only the version", async (t) => {
  await installDom();
  const calls = lineCalls();
  const view = await renderLine({ updates: lineUpdates(calls, { supported: false }) });
  try {
    assert.equal(view.host.textContent, "Bindars 1.8.2");
    assert.deepEqual(Array.from(view.host.querySelectorAll("button")), []);
  } finally { view.cleanup(); }

  const withoutUpdates = await renderLine({});
  try {
    assert.equal(withoutUpdates.host.textContent, "Bindars 1.8.2");
    assert.deepEqual(Array.from(withoutUpdates.host.querySelectorAll("button")), []);
  } finally { withoutUpdates.cleanup(); }
});

test("the automatic-update question sits under the Home version line and keeps keyboard focus there", async (t) => {
  await installDom();
  const calls = lineCalls();
  const answers = [];
  const updates = { ...lineUpdates(calls), askAutomatic: true, answerAutomatic: (turnOn) => answers.push(turnOn) };
  const view = await renderLine({ updates });
  try {
    const group = view.host.querySelector('[role="group"]');
    assert.ok(group, "the question is part of Home, not a floating card");
    assert.equal(document.getElementById(group.getAttribute("aria-labelledby")).textContent, "Download updates automatically?");
    assert.equal(document.getElementById(group.getAttribute("aria-describedby")).textContent,
      "Bindars checks GitHub about once a day. You choose when to restart.");
    assert.ok(view.host.firstElementChild.querySelector('button[aria-label="Check for Updates"]'), "the version line comes first");
    const learn = lineButton(group, "Learn more");
    const details = document.getElementById(learn.getAttribute("aria-controls"));
    assert.equal(learn.getAttribute("aria-expanded"), "false");
    assert.ok(details.hidden);
    learn.focus();
    click(learn);
    assert.equal(learn.getAttribute("aria-expanded"), "true");
    assert.ok(!details.hidden);
    assert.match(details.textContent, /GitHub sees your internet address. Your documents are never sent/);
    assert.match(details.textContent, /Bindars menu/);
    click(lineButton(group, "Show less"));
    assert.ok(details.hidden);
    assert.ok(document.activeElement === learn);
    assert.deepEqual(answers, [], "opening the details never makes a choice");
    assert.deepEqual(calls.checks, [], "reading the details never starts a check");
    const turnOn = lineButton(view.host, "Turn On");
    turnOn.focus();
    click(turnOn);
    assert.deepEqual(answers, [true]);
    view.render({ updates: { ...updates, askAutomatic: false } });
    assert.ok(!view.host.querySelector('[role="group"]'));
    assert.ok(document.activeElement === view.host.querySelector('button[aria-label="Check for Updates"]'),
      "focus stays on the version line after the question leaves");
  } finally { view.cleanup(); }

  const declined = await renderLine({ updates, firstRun: true });
  try {
    click(lineButton(declined.host, "No Thanks"));
    assert.deepEqual(answers, [true, false]);
  } finally { declined.cleanup(); }

  const unsupported = await renderLine({ updates: { ...updates, supported: false } });
  try {
    assert.ok(!unsupported.host.querySelector('[role="group"]'));
  } finally { unsupported.cleanup(); }
});

test("the reader has no floating update question", () => {
  const app = fs.readFileSync(path.join(__dirname, "../src/App.tsx"), "utf8");
  assert.doesNotMatch(app, /UpdateQuestion/);
  assert.match(app, /askAutomatic, answerAutomatic/);
});

// --- The toolbar pill ---

function renderHeader(pillProps = {}) {
  return renderComponent(Header, {
    fileName: "example.md", filePath: null, fileType: "markdown", theme: "light",
    progressTextRef: { current: null }, canPresent: false,
    readerControlsVisible: false, readerControlsTriggerRef: { current: null },
    readerControlsId: "reader-controls", onToggleReaderControls: () => {},
    onPrint: () => {}, onPresent: () => {},
    ...pillProps,
  });
}

test("the toolbar has no update pill when nothing is offered", async (t) => {
  const view = renderHeader({ updatePill: null, onUpdatePill: () => {} });
  try {
    assert.ok(!view.host.textContent.includes("Restart to Update"));
    assert.ok(!view.host.textContent.includes("Downloading"));
  } finally { view.cleanup(); }
});

test("a ready update offers Restart to Update in the toolbar", async (t) => {
  let pressed = 0;
  const view = renderHeader({ updatePill: { label: "Restart to Update", busy: false, ready: true }, onUpdatePill: () => { pressed += 1; } });
  try {
    const pill = buttonWithLabelText(view.host, "Restart to Update");
    assert.equal(pill.getAttribute("title"), "Restart Bindars to finish updating");
    assert.match(pill.className, /text-accent-text/);
    assert.equal(pill.disabled, false);
    click(pill);
    assert.equal(pressed, 1);
  } finally { view.cleanup(); }
});

test("a downloading pill shows its progress and cannot be pressed", async (t) => {
  let pressed = 0;
  const view = renderHeader({
    updatePill: { label: "Downloading 42%", percent: 42, busy: true, ready: false },
    onUpdatePill: () => { pressed += 1; },
  });
  try {
    const pill = buttonWithLabelText(view.host, "Downloading 42%");
    assert.equal(pill.querySelector(".download-progress > span").style.transform, "scaleX(0.42)");
    assert.equal(pill.disabled, true);
    assert.equal(pill.getAttribute("aria-disabled"), "true");
    assert.ok(!pill.className.includes("hover:bg-bg-hover"), "a busy pill has no hover change");
    click(pill);
    assert.equal(pressed, 0, "a disabled pill does nothing");
  } finally { view.cleanup(); }
});

test("an available update offers Update without the restart's emphasis", async (t) => {
  let pressed = 0;
  const view = renderHeader({ updatePill: { label: "Update", busy: false, ready: false }, onUpdatePill: () => { pressed += 1; } });
  try {
    const pill = buttonWithLabelText(view.host, "Update");
    assert.equal(pill.getAttribute("title"), null);
    assert.match(pill.className, /text-text-primary/);
    assert.ok(!pill.className.includes("text-accent-text"));
    click(pill);
    assert.equal(pressed, 1);
  } finally { view.cleanup(); }
});
