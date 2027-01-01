// Copyright (C) 2026 Grigory Tuboltsev
// SPDX-License-Identifier: MIT
// The reading queue of content/reader.js (fill, takeGroup, the events,
// requeueLost) with the page and the browser stubbed: node tests/test_queue.js
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const src = fs.readFileSync(path.join(__dirname, "..", "extension", "content", "reader.js"), "utf8");
const lines = src.split("\n");
// the source from the line that starts with `from` up to (not including)
// the line that starts with `to`
function slice(from, to) {
  const a = lines.findIndex((l) => l.startsWith(from));
  const b = lines.findIndex((l, i) => i > a && l.startsWith(to));
  assert(a >= 0 && b > a, from);
  return lines.slice(a, b).join("\n") + "\n";
}
const code =
  lines.filter((l) => /^const (IN_FLIGHT|GROUP_SENTENCES|GROUP_CHARS|HEADING_PAUSE|SKIP_SETTLE) /.test(l)).join("\n") +
  "\n" + slice("const reader = {", "/* ---------- a small notice");

// not in a frame: its own top
function topWindow() {
  const w = {innerHeight: 1000};
  w.top = w;
  return w;
}

function make(settings = {}) {
  const sent = [], notices = [];
  const browser = {
    runtime: {sendMessage: (m) => { sent.push(m); return Promise.resolve(); }},
    i18n: {getMessage: (k) => k},
  };
  // a unit is a list of sentences; its text is what they say
  const stubs = {
    browser,
    hlSentence: {clear() {}, add() {}}, hlBlock: {clear() {}, add() {}},
    panelUpdate() {}, tipRefresh() {}, notice: (t) => notices.push(t),
    document: {createRange: () => ({selectNodeContents() {}})},
    window: topWindow(),
    detect: async () => "en", siteCorrections: {},
    // units that share a row are cells of it
    rowOf: (u) => u.row || u,
    // a unit with a tag name is a heading
    headingOf: (u) => u.tagName ? u : null,
    sectionWord: !!settings.sectionWord,
    unitText: (u) => ({text: u.join(" ")}),
    langOf: async () => "en",
    fitSentences: (ss) => ss,
    sentencesOf: (u, lang) => u.map((text) => ({text, lang, range: {getBoundingClientRect: () => ({})}})),
  };
  // the whole page, for ⏭ ⏮ past an end of a chosen part
  stubs.Node = {DOCUMENT_POSITION_PRECEDING: 2};
  stubs.captions = settings.captions || "mark";
  stubs.articleUnits = stubs.pageUnits = () => settings.page;
  const names = Object.keys(stubs);
  const api = new Function(...names, code +
    "return {reader, start, stop, fill, onEvent, requeueLost, skip};")(...names.map((n) => stubs[n]));
  return Object.assign(api, {sent, notices});
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const speaks = (t) => t.sent.filter((m) => m.type === "speak");

async function main() {
  // two paragraphs in flight, the third after an end
  {
    const t = make();
    await t.start([["A1.", "A2."], ["B1."], ["C1."]]);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts), [["A1.", "A2."], ["B1."]]);
    t.onEvent({event: "end", id: 1});
    await tick();
    assert.deepStrictEqual(speaks(t).map((m) => m.parts)[2], ["C1."]);
    t.onEvent({event: "end", id: 2});
    t.onEvent({event: "end", id: 3});
    await tick();
    assert(t.sent.some((m) => m.type === "done") && !t.reader.active);
  }
  // a cancel from another client: the paragraph again from the sentence
  // that was sounding, before the one that was queued behind it
  {
    const t = make();
    await t.start([["A1.", "A2.", "A3."], ["B1."], ["C1."]]);
    t.onEvent({event: "mark", id: 1, part: 1});
    t.onEvent({event: "cancel", id: 1});
    t.onEvent({event: "cancel", id: 2});
    await tick(80);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(2), [["A2.", "A3."], ["B1."]]);
    assert(t.reader.active && !t.notices.length);
  }
  // our own stop: the cancels that follow change nothing
  {
    const t = make();
    await t.start([["A1."], ["B1."], ["C1."]]);
    t.stop();
    t.onEvent({event: "cancel", id: 1});
    await tick(80);
    assert.strictEqual(speaks(t).length, 2);
  }
  // lost three times: given up with a notice; cancels are allowed more
  {
    const t = make();
    await t.start([["A1."], ["B1."]]);
    for (let i = 0; i < 4 && t.reader.active; i++) {
      for (const x of [...t.reader.sent])
        t.onEvent({event: "lost", id: x.id});
      await tick(80);
    }
    assert(!t.reader.active && t.notices.length === 1, t.notices);
    const u = make();
    await u.start([["A1."], ["B1."]]);
    for (let i = 0; i < 10; i++) {
      for (const x of [...u.reader.sent])
        u.onEvent({event: "cancel", id: x.id});
      await tick(80);
    }
    assert(u.reader.active && !u.notices.length);
  }
  // grouping: at most GROUP_SENTENCES of one paragraph
  {
    const t = make();
    await t.start([Array.from({length: 10}, (_, i) => "S" + i + ".")]);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts.length), [8, 2]);
  }
  // a heading waits for what sounds to end, then for a rest
  {
    const t = make();
    await t.start([["A1."], Object.assign(["H."], {tagName: "H2"}), ["B1."]]);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts), [["A1."]]);
    t.onEvent({event: "end", id: 1});
    await tick();
    assert.strictEqual(speaks(t).length, 1);
    await tick(800);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(1), [["H."], ["B1."]]);
    // no rest before the heading the reading starts with, none after a stop
    const u = make();
    await u.start([Object.assign(["H."], {tagName: "H2"}), ["B1."]]);
    assert.strictEqual(speaks(u).length, 2);
    const v = make();
    await v.start([["A1."], Object.assign(["H."], {tagName: "H2"})]);
    v.onEvent({event: "end", id: 1});
    v.stop();
    await tick(800);
    assert.strictEqual(speaks(v).length, 1);
  }
  // "Section" before a heading, not before the title
  {
    const t = make({sectionWord: true});
    await t.start([Object.assign(["Title"], {tagName: "H1"}), Object.assign(["H."], {tagName: "H2"})]);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts), [["Title"]]);
    t.onEvent({event: "end", id: 1});
    await tick(800);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(1), [["Section. H."]]);
  }
  // ⏭: the queued is dropped, the next paragraph after the presses settle
  {
    const t = make();
    await t.start([["A1.", "A2."], ["B1."], ["C1."], ["D1."]]);
    await t.skip(1);
    assert(t.sent.some((m) => m.type === "skip"));
    assert.strictEqual(speaks(t).length, 2);       // silent while settling
    t.onEvent({event: "cancel", id: 1});           // of what was dropped
    await t.skip(1);
    await tick(400);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(2), [["C1."], ["D1."]]);
    assert.strictEqual(t.sent.filter((m) => m.type === "skip").length, 1);
  }
  // presses that do not wait for each other add up
  {
    const t = make();
    await t.start([["A1."], ["B1."], ["C1."], ["D1."]]);
    await Promise.all([t.skip(1), t.skip(1), t.skip(1)]);
    await tick(400);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(2), [["D1."]]);
  }
  // ⏮: first to the start of this paragraph, then to the one before; at the
  // first one it stays; ⏭ at the last one does nothing
  {
    const t = make();
    await t.start([["A1."], ["B1.", "B2.", "B3."]]);
    t.onEvent({event: "end", id: 1});
    t.onEvent({event: "mark", id: 2, part: 2});
    const before = speaks(t).length;
    await t.skip(1);
    assert.strictEqual(speaks(t).length, before);
    assert(!t.sent.some((m) => m.type === "skip"));
    await t.skip(-1);
    await tick(400);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(before), [["B1.", "B2.", "B3."]]);
    await t.skip(-1);
    await tick(400);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(before + 1),
                           [["A1."], ["B1.", "B2.", "B3."]]);
    await t.skip(-1);
    await tick(400);
    assert.deepStrictEqual(speaks(t).at(-2).parts, ["A1."]);
  }
  // a chosen part: ⏭ and ⏮ past its ends go on to the page around it
  {
    const page = [["A."], ["B."], ["C."], ["D."]];
    page.forEach((u, i) => u.block = {i, contains: (b) => b.i === i, closest: () => null,
                                      compareDocumentPosition: (b) => b.i < i ? 2 : 4});
    const t = make({page});
    await t.start([page[1]], page[1].block);
    await t.skip(1);
    await tick(400);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(1), [["C."], ["D."]]);
    const u = make({page});
    await u.start([page[2]], page[2].block);
    await u.skip(-1);
    await tick(400);
    assert.deepStrictEqual(speaks(u).map((m) => m.parts).slice(1), [["B."], ["C."]]);
  }
  // the caption of a picture: named once, or left out unless chosen alone
  {
    const figure = {querySelector: () => ({})};
    const cap = {closest: () => figure};
    const block = {closest: (sel) => sel.startsWith("figcaption") ? cap : null};
    const units = () => [["A."], Object.assign(["C1."], {block}), Object.assign(["C2."], {block})];
    const t = make();
    await t.start(units());
    t.onEvent({event: "end", id: 1});
    await tick();
    assert.deepStrictEqual(speaks(t).map((m) => m.parts),
                           [["A."], ["Image caption: C1."], ["C2."]]);
    const u = make({captions: "skip"});
    await u.start(units());
    assert.deepStrictEqual(speaks(u).map((m) => m.parts), [["A."]]);
    await u.start(units().slice(1));
    assert.deepStrictEqual(speaks(u).map((m) => m.parts).slice(1), [["C1."], ["C2."]]);
    const v = make({captions: "plain"});
    await v.start(units().slice(1));
    assert.deepStrictEqual(speaks(v).map((m) => m.parts), [["C1."], ["C2."]]);
  }
  // paused: moves without speaking, the resume reads from there
  {
    const t = make();
    await t.start([["A1."], ["B1."], ["C1."]]);
    // as toggle-pause leaves it
    t.reader.paused = true;
    t.reader.queue.unshift(...t.reader.sent.flatMap((x) => x.ss.slice(x.at)));
    t.reader.sent = [];
    await t.skip(1);
    await tick(400);
    assert.strictEqual(speaks(t).length, 2);
    t.reader.paused = false;
    await t.fill(t.reader.generation);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(2), [["B1."], ["C1."]]);
  }
  // stop while settling, and ⏭ when not reading
  {
    const t = make();
    await t.start([["A1."], ["B1."], ["C1."]]);
    await t.skip(1);
    t.stop();
    await tick(400);
    assert.strictEqual(speaks(t).length, 2);
    assert.deepStrictEqual(await t.skip(1), {ok: false});
  }
  // over a heading: its pause is not waited for
  {
    const t = make();
    await t.start([["A1."], Object.assign(["H."], {tagName: "H2"}), ["B1."]]);
    await t.skip(1);
    await tick(400);
    assert.deepStrictEqual(speaks(t).map((m) => m.parts).slice(1), [["H."], ["B1."]]);
  }
  // in a table ⏮ ⏭ step by rows; a cell with nothing to say is passed over
  {
    const t = make();
    const cell = (row, ...ss) => Object.assign(ss, {row});
    await t.start([["P."], cell(1, "A1."), cell(1, "A2."), cell(2), cell(2, "B2."),
                   cell(3), cell(4, "D1."), cell(4, "D2."), ["Q."]]);
    const after = async (step) => {
      const n = speaks(t).length;
      await t.skip(step);
      await tick(400);
      return speaks(t).slice(n).map((m) => m.parts[0])[0];
    };
    assert.strictEqual(await after(1), "A1.");
    assert.strictEqual(await after(1), "B2.");     // the empty first cell
    assert.strictEqual(await after(1), "D1.");     // the empty row
    assert.strictEqual(await after(1), "Q.");
    assert.strictEqual(await after(-1), "D1.");
    assert.strictEqual(await after(-1), "B2.");    // back over the empty row
    assert.strictEqual(await after(-1), "A1.");    // not B2. again
    assert.strictEqual(await after(-1), "P.");
    // from the second cell back to the start of the row
    assert.strictEqual(await after(1), "A1.");
    t.onEvent({event: "end", id: t.reader.sent[0].id});
    await tick();
    assert.strictEqual(t.reader.sent[0].ss[0].text, "A2.");
    assert.strictEqual(await after(-1), "A1.");
    // and ⏭ from the second cell to the next row
    t.onEvent({event: "end", id: t.reader.sent[0].id});
    await tick();
    assert.strictEqual(await after(1), "B2.");
  }
  console.log("ok queue");
}

main().catch((e) => { console.error(e); process.exit(1); });
