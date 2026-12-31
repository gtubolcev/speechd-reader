// Copyright (C) 2026 Grigory Tuboltsev
// SPDX-License-Identifier: MIT
// Where content/reader.js cuts a text into sentences: node tests/test_sentences.js
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const src = fs.readFileSync(path.join(__dirname, "..", "extension", "content", "reader.js"), "utf8");
const a = src.indexOf("/* where to cut a sentence longer");
const b = src.indexOf("/* ---------- languages");
assert(a >= 0 && b > a);
const max = /^const MAX_SENTENCE = (\d+)/m.exec(src)[1];
const sentences = new Function("unitText", "rangeOf", `const MAX_SENTENCE = ${max};` +
  src.slice(a, b) + "return (text) => sentencesOf(text, 'ru').map((s) => s.text);")(
  (text) => ({text, map: []}), () => ({}));

const whole = [
  "Название (др.-греч. Μηχανισμός των Αντικυθήρων) — устройство.",
  "Майкл Райт (англ. Michael Wright), специалист.",
  "Nature Astronomy. — 2018. — Vol. 2.",
  "Scientific Reports, Article no. 5821.",
  "Horological Journal, 144 No. 5, 169.",
  "Freeth,T., Jones, A., Steele,J.M. & Bitsakis, Y. Calendars.",
  "Proceedings of Science / Eds. A. K. Tzioumis.",
  "Белоусов, 2005, с. 47.",
  "Laband, 2009, New Republic, p. 192.",
  "Knižná revue, 2003, č. 19, s. 34.",
  "Словарь: в 86 т., т. 2, гл. 5, п. 3.",
];
for (const text of whole)
  assert.deepStrictEqual(sentences(text), [text], JSON.stringify(sentences(text)));
assert.strictEqual(sentences("He said no. Then he left.").length, 2);
assert.strictEqual(sentences("Это кит. Он большой.").length, 2);
assert.strictEqual(sentences("Он шёл 5 ч. Потом встал.").length, 2);

// a long sentence: cut after a comma of its second half
const long = "слово ".repeat(45).trim() + ", " + "дело ".repeat(45).trim() + ".";
let out = sentences(long);
assert.strictEqual(out.length, 2);
assert(out[0].endsWith(","), out[0].slice(-20));
// without punctuation: not after a preposition
const run = "a".repeat(5) + " " + "механизм ".repeat(43) + "сод в " + "механизме ".repeat(20);
out = sentences(run);
assert(out.every((s) => s.length <= Number(max)), "length");
assert(!/(^|\s)\p{L}{1,3}$/u.test(out[0]), out[0].slice(-20));
assert.strictEqual(out.join(" "), run.trim());
// an unfilled template parameter is not read
assert.deepStrictEqual(sentences("Amnesty International Архивировано {{{2}}}."),
                       ["Amnesty International Архивировано."]);

// what is said for footnote marks, "[…]" (a button that unfolds more) included
const c = src.indexOf("const NOTE_WORD");
const d = src.indexOf("const POWER_WORDS");
const spokenNote = new Function(src.slice(c, d) + "return spokenNote;")();
assert.strictEqual(spokenNote("[9][10][11]", "en"), " (Note 9, 10, 11)");
assert.strictEqual(spokenNote("[9][citation needed]", "en"), " (Note 9) (Citation needed)");
assert.strictEqual(spokenNote("[1][2][…]", "ru"), " (Сноски 1, 2) (И другие сноски)");
assert.strictEqual(spokenNote("[...]", "en"), " (And more notes)");
assert.strictEqual(spokenNote("[…]", ""), "");

// a comma before the note, so that the word ends like a phrase
const noteAfter = new Function(src.slice(c, d) + "return noteAfter;")();
assert.strictEqual(noteAfter("и циталопрама", " (Сноска 5)"), ", (Сноска 5)");
assert.strictEqual(noteAfter("«Волга»\n", " (Сноска 1)"), ", (Сноска 1)");
assert.strictEqual(noteAfter("известен.", " (Сноска 3)"), " (Сноска 3)");
assert.strictEqual(noteAfter("слова (Сноска 1)", " (Сноска 2)"), " (Сноска 2)");
assert.strictEqual(noteAfter("слово", ""), "");

// notes in boxes of their own: the word once
const e = src.indexOf("function continueNotes");
const f = src.indexOf("/* text of a unit plus a map");
const continueNotes = new Function(src.slice(c, d) + src.slice(e, f) + "return continueNotes;")();
const parts = [{text: "blunting."}, {text: " (Note 9)", note: true}, {text: "", note: true}];
parts.push({text: continueNotes(parts, " (Note 10)", "en"), note: true});
parts.push({text: " "});
parts.push({text: continueNotes(parts, " (Note 11)", "en"), note: true});
assert.strictEqual(parts.map((p) => p.text).join(""), "blunting. (Note 9, 10, 11)");
assert.strictEqual(continueNotes([{text: "a (Note 1) b"}], " (Note 2)", "en"), " (Note 2)");

console.log("ok sentences");

// an address is not cut at its "?", and is read as the setting says
const reading = (setting) => new Function("unitText", "rangeOf", `const MAX_SENTENCE = ${max};` +
  src.slice(a, b) + setting + "return (text) => sentencesOf(text, 'ru').map((s) => s.text);")(
  (text) => ({text, map: []}), () => ({}));
const url = "Подробнее: https://www.opennet.ru/opennews/art.shtml?num=67022. Дальше.";
assert.deepStrictEqual(sentences(url), [url.replace(" Дальше.", ""), "Дальше."]);
assert.deepStrictEqual(reading("linkWord = true;")(url), ["Подробнее: ссылка.", "Дальше."]);
assert.deepStrictEqual(reading("linkWord = true;")("См. (http://a.ru/b_(c)) и www.x.org, всё."),
                       ["См. (ссылка) и ссылка, всё."]);
assert.deepStrictEqual(reading("linkMax = 30;")(url),
                       ["Подробнее: opennet.ru/opennews/art.shtml.", "Дальше."]);
