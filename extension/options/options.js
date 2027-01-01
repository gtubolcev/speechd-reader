/* Copyright (C) 2026 Grigory Tuboltsev; SPDX-License-Identifier: MIT */
"use strict";

const $ = (id) => document.getElementById(id);
const ALL_SITES = {origins: ["<all_urls>"]};
const msg = (name) => browser.i18n.getMessage(name);

document.documentElement.lang = browser.i18n.getUILanguage();
document.title = msg("settingsTitle");   // Firefox adds the extension's name
for (const el of document.querySelectorAll("[data-i18n]"))
  el.textContent = msg(el.dataset.i18n);
for (const el of document.querySelectorAll("[data-i18n-label]"))
  el.setAttribute("aria-label", msg(el.dataset.i18nLabel));

function status(e) {
  $("status").textContent = e ? String(e.message || e) : "";
}

/* one write after another: two quick changes must not undo each other */
let writes = Promise.resolve();
function save(change) {
  writes = writes.then(async () => {
    const {settings = {rate: null}} = await browser.storage.local.get("settings");
    await browser.storage.local.set({settings: Object.assign(settings, change)});
    status();
  }).catch(status);
}

const LINK_MAX = 40;

/* the limit is for reading the address */
function limitState() {
  const word = document.querySelector("input[name=links][value=word]").checked;
  $("link-limit").disabled = word;
  $("link-max").disabled = word || !$("link-limit").checked;
}

function saveLimit() {
  const max = Math.round(Number($("link-max").value)) || LINK_MAX;
  $("link-max").value = Math.min(500, Math.max(10, max));
  limitState();
  save({linkLimit: $("link-limit").checked, linkMax: Number($("link-max").value)});
}

function show(settings) {
  const s = Object.assign({rate: null}, settings);
  const notes = s.footnotes === true ? "read" : "skip";
  document.querySelector(`input[name=footnotes][value=${notes}]`).checked = true;
  $("tables").checked = !!s.tables;
  $("section-word").checked = !!s.sectionWord;
  const captions = s.captions === "plain" || s.captions === "skip" ? s.captions : "mark";
  document.querySelector(`input[name=captions][value=${captions}]`).checked = true;
  const links = s.links === "word" ? "word" : "full";
  document.querySelector(`input[name=links][value=${links}]`).checked = true;
  $("link-limit").checked = !!s.linkLimit;
  $("link-max").value = s.linkMax || LINK_MAX;
  limitState();
  $("buttons").checked = s.buttons !== false;
  $("panel").checked = s.panel !== false;
  $("frames").checked = s.frames !== false;
  $("rate-default").checked = s.rate === null;
  $("rate").value = s.rate === null ? 0 : s.rate;
  $("rate").disabled = s.rate === null;
  $("rate-value").textContent = s.rate === null ? "" : s.rate;
}

async function showAllSites() {
  $("allsites").checked = await browser.permissions.contains(ALL_SITES);
}

for (const radio of document.querySelectorAll("input[name=footnotes]"))
  radio.onchange = () => save({footnotes: radio.value === "read"});
for (const radio of document.querySelectorAll("input[name=captions]"))
  radio.onchange = () => save({captions: radio.value});
for (const radio of document.querySelectorAll("input[name=links]"))
  radio.onchange = () => {
    limitState();
    save({links: radio.value});
  };
$("tables").onchange = () => save({tables: $("tables").checked});
$("section-word").onchange = () => save({sectionWord: $("section-word").checked});
$("link-limit").onchange = saveLimit;
$("link-max").onchange = saveLimit;
$("buttons").onchange = () => save({buttons: $("buttons").checked});
$("panel").onchange = () => save({panel: $("panel").checked});
$("frames").onchange = () => save({frames: $("frames").checked});
function saveRate() {
  const rate = $("rate-default").checked ? null : Number($("rate").value);
  $("rate").disabled = rate === null;
  $("rate-value").textContent = rate === null ? "" : rate;
  save({rate});
}
$("rate-default").onchange = saveRate;
$("rate").oninput = () => { $("rate-value").textContent = $("rate").value; };
$("rate").onchange = saveRate;
// the request must come straight from the click: no await before it
$("allsites").onchange = () => {
  const want = $("allsites").checked;
  (want ? browser.permissions.request(ALL_SITES) : browser.permissions.remove(ALL_SITES))
    .then(showAllSites)
    .catch((e) => { $("allsites").checked = !want; status(e); });
};

// the popup, a panel or about:addons may change the same things
browser.storage.onChanged.addListener((changes) => {
  if (changes.settings)
    show(changes.settings.newValue);
});
browser.permissions.onAdded.addListener(showAllSites);
browser.permissions.onRemoved.addListener(showAllSites);
addEventListener("keydown", (e) => {
  if (e.key === "Escape")
    window.close();
});

browser.storage.local.get("settings").then((r) => show(r.settings)).catch(status);
showAllSites().catch(status);
