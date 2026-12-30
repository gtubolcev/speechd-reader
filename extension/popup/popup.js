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
  for (const id of ["prev", "pause", "next", "stop"])
    $(id).disabled = !s.active;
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
  $("rate-default").checked = settings.rate === null;
  $("rate").value = settings.rate === null ? 0 : settings.rate;
  $("rate").disabled = settings.rate === null;
  $("rate-value").textContent = settings.rate === null ? "" : settings.rate;
  showPin(settings.panel !== false);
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
$("prev").onclick = () => run("prev");
$("pause").onclick = async () => { await run("toggle-pause"); refresh(); };
$("next").onclick = () => run("next");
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
$("rate-default").onchange = saveRate;
// the popup closes when it loses the focus: 📌 keeps its controls in the
// page, and takes them away again when they are there
let panelOn = true;
function showPin(on) {
  panelOn = on;
  $("pin").setAttribute("aria-pressed", String(on));
}
$("pin").onclick = async () => {
  showPin(!panelOn);
  save({panel: panelOn});
  const r = await run(panelOn ? "panel" : "panel-hide");
  if (panelOn && r && r.ok) done();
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
