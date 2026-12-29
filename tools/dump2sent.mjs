#!/usr/bin/env node
// Articles of a Wikipedia search-index dump (CirrusSearch bulk file, JSON
// lines on stdin) as the sent.jsonl that normcheck.py --sent reads: the text
// without the lists after it, cut into sentences by reader.js itself.
//
//   bzcat ruwiki_content-*.json.bz2 | node dump2sent.mjs [--sample N] [--seed S] > sent.jsonl
//
// The dump: https://dumps.wikimedia.org/other/cirrus_search_index/

import {readFileSync} from "node:fs";
import {createInterface} from "node:readline";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";

const args = process.argv.slice(2);
let sample = 1000, seed = 1;
while (args.length) {
  const a = args.shift();
  if (a === "--sample") sample = Number(args.shift());
  else if (a === "--seed") seed = Number(args.shift());
  else sample = NaN;
}
if (!Number.isInteger(sample) || sample < 1 || !Number.isInteger(seed)) {
  console.error("usage: bzcat DUMP | dump2sent.mjs [--sample N] [--seed S] > sent.jsonl");
  process.exit(2);
}

/* ---------- what reader.js does with a paragraph ---------- */

const reader = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..",
                                 "extension", "content", "reader.js"), "utf8");
const from = reader.indexOf("/* where to cut a sentence longer");
const to = reader.indexOf("/* ---------- languages");
const max = /^const MAX_SENTENCE = (\d+)/m.exec(reader);
const appendix = /^const APPENDIX = new RegExp\(([\s\S]*?), "i"\);/m.exec(reader);
if (from < 0 || to < from || !max || !appendix) {
  console.error("reader.js has changed: its sentence splitter is not where it was");
  process.exit(1);
}
const sentencesOf = new Function("unitText", "rangeOf", `const MAX_SENTENCE = ${max[1]};` +
  reader.slice(from, to) + "return (text) => sentencesOf(text, 'ru').map((s) => s.text);")(
  (text) => ({text, map: []}), () => ({}));
const APPENDIX = new RegExp(new Function(`return ${appendix[1]};`)(), "i");

/* ---------- what a page shows of a dump's text ---------- */

/* the hidden copies of coordinates: " / 80,32° ю. ш. … / -80.32; -140.97",
 * each part after a U+FEFF, then the letters of the map links */
const HIDDEN_COORDINATES =
  /\uFEFF\s*\/\s*\uFEFF[^\uFEFF]{0,100}\uFEFF\s*\/\s*-?\d+(?:\.\d+)?;\s*-?\d+(?:\.\d+)?[HGOЯW]*/g;
/* a source of the reference list; no heading tells where the list starts */
const CITATION = /Дата обращения|Архивировано \d|Архивировано из|Архивная копия/;
/* "[источник не указан 30 дней]", "[кто?]": the extension skips them */
const EDITORS_MARK =
  /\[(?:источник не указан[^\]]{0,30}|[а-яё ]{2,40}\?|уточнить|стиль|прояснить|нет в источнике)\]/gi;

/* a population graph comes as its axis figures glued: "…Год11501200…2025Село" */
const GRAPH = /Год\d[\d,.]{9,}/g;

const letters = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/* the headings of the source, those of the lists after the text left out */
function bodyOf(source) {
  const headings = [...source.matchAll(/^(={2,6})(.+?)\1[ \t]*$/gm)].map((m) => ({
    at: m.index, level: m[1].length,
    text: m[2].replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>|\{\{[^{}]*\}\}|''+|[[\]]/g, "").trim(),
  }));
  let end = headings.length;
  while (end && headings.slice(end - 1).every(
           (h) => h.level > headings[end - 1].level || APPENDIX.test(h.text)) &&
         APPENDIX.test(headings[end - 1].text))
    end--;
  return {
    source: end < headings.length ? source.slice(0, headings[end].at) : null,
    headings: headings.slice(0, end).map((h) => h.text),
  };
}

/* the wiki source roughly as words: enough to find its last ones in the text */
function plain(source) {
  let s = source.replace(/<!--[\s\S]*?-->|<ref[^>]*\/>|<ref[\s\S]*?<\/ref>/g, " ");
  for (let i = 0; i < 4; i++)
    s = s.replace(/\{\{[^{}]*\}\}|\{\|(?:(?!\{\|)[\s\S])*?\|\}/g, " ");
  return letters(s.replace(/\[\[(?:Файл|File|Категория):[^\n]*\]\]/g, " ")
                  .replace(/\[\[(?:[^\]|]*\|)?([^\]|]*)\]\]/g, "$1")
                  .replace(/\[https?:\S+ ?([^\]]*)\]/g, "$1")
                  .replace(/<[^>]*>|&nbsp;/g, " "));
}

/* the text up to where its last section before the lists ends */
function withoutLists(text, source) {
  const citation = text.search(CITATION);
  const limit = citation < 0 ? text.length : citation;
  if (source === null)
    return text;
  // letters of the text, and where each came from
  let flat = "";
  const at = [];
  for (const m of text.slice(0, limit).matchAll(/[\p{L}\p{N}]/gu)) {
    const l = m[0].toLowerCase();
    flat += l;
    for (let i = 0; i < l.length; i++)
      at.push(m.index);
  }
  const body = plain(source);
  const PIECE = 24;
  for (let end = body.length; end >= PIECE && end > body.length - 40 * PIECE; end -= PIECE) {
    const found = flat.lastIndexOf(body.slice(end - PIECE, end));
    if (found < 0)
      continue;
    // to the end of that sentence
    const stop = at[found + PIECE - 1] + 1;
    const rest = /^[^.!?…]{0,200}[.!?…»")]*/.exec(text.slice(stop, limit))[0];
    return text.slice(0, stop) + rest;
  }
  return text.slice(0, limit);
}

/* one paragraph of the extension each: the title, the headings, the text */
function partsOf(doc) {
  const {source, headings} = bodyOf(doc.source_text || "");
  const shown = doc.text.replace(HIDDEN_COORDINATES, "").replaceAll("\uFEFF", "")
                        .replace(EDITORS_MARK, "").replace(GRAPH, " ");
  const text = withoutLists(shown, source);
  // a sentence in another alphabet goes to another voice
  return [doc.title, ...headings, ...sentencesOf(text)].filter(
    (s) => s && !CITATION.test(s) && (/[а-яё]/i.test(s) || !/\p{L}/u.test(s)));
}

/* ---------- a sample of the articles ---------- */

let state = seed >>> 0;
function random() {               // mulberry32: the same sample for the same seed
  state = (state + 0x6D2B79F5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

const chosen = [];
let seen = 0, broken = 0;
for await (const line of createInterface({input: process.stdin, crlfDelay: Infinity})) {
  if (line.startsWith('{"index"'))
    continue;
  let doc;
  try {
    doc = JSON.parse(line);
  } catch (e) {
    broken++;
    continue;
  }
  if (typeof doc.text !== "string" || typeof doc.title !== "string" || doc.namespace !== 0 ||
      doc.text.length < 200 || doc.text.includes("Список значений слова"))
    continue;
  const place = seen < sample ? seen : Math.floor(random() * (seen + 1));
  seen++;
  if (place < sample)
    chosen[place] = {title: doc.title, text: doc.text, source_text: doc.source_text};
}

let parts = 0, chars = 0;
for (const doc of chosen) {
  const p = partsOf(doc);
  parts += p.length;
  chars += p.join("").length;
  const url = "https://ru.wikipedia.org/wiki/" + encodeURIComponent(doc.title.replaceAll(" ", "_"));
  process.stdout.write(JSON.stringify({url, mode: "article", lang: "ru", parts: p}) + "\n");
}
console.error(`${chosen.length} of ${seen} articles, ${parts} sentences, ${chars} characters` +
              (broken ? `; ${broken} lines were not JSON (cut-off file?)` : ""));
if (!chosen.length)
  process.exit(1);
