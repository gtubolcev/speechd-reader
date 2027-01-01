/*
 * Copyright (C) 2026 Grigory Tuboltsev
 * SPDX-License-Identifier: MIT
 *
 * Owns the connection to the native host and decides which tab speaks: one
 * tab at a time, starting in another tab stops the first. The content
 * script of the speaking tab keeps the queue; this only relays.
 */
"use strict";

const HOST = "speechd_reader";
const IDLE_DISCONNECT_MS = 5 * 60 * 1000;

let port = null;
let speakingTab = null;      // tab id whose utterances are in the host
let speakingFrame = 0;       // and the frame of it that reads; 0: the page
let nextId = 1;
const pending = new Map();   // host id -> {tab, frame, id (the frame's own)}
const asking = new Map();    // host id -> answer(), questions about the voice
const ASK_TIMEOUT_MS = 10000;
let idleTimer = null;
let lastError = null;
let paused = false;          // the speaking tab is paused

/* tell every tab's panel who speaks, so it can stop or pause any tab */
async function broadcast() {
  for (const t of await browser.tabs.query({}).catch(() => []))
    browser.tabs.sendMessage(t.id, {type: "busy", speaking: speakingTab !== null,
                                    own: t.id === speakingTab && speakingFrame === 0,
                                    paused}, {frameId: 0})
      .catch(() => {});
}

function hostPort() {
  if (port)
    return port;
  port = browser.runtime.connectNative(HOST);
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener((p) => {
    const err = p.error ? p.error.message : "the speech host quit";
    port = null;
    lastError = err;
    for (const {tab, frame, id} of pending.values())
      toTab(tab, {type: "event", event: "error", id, message: err}, frame);
    pending.clear();
    for (const answer of [...asking.values()])
      answer({error: err});
    speakingTab = null;
    paused = false;
    broadcast();
  });
  const settings = currentSettings;
  if (settings.rate !== null)
    port.postMessage({cmd: "rate", value: settings.rate});
  return port;
}

function touch() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (port && pending.size === 0 && asking.size === 0) {
      port.disconnect();
      port = null;
    }
  }, IDLE_DISCONNECT_MS);
}

function toTab(tab, msg, frame = 0) {
  browser.tabs.sendMessage(tab, msg, {frameId: frame}).catch(() => {});
}

/* to the frame that reads */
function toReader(msg) {
  if (speakingTab !== null)
    toTab(speakingTab, msg, speakingFrame);
}

function onHostMessage(msg) {
  if (!msg || typeof msg !== "object")
    return;
  if (msg.event === "error" && msg.id == null) {
    lastError = msg.message;
    return;
  }
  const answer = asking.get(msg.id);
  if (answer) {
    answer(msg.event === "voice"
           ? {synthesizer: msg.synthesizer, voice: msg.voice, auto: msg.auto}
           : {error: msg.message});
    touch();
    return;
  }
  const p = pending.get(msg.id);
  if (!p)
    return;
  if (msg.event !== "begin" && msg.event !== "mark")
    pending.delete(msg.id);
  toTab(p.tab, {type: "event", event: msg.event, id: p.id, part: msg.part, message: msg.message},
        p.frame);
  touch();
}

/* which synthesizer and voice would speak @lang */
function askVoice(lang) {
  return new Promise((resolve) => {
    const id = nextId++;          // shared with "speak": errors carry the id
    let timer = null;
    const answer = (r) => {
      clearTimeout(timer);
      asking.delete(id);
      resolve(r);
    };
    timer = setTimeout(answer, ASK_TIMEOUT_MS, {error: "the speech host does not answer"});
    asking.set(id, answer);
    try {
      hostPort().postMessage({cmd: "voice", id, lang: lang || null});
    } catch (e) {
      answer({error: String(e)});
    }
    touch();
  });
}

/* @except: the frame of the speaking tab that asked, which has stopped
 * already */
function stopAll(except = null) {
  if (port)
    port.postMessage({cmd: "stop"});
  // the host answers with cancel events, which the tab would take for
  // "speechd dropped this one, go on": tell it to stop instead
  const readers = new Map([...pending.values()].map((p) => [p.tab + " " + p.frame, p]));
  if (speakingTab !== null)
    readers.set(speakingTab + " " + speakingFrame, {tab: speakingTab, frame: speakingFrame});
  pending.clear();
  const was = speakingTab;
  speakingTab = null;
  speakingFrame = 0;
  paused = false;
  for (const {tab, frame} of readers.values())
    if (!except || except.tab !== tab || except.frame !== frame)
      toTab(tab, {type: "stopped"}, frame);
  if (was !== null)
    broadcast();
}

/* settings shared with the popup */
let currentSettings = {rate: null};
browser.storage.local.get("settings").then((r) => {
  if (r.settings)
    currentSettings = Object.assign(currentSettings, r.settings);
});
browser.storage.onChanged.addListener((changes) => {
  if (!changes.settings)
    return;
  const old = currentSettings.rate;
  currentSettings = Object.assign({rate: null, buttons: true}, changes.settings.newValue);
  if (port && currentSettings.rate !== old)
    port.postMessage({cmd: "rate", value: currentSettings.rate});
});

/* one settings window: a second ⚙ brings the first to the front */
const OPTIONS_PAGE = "options/options.html";
let optionsOpening = null;   // while a window is being made
let optionsWindow = null;

async function showOptions() {
  // also finds the one opened from about:addons, or before the background
  // page was last suspended
  for (const view of browser.extension.getViews()) {
    if (view.location.pathname !== "/" + OPTIONS_PAGE)
      continue;
    const tab = await view.browser.tabs.getCurrent();
    if (tab) {
      await browser.tabs.update(tab.id, {active: true});
      await browser.windows.update(tab.windowId, {focused: true});
      return;
    }
  }
  if (optionsWindow !== null) {       // made, its page not loaded yet
    try {
      await browser.windows.update(optionsWindow, {focused: true});
      return;
    } catch (e) {
      optionsWindow = null;           // closed since
    }
  }
  const w = await browser.windows.create({type: "popup", width: 480, height: 680,
                                          url: browser.runtime.getURL(OPTIONS_PAGE)});
  optionsWindow = w.id;
}

function openOptions() {
  if (!optionsOpening)
    optionsOpening = showOptions().finally(() => { optionsOpening = null; });
  return optionsOpening;
}

browser.runtime.onMessage.addListener((msg, sender) => {
  const tab = sender.tab ? sender.tab.id : null;
  const frame = sender.frameId || 0;
  const reading = tab !== null && tab === speakingTab && frame === speakingFrame;
  switch (msg && msg.type) {
  case "speak": {
    if (tab === null || !Array.isArray(msg.parts))
      return;
    if (speakingTab !== null && !reading) {
      stopAll();
    }
    if (speakingTab === null) {
      speakingTab = tab;
      speakingFrame = frame;
      paused = false;
      broadcast();
    }
    const id = nextId++;
    pending.set(id, {tab, frame, id: msg.id});
    try {
      hostPort().postMessage({cmd: "speak", id, parts: msg.parts, lang: msg.lang || null});
    } catch (e) {
      pending.delete(id);
      toTab(tab, {type: "event", event: "error", id: msg.id, message: String(e)}, frame);
    }
    touch();
    return;
  }
  case "stop":        // from the page it also stops a frame of it
    if (tab === null)
      stopAll();
    else if (tab === speakingTab && (reading || frame === 0))
      stopAll({tab, frame});
    return;
  case "pause":
  case "resume":
    // the tab cancels on pause and speaks the sentences again on resume
    if (tab === null || reading) {
      if (msg.type === "pause" && port) {
        port.postMessage({cmd: "stop"});
        pending.clear();      // their cancel events mean nothing to the tab
      }
      paused = msg.type === "pause";
      broadcast();
    }
    return;
  case "skip":        // to another paragraph: forget what is queued
    if (reading) {
      if (port)
        port.postMessage({cmd: "stop"});
      pending.clear();
    }
    return;
  case "done":        // the tab read to the end or gave up
    if (reading) {
      speakingTab = null;
      speakingFrame = 0;
      paused = false;
      broadcast();
    }
    return;
  case "stop-any":    // a panel in a tab that does not speak
    stopAll();
    return;
  case "pause-any":
    toReader({type: "action", action: "toggle-pause"});
    return;
  case "skip-any":
    if (msg.action === "prev" || msg.action === "next")
      toReader({type: "action", action: msg.action});
    return;
  case "frame-lang":
    if (tab === speakingTab && speakingFrame !== 0)
      toReader({type: "action", action: "set-lang", lang: msg.lang});
    return;
  case "read-frame":
    if (tab !== null && frame === 0)
      return readFrame(tab, msg);
    return;
  case "status":
    return Promise.resolve({speakingTab, speakingFrame, lastError, paused, you: tab});
  case "voice":
    return askVoice(msg.lang);
  case "options":
    return openOptions();
  case "run":         // from the popup
    return runInTab(msg.tab, msg.action, {lang: msg.lang});
  case "shortcuts":   // the page's script: our keys, to win over accesskeys
    return browser.commands.getAll().then((all) =>
      all.filter((c) => c.shortcut).map((c) => ({name: c.name, shortcut: c.shortcut})));
  case "command":     // one of our keys, taken from a page accesskey
    if (tab !== null && sender.frameId === 0)
      onCommand(String(msg.name), sender.tab);
    return;
  }
});

browser.tabs.onRemoved.addListener((tab) => {
  if (tab === speakingTab)
    stopAll();
});

/* injection on demand: activeTab gives us the page after a user gesture */
async function inject(tab) {
  const [{result}] = await browser.scripting.executeScript({
    target: {tabId: tab}, func: () => typeof window.__speechdReader === "object",
  });
  if (result)
    return;
  await browser.scripting.insertCSS({target: {tabId: tab}, files: ["content/reader.css"]});
  await browser.scripting.executeScript({
    target: {tabId: tab},
    files: ["lib/Readability.js", "content/reader.js"],
  });
}

/*
 * A page that is one big frame: go into the frames we may enter and let the
 * one with the most text read. activeTab enters only frames of the page's
 * own site; others need the right to all sites (@blocked: offer that).
 */
const MIN_FRAME_TEXT = 200;  // characters; less is a player or an ad

async function readFrame(tab, {action, length, lang}) {
  let best = null, most = Math.max(length, MIN_FRAME_TEXT);
  try {
    const found = await browser.scripting.executeScript({
      target: {tabId: tab, allFrames: true}, func: () => typeof window.__speechdReader === "object",
    });
    for (const {frameId, result} of found) {
      if (!frameId)
        continue;
      try {
        if (!result) {
          const target = {tabId: tab, frameIds: [frameId]};
          await browser.scripting.insertCSS({target, files: ["content/reader.css"]});
          await browser.scripting.executeScript({target, files: ["lib/Readability.js", "content/reader.js"]});
        }
        const n = await browser.tabs.sendMessage(tab, {type: "action", action: "measure", of: action}, {frameId});
        if (n > most) {
          most = n;
          best = frameId;
        }
      } catch (e) {
        // gone meanwhile, or not to be scripted
      }
    }
  } catch (e) {
    // no frame to be entered
  }
  if (best === null)
    return {ok: false, blocked: !(await browser.permissions.contains(ALL_SITES))};
  return browser.tabs.sendMessage(tab, {type: "action", action, lang}, {frameId: best});
}

/* what the popup and the keys do goes to the frame that reads */
const READER_ACTIONS = ["state", "toggle-pause", "prev", "next", "stop", "voice", "set-lang"];

async function runInTab(tab, action, extra = {}) {
  if (tab === speakingTab && speakingFrame !== 0 && READER_ACTIONS.includes(action)) {
    try {
      const msg = Object.assign({type: "action", action}, extra);
      const r = await browser.tabs.sendMessage(tab, msg, {frameId: speakingFrame});
      // the page keeps the language for the next reading
      if (action === "set-lang")
        browser.tabs.sendMessage(tab, msg, {frameId: 0}).catch(() => {});
      return r;
    } catch (e) {
      // the frame is gone: ask the page
    }
  }
  // the popup asks for the state often: never inject only for that
  if (action === "state") {
    try {
      return await browser.tabs.sendMessage(tab, {type: "action", action}, {frameId: 0});
    } catch (e) {
      return {active: false};
    }
  }
  try {
    await inject(tab);
  } catch (e) {
    return {error: browser.i18n.getMessage("cantRead", e.message)};
  }
  return browser.tabs.sendMessage(tab, Object.assign({type: "action", action}, extra), {frameId: 0});
}

/* with the optional right to every site, the script (▶ buttons, panel)
 * goes into every page by itself; without it, only after a user's action */
const ALL_SITES = {origins: ["<all_urls>"]};
const SCRIPT_ID = "reader";

async function syncAllSites(injectOpen = false) {
  const all = await browser.permissions.contains(ALL_SITES);
  const ours = await browser.scripting.getRegisteredContentScripts({ids: [SCRIPT_ID]});
  if (all && !ours.length) {
    await browser.scripting.registerContentScripts([{
      id: SCRIPT_ID, matches: ["<all_urls>"], runAt: "document_idle",
      js: ["lib/Readability.js", "content/reader.js"], css: ["content/reader.css"],
    }]).catch(() => {});  // the call at startup may have just done it
  } else if (!all && ours.length) {
    await browser.scripting.unregisterContentScripts({ids: [SCRIPT_ID]});
  }
  if (all && injectOpen) {
    for (const t of await browser.tabs.query({url: ["http://*/*", "https://*/*", "file:///*"]}))
      inject(t.id).catch(() => {});
  }
}
syncAllSites().catch(() => {});
browser.permissions.onAdded.addListener(() => syncAllSites(true).catch(() => {}));
browser.permissions.onRemoved.addListener(() => syncAllSites().catch(() => {}));

/* context menu: an event page must create it only once */
browser.runtime.onInstalled.addListener(() => {
  // a reload or an update: open pages get the new script, where we may
  syncAllSites(true).catch(() => {});
  browser.menus.create({id: "read-selection", title: browser.i18n.getMessage("menuSelection"), contexts: ["selection"]});
  browser.menus.create({id: "read-from-here", title: browser.i18n.getMessage("menuFromHere"), contexts: ["page", "link", "image"]});
  browser.menus.create({id: "read-article", title: browser.i18n.getMessage("menuArticle"), contexts: ["page"]});
  browser.menus.create({id: "pick-element", title: browser.i18n.getMessage("menuPick"), contexts: ["page"]});
  browser.menus.create({id: "panel", title: browser.i18n.getMessage("menuPanel"), contexts: ["page"]});
});

browser.menus.onClicked.addListener((info, tab) => {
  const extra = {targetElementId: info.targetElementId};
  runInTab(tab.id, info.menuItemId === "read-selection" ? "selection" : info.menuItemId.replace(/^read-/, ""), extra);
});

async function onCommand(command, tab) {
  tab = tab || (await browser.tabs.query({active: true, currentWindow: true}))[0];
  if (!tab)
    return;
  if (command === "stop")
    return stopAll();
  // these act on the tab that speaks, from any tab
  const action = {"pause": "toggle-pause", "prev-paragraph": "prev", "next-paragraph": "next"}[command];
  if (action) {
    if (speakingTab !== null)
      return toReader({type: "action", action});
    return action === "toggle-pause" ? runInTab(tab.id, action) : undefined;
  }
  if (command === "read-article" || command === "pick-element")
    runInTab(tab.id, command === "read-article" ? "auto" : "pick-element");
}
browser.commands.onCommand.addListener(onCommand);
