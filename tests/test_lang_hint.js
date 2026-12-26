// Copyright (C) 2026 Grigory Tuboltsev
// SPDX-License-Identifier: MIT
// The Cyrillic letter hint and the alphabet check of content/reader.js: node tests/test_lang_hint.js
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const src = fs.readFileSync(path.join(__dirname, "..", "extension", "content", "reader.js"), "utf8");
const code = src.match(/const CYRILLIC_LETTERS[\s\S]*?\n}\n/)[0];
const cyrillicHint = new Function(code + "return cyrillicHint;")();

const cases = [
  ["главные новости", "ru"],
  ["мини-новости", null],
  ["Новини України", "uk"],
  ["Привіт світ", "uk"],
  ["Беларуская мова і літаратура, ўсё", "be"],
  ["Српски језик, ћирилица", "sr"],
  ["Македонски јазик ќе", "mk"],
  ["Хляб и мир — българският", null],
  ["Redis 17.11", null],
  ["Это і ї", null],
];
for (const [text, want] of cases)
  assert.strictEqual(cyrillicHint(text), want, text);
console.log("ok", cases.length);

const scripts = src.match(/const SCRIPTS = [\s\S]*?(?=\n\/\* sentences read as @lang)/)[0];
const [textScript, fitScript] = new Function(scripts + "return [textScript, fitScript];")();
const fit = [
  // Russian after a long English passage: not for the English voice
  ["en", "История открытия", [undefined, null, "ru"], "ru"],
  ["en-US", "Механизм датируется II веком.", [], "ru"],
  // the language of that alphabet seen before wins
  ["en", "Новости дня", ["uk", null, "ru"], "uk"],
  // Latin names in a Russian sentence, Russian names in an English one
  ["ru", "Проект Antikythera Mechanism Research Project начал работу", [], "ru"],
  ["en", "The Bolshoi (Большой) theatre in Moscow is famous.", ["ru"], "en"],
  ["en", "Проект Antikythera Research начал работу", ["ru"], "ru"],
  // other alphabets
  ["ru", "Μηχανισμός των Αντικυθήρων", ["ru", "el"], "el"],
  ["en", "שלום עולם", [], "he"],
  // languages that can read it keep it; Latin and numbers are left alone
  ["bg", "Хляб и мир", ["ru"], "bg"],
  ["sr", "Српски језик", ["ru"], "sr"],
  ["sr-Latn", "Српски језик", ["ru"], "ru"],
  ["ru", "Nature, 2006.", ["en"], "ru"],
  ["en", "1901 — 2006.", ["ru"], "en"],
];
for (const [lang, text, others, want] of fit)
  assert.strictEqual(fitScript(lang, text, others), want, lang + " " + text);
// a language carried over from other text gives way to any Cyrillic word:
// torrent list cells after an English title
for (const text of ["Сборки Windows 7 - Windows 10 - Windows 11", "Microsoft Office [Мульти] 2016 x86-x64"])
  assert.strictEqual(fitScript("en", text, ["ru"], true), "ru", text);
assert.strictEqual(fitScript("en", "3.9 GB", ["ru"], true), "en");
assert.strictEqual(textScript("12,5 %"), null);
console.log("ok", fit.length + 4);
