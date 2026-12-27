/* Copyright (C) 2026 Grigory Tuboltsev; SPDX-License-Identifier: MIT */
"use strict";

const $ = (id) => document.getElementById(id);
let tab = null;

document.documentElement.lang = browser.i18n.getUILanguage();
for (const el of document.querySelectorAll("[data-i18n]"))
  el.textContent = browser.i18n.getMessage(el.dataset.i18n);
for (const el of document.querySelectorAll("[data-i18n-title]"))
  el.title = browser.i18n.getMessage(el.dataset.i18nTitle);

function status(text, error = false) {
  $("status").textContent = text || "";
  $("status").classList.toggle("error", error);
}

async function currentTab() {
  [tab] = await browser.tabs.query({active: true, currentWindow: true});
}

async function run(action, extra = {}) {
  try {
    await currentTab();
    if (!tab)
      return null;
    const r = await browser.runtime.sendMessage(Object.assign({type: "run", tab: tab.id, action}, extra));
    if (r && r.error)
      status(r.error, true);
    return r;
  } catch (e) {
    status(String(e.message || e), true);
    return null;
  }
}

async function refresh() {
  const s = await run("state");
  if (!s || s.error)
    return;
  $("pause").disabled = $("stop").disabled = !s.active;
  $("pause").textContent = s.paused ? "▶" : "⏸";
  $("lang").value = s.lang || "";
  const bg = await browser.runtime.sendMessage({type: "status"});
  if (bg && bg.lastError)
    status(bg.lastError, true);
}

/* who would speak this page */
async function showVoice() {
  const r = await run("voice");
  $("voice").textContent = (r && r.text) || "";
}

async function fillLanguages() {
  const names = new Intl.DisplayNames([navigator.language], {type: "language"});
  const codes = new Set([...(await browser.i18n.getAcceptLanguages()), navigator.language,
    "en", "ru", "uk", "de", "fr", "es", "it", "pl", "cs", "pt", "zh", "ja"]
    .map((c) => c.split("-")[0].toLowerCase()));
  for (const c of [...codes].sort((a, b) => names.of(a).localeCompare(names.of(b)))) {
    const o = document.createElement("option");
    o.value = c;
    o.textContent = names.of(c) + " (" + c + ")";
    $("lang").append(o);
  }
}

async function loadSettings() {
  const {settings = {rate: null}} = await browser.storage.local.get("settings");
  $("footnotes").checked = settings.footnotes === true;
  $("buttons").checked = settings.buttons !== false;
  $("panel").checked = settings.panel !== false;
  $("allsites").checked = await browser.permissions.contains(ALL_SITES);
  $("rate-default").checked = settings.rate === null;
  $("rate").value = settings.rate === null ? 0 : settings.rate;
  $("rate").disabled = settings.rate === null;
  $("rate-value").textContent = settings.rate === null ? "" : settings.rate;
  syncPin();
}

async function save(change) {
  const {settings = {rate: null}} = await browser.storage.local.get("settings");
  await browser.storage.local.set({settings: Object.assign(settings, change)});
}

function saveRate() {
  const rate = $("rate-default").checked ? null : Number($("rate").value);
  $("rate").disabled = rate === null;
  $("rate-value").textContent = rate === null ? "" : rate;
  save({rate});
}

// the popup gets out of the way
const done = () => window.close();
$("auto").onclick = async () => { const r = await run("auto"); if (r && r.ok) done(); };
$("page").onclick = async () => { const r = await run("page"); if (r && r.ok) done(); };
$("pick").onclick = async () => { await run("pick-element"); done(); };
$("pause").onclick = async () => { await run("toggle-pause"); refresh(); };
$("stop").onclick = async () => { await run("stop"); refresh(); };
$("lang").onchange = async () => {
  await run("set-lang", {lang: $("lang").value});
  showVoice();
};
$("options").onclick = async () => {
  try {
    await browser.runtime.sendMessage({type: "options"});
    done();
  } catch (e) {
    status(String(e.message || e), true);
  }
};
$("rate").oninput = saveRate;
$("footnotes").onchange = () => save({footnotes: $("footnotes").checked});
$("buttons").onchange = () => {
  save({buttons: $("buttons").checked});
  run("buttons", {on: $("buttons").checked});
};
// 📌 and the checkbox are one switch: 📌 is pressed while the panel is on
function syncPin() {
  $("pin").setAttribute("aria-pressed", String($("panel").checked));
}
$("panel").onchange = () => {
  save({panel: $("panel").checked});
  syncPin();
  return run($("panel").checked ? "panel" : "panel-hide");
};
// the request must come straight from the click: no await before it
const ALL_SITES = {origins: ["<all_urls>"]};
$("allsites").onchange = () => {
  const want = $("allsites").checked;
  (want ? browser.permissions.request(ALL_SITES) : browser.permissions.remove(ALL_SITES))
    .then(async () => { $("allsites").checked = await browser.permissions.contains(ALL_SITES); })
    .catch((e) => { $("allsites").checked = !want; status(String(e.message || e), true); });
};
$("rate-default").onchange = saveRate;
// the popup closes when it loses the focus: 📌 keeps its controls in the
// page, and takes them away again when they are there
$("pin").onclick = async () => {
  $("panel").checked = !$("panel").checked;
  const r = await $("panel").onchange();
  if ($("panel").checked && r && r.ok) done();
};

(async () => {
  await fillLanguages();
  await loadSettings();
  // opening the popup is the user's gesture that lets the extension into
  // the page (activeTab): go in once, so the ▶ buttons show up there
  const attached = await run("attach");
  refresh();
  if (attached && !attached.error)
    showVoice();
})();
