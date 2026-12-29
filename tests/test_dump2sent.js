// Copyright (C) 2026 Grigory Tuboltsev
// SPDX-License-Identifier: MIT
// What tools/dump2sent.mjs makes of a dump's article: node tests/test_dump2sent.js
"use strict";
const path = require("path");
const assert = require("assert");
const {spawnSync} = require("child_process");

const script = path.join(__dirname, "..", "tools", "dump2sent.mjs");
const body = "Пик Тестовый — вершина высотой 100 м.[источник не указан 30 дней] Численность " +
  "населенияГод11501200125020002005Тихое — село. Координаты — " +
  "80°19′ ю. ш. 140°58′ з. д.\uFEFF / \uFEFF80,32° ю. ш. 140,97° з. д.\uFEFF / -80.32; -140.97G. " +
  "Название дано в 1976 году альпинистами из соседней долины, работавшими там всё лето.";
const doc = {
  title: "Пик Тестовый", namespace: 0,
  text: `${body} Пик на сайте гор . Дата обращения: 1 мая 2020. Иванов И. Горы. 1999.`,
  source_text: "Пик...\n== История ==\nНазвание дано в [[1976 год в науке|1976 году]] " +
    "альпинистами из соседней долины, работавшими там всё лето.<ref>x</ref>\n" +
    "== Примечания ==\n<references/>\n== Ссылки ==\n* [http://x Пик на сайте гор]",
};
const input = `{"index":{"_id":"1"}}\n${JSON.stringify(doc)}\n` +
  `${JSON.stringify({title: "Коротко", namespace: 0, text: "Мало."})}\n` +
  `${JSON.stringify({...doc, title: "Обсуждение", namespace: 1})}\nобрыв {`;

const r = spawnSync(process.execPath, [script, "--sample", "5"], {input, encoding: "utf8"});
assert.strictEqual(r.status, 0, r.stderr);
const lines = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
assert.strictEqual(lines.length, 1, r.stdout);
assert.strictEqual(lines[0].url, "https://ru.wikipedia.org/wiki/%D0%9F%D0%B8%D0%BA_%D0%A2" +
  "%D0%B5%D1%81%D1%82%D0%BE%D0%B2%D1%8B%D0%B9");
assert.deepStrictEqual(lines[0].parts, [
  "Пик Тестовый",
  "История",
  "Пик Тестовый — вершина высотой 100 м.",
  "Численность населения Тихое — село.",
  "Координаты — 80°19′ ю. ш. 140°58′ з. д..",    // as the page shows it
  "Название дано в 1976 году альпинистами из соседней долины, работавшими там всё лето.",
]);
assert(/1 of 1 articles.*1 lines were not JSON/.test(r.stderr), r.stderr);
console.log("dump2sent: ok");
