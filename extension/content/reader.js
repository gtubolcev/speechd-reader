/*
 * Copyright (C) 2026 Grigory Tuboltsev
 * SPDX-License-Identifier: MIT
 *
 * Finds what to read on the page, cuts it into sentences, sends them to
 * Speech Dispatcher (through the background page) and highlights them in
 * the page itself, without changing the page's DOM:
 *
 *  - the article: Readability runs on a clone of the document; the clone's
 *    elements carry the index of their live twin, so what Readability kept
 *    maps back to the live page;
 *  - the selection, "read from here", or a part chosen with the picker.
 *
 * Highlighting uses the CSS Custom Highlight API (no wrapper elements).
 */
/* global Readability */
"use strict";

(() => {
if (typeof window.__speechdReader === "object")
  return;

const SKIP = "script, style, noscript, template, textarea, select, option, button, input, " +
             "svg, canvas, video, audio, iframe, object, embed, rt, rp, " +
             "[aria-hidden='true'], [hidden], .speechd-reader-ui, " +
             ".mw-editsection, " +  // Wikipedia's "[edit]" beside each heading
             "#siteSub, " +         // "From Wikipedia, …" under the title of every page
             ".geo-services";       // and the map links "H G Я O" after coordinates
// a phonetic transcription (Wikipedia, Wiktionary): no voice can read it
const TRANSCRIPTION = ".IPA, [lang*='fonipa']";
// "↘516": rose or fell since the last count; espeak names the arrow aloud
const TREND_ARROW = /[↗↘](?=\s*(\d|$))|(?<=\d\s*)[↗↘]/g;
const NOT_ARTICLE = "nav, aside, footer, header, menu, dialog, form, " +
                    "[role='navigation'], [role='banner'], [role='contentinfo'], " +
                    "[role='complementary'], [role='search'], [role='dialog']";
const MAX_SENTENCE = 400;     // longer runs are cut at a space
const IN_FLIGHT = 2;          // utterances queued in speechd ahead
const HEADING_PAUSE = 700;    // ms of silence before a heading
const SKIP_SETTLE = 300;      // ms: ⏮ ⏭ pressed in a row move on in silence
// an utterance: up to this many sentences of one paragraph, with an index
// mark before each, so the module synthesizes the next sentence while the
// last one plays and the normalizer sees them together
const GROUP_SENTENCES = 8;
const GROUP_CHARS = 1500;

/* ---------- formulas ---------- */

/*
 * A MathML formula is read as words made from its tree, as one piece. Its
 * text alone says nothing ("x2"), and often it is hidden from the eye while
 * a picture or a typeset copy without text is shown (Wikipedia, MathJax,
 * KaTeX): these are the hiding wrappers.
 */
const MATH_WRAPPER = ".mwe-math-mathml-a11y, .mwe-math-mathml-inline, .mwe-math-mathml-display, " +
                     ".katex-mathml, mjx-assistive-mml, .MJX_Assistive_MathML";

const MATH_WORDS = {
  ru: {over: " делить на ", sqrt: "корень из ", cbrt: "кубический корень из ",
       root: ["корень степени ", " из "], sq: " в квадрате", cube: " в кубе", pow: " в степени ",
       prime: " штрих", sum: "сумма", product: "произведение", integral: "интеграл",
       from: " от ", to: " до ", vector: "вектор ", bar: " с чертой",
       skipped: "формула пропущена",
       "+": "плюс", "−": "минус", "-": "минус", "=": "равно", "±": "плюс-минус",
       "≠": "не равно", "<": "меньше", ">": "больше", "≤": "меньше или равно",
       "≥": "больше или равно", "≈": "приблизительно равно", "⋅": "умножить на",
       "×": "умножить на", "→": "стремится к", "∈": "принадлежит"},
  uk: {over: " поділити на ", sqrt: "корінь з ", cbrt: "кубічний корінь з ",
       root: ["корінь степеня ", " з "], sq: " у квадраті", cube: " у кубі", pow: " у степені ",
       prime: " штрих", sum: "сума", product: "добуток", integral: "інтеграл",
       from: " від ", to: " до ", vector: "вектор ", bar: " з рискою",
       skipped: "формулу пропущено",
       "+": "плюс", "−": "мінус", "-": "мінус", "=": "дорівнює", "±": "плюс-мінус",
       "≠": "не дорівнює", "<": "менше", ">": "більше", "≤": "менше або дорівнює",
       "≥": "більше або дорівнює", "≈": "приблизно дорівнює", "⋅": "помножити на",
       "×": "помножити на", "→": "прямує до", "∈": "належить"},
  en: {over: " over ", sqrt: "square root of ", cbrt: "cube root of ",
       root: ["root ", " of "], sq: " squared", cube: " cubed", pow: " to the power of ",
       prime: " prime", sum: "sum", product: "product", integral: "integral",
       from: " from ", to: " to ", vector: "vector ", bar: " bar",
       skipped: "formula skipped",
       "+": "plus", "−": "minus", "-": "minus", "=": "equals", "±": "plus or minus",
       "≠": "is not equal to", "<": "is less than", ">": "is greater than",
       "≤": "is at most", "≥": "is at least", "≈": "is about", "⋅": "times", "×": "times",
       "→": "tends to", "∈": "in"},
  de: {over: " durch ", sqrt: "Wurzel aus ", cbrt: "Kubikwurzel aus ",
       root: ["Wurzel vom Grad ", " aus "], sq: " Quadrat", cube: " hoch 3", pow: " hoch ",
       prime: " Strich", sum: "Summe", product: "Produkt", integral: "Integral",
       from: " von ", to: " bis ", vector: "Vektor ", bar: " quer",
       skipped: "Formel übersprungen",
       "+": "plus", "−": "minus", "-": "minus", "=": "gleich", "±": "plus minus",
       "≠": "ungleich", "<": "kleiner als", ">": "größer als", "≤": "kleiner oder gleich",
       "≥": "größer oder gleich", "≈": "ungefähr gleich", "⋅": "mal", "×": "mal",
       "→": "gegen", "∈": "Element von"},
};
/* for a language without words: the signs, for the normalizer to read */
const MATH_SIGNS = {over: " / ", sqrt: "√", cbrt: "∛", root: ["√[", "] "], sq: "²", cube: "³",
                    pow: "^", prime: "′", sum: "∑", product: "∏", integral: "∫",
                    from: " ", to: " ", vector: "", bar: "", skipped: "…"};

const BIG_OPERATORS = {"∑": "sum", "∏": "product", "∫": "integral"};

/* Past some size a formula cannot be followed by ear, and a sign without a
 * word would be dropped and change the meaning: such a formula is only named */
const MATH_MAX_SYMBOLS = 25;    // letters, numbers and operators
const MATH_MAX_STACKED = 2;     // fractions, roots, tables inside one another
const MATH_MAX_ROWS = 2;        // of a matrix or a system
const UNSAID_SIGNS = /[⊂⊃⊄⊅⊆⊇∖∅∀∃∄∋¬∧∨⊕⊗∘∇∮∬∭∝≡≅∼↦⇔←↔⊥∥⌊⌋⌈⌉]/;

function tooComplex(math) {
  let symbols = 0;
  for (const el of math.querySelectorAll("mi, mn, mo, mtext")) {
    if (el.closest("annotation-xml, mphantom"))
      continue;
    const t = el.textContent.trim();
    if (UNSAID_SIGNS.test(t))
      return true;
    if (!/^[\u2061-\u2064()\[\]{}|,.;:]*$/.test(t))
      symbols++;
  }
  const rows = (table) => table.querySelectorAll(":scope > mtr, :scope > mlabeledtr").length;
  if (symbols > MATH_MAX_SYMBOLS ||
      [...math.querySelectorAll("mtable")].some((t) => rows(t) > MATH_MAX_ROWS))
    return true;
  // a table of one row only aligns: it is no floor of its own
  const stacks = (el) => el.matches("mfrac, msqrt, mroot") ||
                         el.localName === "mtable" && rows(el) > 1;
  return [...math.querySelectorAll("mfrac, msqrt, mroot, mtable")].some((el) => {
    let depth = 0;
    for (let a = el; a && a !== math; a = a.parentElement)
      depth += stacks(a) ? 1 : 0;
    return depth > MATH_MAX_STACKED;
  });
}

/* the pieces of a formula as a phrase: no space inside brackets and before
 * punctuation */
function mathJoin(pieces) {
  return pieces.map((p) => p.trim()).filter((p) => p).join(" ")
    .replace(/([([{]) /g, "$1").replace(/ ([)\]}.,;:!])/g, "$1");
}

/* what to say for the MathML element @el with the words @w */
function mathText(el, w) {
  const kids = [...el.children];
  const say = (c) => c ? mathText(c, w) : "";
  const all = (sep) => sep ? kids.map(say).filter((t) => t).join(sep) : mathJoin(kids.map(say));
  const raised = (base, exponent) => {
    if (exponent === "2") return base + w.sq;
    if (exponent === "3") return base + w.cube;
    if (/^[′'″]+$/.test(exponent))
      return base + w.prime.repeat(exponent === "″" ? 2 : exponent.length);
    return exponent ? base + w.pow + exponent : base;
  };
  const bounds = (name, from, to) =>
    name + (from ? w.from + from : "") + (to ? w.to + to : "") + ",";
  switch (el.localName) {
  case "annotation": case "annotation-xml": case "mphantom": case "none": case "mprescripts":
    return "";
  case "semantics": case "maction":
    return say(el.firstElementChild);
  case "mi": case "mn": case "mtext": case "ms":
    return el.textContent.trim();
  case "mo": {
    const t = el.textContent.trim();
    if (/^[\u2061-\u2064]*$/.test(t))        // invisible: "apply", "times"
      return "";
    return w[t] && typeof w[t] === "string" ? w[t] : t;
  }
  case "mfrac": {
    const [a, b] = [say(kids[0]), say(kids[1])];
    if (/^\d+$/.test(a) && /^\d+$/.test(b))
      return `${a}/${b}`;                       // "1/30": a fraction
    // commas keep a long numerator or denominator together
    return (a.includes(" ") ? `, ${a},` : a) + w.over + b;
  }
  case "msqrt":
    return w.sqrt + all();
  case "mroot": {
    const [base, n] = [say(kids[0]), say(kids[1])];
    return n === "3" ? w.cbrt + base : w.root[0] + n + w.root[1] + base;
  }
  case "msup":
    return raised(say(kids[0]), say(kids[1]));
  case "msub":
    return `${say(kids[0])} ${say(kids[1])}`;
  case "msubsup": case "munderover": {
    const base = say(kids[0]), big = BIG_OPERATORS[base];
    if (big)
      return bounds(w[big], say(kids[1]), say(kids[2]));
    return raised(`${base} ${say(kids[1])}`, say(kids[2]));
  }
  case "munder": {
    const base = say(kids[0]), big = BIG_OPERATORS[base];
    return big ? bounds(w[big], say(kids[1]), "") : `${base}, ${say(kids[1])},`;
  }
  case "mover": {
    const base = say(kids[0]), accent = kids[1] ? kids[1].textContent.trim() : "";
    if (/^[→⃗⇀]$/.test(accent)) return w.vector + base;
    if (/^[¯‾―_]$/.test(accent)) return base + w.bar;
    return base;
  }
  case "mtable":
    return all("; ");
  case "mtr": case "mlabeledtr":
    return all(", ");
  case "mfenced":
    return mathJoin([el.getAttribute("open") ?? "(", all(", "), el.getAttribute("close") ?? ")"]);
  }
  return all();                       // math, mrow, mstyle, mtd and the like
}

/* the first and the last text of @el that is read; null without any */
function textEnds(el) {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let first = null, last = null;
  for (let t = w.nextNode(); t; t = w.nextNode()) {
    if (!t.nodeValue.trim() || t.parentElement.closest("annotation, annotation-xml, " + SKIP))
      continue;
    first = first || t;
    last = t;
  }
  return first && [first, last];
}

/* ---------- the text model ---------- */

/*
 * A drop cap: the first letter of a paragraph in a box of its own, floated
 * or inline-block ("<span>O</span><small>n November</small>"). It is part of
 * the first word, so it must not start a block or a phrase of its own.
 */
function isDropCap(el) {
  const own = el.textContent;
  if (!/^\s*\p{L}{1,2}\s*$/u.test(own) || /\s$/u.test(own))
    return false;
  const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  w.currentNode = el;
  for (let t = w.nextNode(); t; t = w.nextNode()) {
    if (el.contains(t))
      continue;
    return /^\p{L}/u.test(t.nodeValue);  // the word goes on: no space
  }
  return false;
}

const displayCache = new WeakMap();
function isBlock(el) {
  let d = displayCache.get(el);
  if (d === undefined) {
    const cs = getComputedStyle(el);
    d = cs.display;
    if (cs.float !== "none" && el !== document.body && isDropCap(el))
      d = "inline";
    displayCache.set(el, d);
  }
  return !(d.startsWith("inline") || d === "contents" || d === "ruby" || d === "ruby-text");
}

function blockOf(node) {
  let el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  while (el && el !== document.body && !isBlock(el))
    el = el.parentElement;
  return el || document.body;
}

/*
 * The box a text node sits in inside its block: a list item, an
 * inline-block, or an item of a flex/grid row. Menus put their items next to
 * each other with no space in the source ("<li>A</li><li>B</li>"); the screen
 * shows a gap, the text has none ("AB"). Returns [box, item]: item is true
 * for list and flex/grid items, which read as separate phrases.
 */
function boxOf(node, block) {
  let el = node.parentElement;
  while (el && el !== block) {
    if (el.tagName === "LI" || el.tagName === "TD" || el.tagName === "TH")
      return [el, true];
    const d = getComputedStyle(el).display;
    const parent = el.parentElement;
    const pd = parent ? getComputedStyle(parent).display : "";
    if (/(^|-)(flex|grid)$/.test(pd))
      return [el, true];
    if (/^inline-(block|flex|grid|table)$/.test(d) && !isDropCap(el))
      return [el, false];
    el = parent;
  }
  return [null, false];
}

function visible(el) {
  if (!el.checkVisibility)
    return el.getClientRects().length > 0;
  if (!el.checkVisibility({visibilityProperty: true}))
    return false;
  if (el.checkVisibility({visibilityProperty: true, opacityProperty: true}))
    return true;
  // a block that fades in when it is scrolled to is there to be read
  // (squarespace.com/blog); what floats over the page unseen is not
  for (; el; el = el.parentElement) {
    const cs = getComputedStyle(el);
    if (cs.opacity === "0" &&
        (/^inline/.test(cs.display) || cs.position === "absolute" || cs.position === "fixed"))
      return false;
  }
  return true;
}

/*
 * Text for screen readers only: on the page it is a clipped pixel or far
 * outside it (Wikipedia: "Перейти к содержанию", "Перейти обратно:"), which
 * checkVisibility() counts as visible.
 */
function screenReaderOnly(el, cache) {
  if (!el || el === document.body || el === document.documentElement)
    return false;
  let hidden = cache.get(el);
  if (hidden === undefined) {
    const cs = getComputedStyle(el);
    hidden = parseFloat(cs.textIndent) <= -900;
    if (!hidden && (cs.position === "absolute" || cs.position === "fixed")) {
      const r = el.getBoundingClientRect();
      const clip = /^rect\(/.test(cs.clip) &&
                   cs.clip.slice(5).split(/[,\s]+/).map(parseFloat);
      hidden = (cs.overflow !== "visible" && (r.width <= 1 || r.height <= 1)) ||
               (clip && (clip[1] - clip[3] <= 1 || clip[2] - clip[0] <= 1)) ||
               cs.clipPath === "inset(50%)" ||
               r.right + window.scrollX < -900 || r.bottom + window.scrollY < -5000;
    }
    hidden = !!hidden || screenReaderOnly(el.parentElement, cache);
    cache.set(el, hidden);
  }
  return hidden;
}

/* the language of @el: explicit lang nearest to it; null for "not said" */
function declaredLang(el) {
  const holder = el.closest("[lang]");
  if (!holder)
    return null;
  const lang = holder.getAttribute("lang").trim();
  if (!lang)
    return null;
  return {lang, own: holder !== document.documentElement};
}

/* ---------- footnotes and indices ---------- */

let readTables = false;           // settings for the article
let readFrames = true;            // a frame that is the page (the settings)
let sectionWord = false;
let captions = "mark";            // picture captions: "mark", "plain", "skip"
let readFootnotes = false;        // a setting of the popup

const NOTE_MARK = ".reference, .footnote, .footnote-ref, [role='doc-noteref'], " +
                  "[epub\\:type~='noteref']";
const MAX_RAISED = 60;            // a longer box is not a mark

/* the superscript or subscript box of a text node: the tag or the style */
function raisedBox(node) {
  for (let el = node.parentElement; el && el !== document.body; el = el.parentElement) {
    const v = el.tagName === "SUP" ? "super" : el.tagName === "SUB" ? "sub" :
              getComputedStyle(el).verticalAlign;
    if (v === "super" || v === "sub")
      return el.textContent.length <= MAX_RAISED ? [el, v] : null;
    if (isBlock(el))
      break;
  }
  return null;
}

/* marked as a footnote: by class, by a link within the page, by brackets */
function isNote(el, t) {
  const link = el.closest("a[href*='#']");
  return el.matches(NOTE_MARK) || el.querySelector("a[href*='#']") !== null ||
         (link !== null && link.textContent.trim() === t) ||
         /^\[[^\]]*\]([\s,]*\[[^\]]*\])*(\s*:[\s\d–—-]+)?$/.test(t) || /^[*†‡§]+$/.test(t);
}

/* the language of the words the extension adds itself; "" for "no words" */
function wordsLang(el, block) {
  const declared = ((declaredLang(el) || {}).lang || "").slice(0, 2).toLowerCase();
  if (/\p{Script=Cyrillic}/u.test(block.textContent))
    return declared === "uk" ? "uk" : ["", "ru", "en", "de", "fr"].includes(declared) ? "ru" : "";
  return declared || "en";
}

const NOTE_WORD = {ru: "Сноска", uk: "Виноска", en: "Note", de: "Anmerkung",
                   fr: "Note", es: "Nota", it: "Nota", pt: "Nota"};

const NOTE_PLURAL = {ru: "Сноски", uk: "Виноски"};

const MORE_NOTES = {ru: "И другие сноски", uk: "Та інші виноски", en: "And more notes",
                    de: "Und weitere Anmerkungen", fr: "Et d’autres notes",
                    es: "Y más notas", it: "E altre note", pt: "E mais notas"};

/*
 * The word is said once for a run of notes: " (Note 9)" then " (Note 10)"
 * become " (Note 9" and ", 10)". Returns that pair, or null if @said does not
 * continue @prev. @prev may be such a ", 10)" itself.
 */
function joinNotes(prev, said, lang) {
  const word = NOTE_WORD[lang];
  if (!word)
    return null;
  const words = [word, NOTE_PLURAL[lang] || word].join("|");
  const number = "(?:[\\d\\s,–—-]+|\\p{L})";
  const head = prev.match(new RegExp(`^(.*\\()(?:${words}) (${number}(?:, ${number})*)\\)$`, "su"));
  const tail = said.match(new RegExp(`^ \\((?:${words}) (${number}(?:, ${number})*)\\)$`, "u"));
  const more = new RegExp(`^(, ${number}(?:, ${number})*)\\)$`, "u").exec(prev);
  if (!tail || !(head || more))
    return null;
  return [head ? `${head[1]}${NOTE_PLURAL[lang] || word} ${head[2]}` : more[1],
          `, ${tail[1]})`];
}

/* "[1][2]" -> " (Сноски 1, 2)"; with a capital letter, so that the
 * sentence before ends where it did */
function spokenNote(t, lang) {
  const word = NOTE_WORD[lang] || "";
  return (t.match(/\[[^\]]*\]/g) || [t]).map((group) => {
    const inner = group.replace(/^\[|\]$/g, "").trim();
    if (!inner || /^[*†‡§]+$/.test(inner))
      return ` (${word || inner})`;
    if (/^(…|\.\.\.)$/.test(inner))                 // a button that unfolds more notes
      return MORE_NOTES[lang] ? ` (${MORE_NOTES[lang]})` : "";
    if (word && /^([\d\s,–—-]+|\p{L})$/u.test(inner))
      return ` (${word} ${inner})`;
    return ` (${inner[0].toUpperCase()}${inner.slice(1)})`;
  }).reduce((all, said) => {
    const joined = joinNotes(all, said, lang);
    return joined ? joined.join("") : all + said;
  }, "");
}

/*
 * "[англ.]" after a word: a link to the article about it in another
 * Wikipedia. As text it would be read "по-английски", so it is told as what
 * it is: " (Ссылка, английский)", the language taken from the link itself.
 * "" for any other mark.
 */
function otherWikiNote(el, lang) {
  const link = el.closest("a.extiw") || el.querySelector("a.extiw");
  const code = link && /^https?:\/\/([a-z-]+)(\.m)?\.wikipedia\.org\//.exec(link.href);
  // the mark must be that link and nothing else
  const word = LINK_WORD[lang];
  if (!code || !word || el.textContent.trim() !== link.textContent.trim())
    return "";
  try {
    const name = new Intl.DisplayNames([lang], {type: "language", fallback: "none"}).of(code[1]);
    return name ? ` (${word[0].toUpperCase()}${word.slice(1)}, ${name})` : "";
  } catch (e) {
    return "";                                     // not a language code
  }
}

/* a pause between a word and its note, as if the word ended a phrase */
function noteAfter(before, said) {
  return said && /[\p{L}\p{N}»"”’%°]$/u.test(before.trimEnd()) ? "," + said : said;
}

const POWER_WORDS = {
  ru: [" в квадрате", " в кубе", " в степени ", "минус "],
  uk: [" у квадраті", " у кубі", " у степені ", "мінус "],
  en: [" squared", " cubed", " to the power of ", "minus "],
  de: [" hoch 2", " hoch 3", " hoch ", "minus "],
};
const SUPERSCRIPT = {"0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵",
                     "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "-": "⁻", "−": "⁻", "–": "⁻"};

/*
 * What a raised number is, told by what stands before and after it, and how
 * to send it: {note: true} for a footnote, {text} for a changed spelling,
 * null to leave it. The normalizer reads "м²" and "10⁻³", but takes "10⁶"
 * for 106: other powers are written in words.
 */
function raisedNumber(el, t, block, before) {
  if (!/^([+\-−–]?\s?(\d{1,4}|n([+\-−–]\d)?)|\d?[+\-−–])$/.test(t))
    return null;                                   // letters: 1st, XIXe
  if (/[+\-−–]$/.test(t))
    return null;                                   // the charge of an ion
  const negative = /^[\-−–]/.test(t);
  const unit = /(^|[\s\d/·(])(мм|см|дм|м|км|с|mm|cm|dm|m|km|ft|in|s)$/.test(before);
  if (unit && (t === "2" || t === "3"))
    return {text: SUPERSCRIPT[t]};
  const after = el.nextSibling ? el.nextSibling.textContent : "";
  if (/(^|[\s(«"„-])$/.test(before) && /^[A-Z]/.test(after))
    return null;                                   // an isotope: ²³⁵U
  if (!negative && /^[\/⁄](\d|$)/.test(after))     // a numerator: <sup>1</sup>/<sub>30</sub>
    return /\d$/.test(before) ? {text: " " + t} : null;     // "2 1/2"
  if (negative && /\d$/.test(before))
    return {text: [...t].map((c) => SUPERSCRIPT[c] || "").join("")};
  if (!unit && !/(\d|(^|[^\p{L}])[\p{Script=Latin}\p{Script=Greek}]{1,2}|\))$/u.test(before))
    return {note: true};                           // a number after a word
  const words = POWER_WORDS[wordsLang(el, block)];
  if (!words)
    return {text: "^" + t};
  if (t === "2" || t === "3")
    return {text: words[t - 2]};
  return {text: words[2] + (negative ? words[3] + t.slice(1).trim() : t.replace("+", ""))};
}

/*
 * A text node of a raised box: {text, note} to send instead of it, false to
 * leave it out, null to send it as it is. @marks remembers each box: its
 * whole new text goes to its first node.
 */
function markOf(node, block, before, marks) {
  const raised = raisedBox(node);
  if (!raised || raised[1] !== "super")            // "H2O" is read right
    return null;
  const [el] = raised;
  let mark = marks.get(el);
  if (mark === undefined) {
    const t = el.textContent.trim();
    mark = !t ? null : isNote(el, t) ? {note: true} : raisedNumber(el, t, block, before);
    if (mark && mark.note) {
      const lang = readFootnotes ? wordsLang(el, block) : "";
      mark = readFootnotes ?
        {note: true, text: noteAfter(before, otherWikiNote(el, lang) || spokenNote(t, lang))} :
        false;
    }
    marks.set(el, mark);
    return mark;
  }
  return mark && {note: mark.note, text: ""};
}

const oneLine = (t) => t.replace(/\s+/g, " ").trim();

/* hidden from screen readers only because a link beside it says the same: the
 * title of a card under a link laid over the card (Wix) */
function saidByLink(el) {
  if (el.getAttribute("aria-hidden") !== "true" || !(el instanceof HTMLElement))
    return false;
  const text = oneLine(el.textContent);
  for (let e = el.parentElement, up = 0; text && e && up < 4; e = e.parentElement, up++)
    if ([...e.querySelectorAll("a[aria-label]")]
        .some((a) => oneLine(a.getAttribute("aria-label")) === text))
      return true;
  return false;
}

/*
 * Units: runs of text nodes sharing their nearest block element, in
 * document order. @accept(textNode) filters nodes; @range clips to a range.
 */
function collectUnits(root, accept, range) {
  const units = [];
  const unseen = new Map();
  const marks = new Map();
  const formulas = new Set();
  let cur = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode(n) {
      if (n.nodeType === Node.ELEMENT_NODE) {
        if (n.matches(SKIP) && !saidByLink(n) || n.matches(TRANSCRIPTION))
          return NodeFilter.FILTER_REJECT;
        if (n.tagName === "BR")
          return NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_SKIP;
      }
      if (!n.nodeValue.trim() && !/\s/.test(n.nodeValue))
        return NodeFilter.FILTER_SKIP;
      if (range && !range.intersectsNode(n))
        return NodeFilter.FILTER_SKIP;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let n;
  while ((n = walker.nextNode())) {
    if (n.nodeType === Node.ELEMENT_NODE) {          // <br>
      if (cur)
        cur.parts.push({node: null, text: "\n"});
      continue;
    }
    const parent = n.parentElement;
    const math = parent && parent.closest("math");
    if (math && formulas.has(math))
      continue;
    // a formula counts as shown when the place it stands in is
    const wrapper = math && math.closest(MATH_WRAPPER);
    const at = wrapper ? wrapper.parentElement : math || parent;
    if (!at || !visible(at) || screenReaderOnly(at, unseen) || (accept && !accept(n)))
      continue;
    let start = 0, end = n.nodeValue.length;
    if (range && !math) {
      if (n === range.startContainer) start = range.startOffset;
      if (n === range.endContainer) end = range.endOffset;
    }
    const block = blockOf(at);
    const before = cur && cur.block === block ?
      cur.parts.slice(-3).map((p) => p.text).join("") : "";
    let mark = null, ends = null;
    if (math) {
      formulas.add(math);
      ends = textEnds(math);
      const words = MATH_WORDS[wordsLang(at, block)] || MATH_SIGNS;
      // the commas around a long numerator are no use at the formula's ends
      const said = ends && (tooComplex(math) ? words.skipped :
                            mathText(math, words).replace(/^[, ]+|[, ]+$/g, ""));
      if (!said)
        continue;
      mark = {text: said};
    } else {
      mark = markOf(n, block, before, marks);
    }
    if (mark === false)
      continue;
    if (!cur || cur.block !== block) {
      if (cur && !cur.parts.every((p) => !p.text.trim()))
        units.push(cur);
      cur = {block, parts: [], box: null};
    }
    // a space in the arrow's place keeps the offsets
    const text = n.nodeValue.slice(start, end).replace(TREND_ARROW, " ");
    // a formula sits where its wrapper does
    const [box, item] = !math ? boxOf(n, block) :
                        at === block ? [null, false] : boxOf(wrapper || math, block);
    if (cur.parts.length && box !== cur.box) {
      // items of a menu or a row are phrases of their own; other boxes
      // only need a space between them
      const left = cur.parts[cur.parts.length - 1].text;
      if (item || cur.item)
        cur.parts.push({node: null, text: "\n"});
      else if (!/\s$/.test(left) && !/^\s/.test(text))
        cur.parts.push({node: null, text: " "});
    }
    cur.box = box;
    cur.item = item;
    if (math)
      // the words stand for all of the formula, apart from what is beside it
      cur.parts.push({node: ends[0], lastNode: ends[1], start: 0, len: ends[0].length,
                      text: ` ${mark.text} `});
    else if (mark) {
      const said = mark.note && mark.text ?
        continueNotes(cur.parts, mark.text, wordsLang(at, block)) : mark.text;
      cur.parts.push({node: n, start, text: said, len: text.length, note: mark.note});
    } else
      cur.parts.push({node: n, start, text});
  }
  if (cur && !cur.parts.every((p) => !p.text.trim()))
    units.push(cur);
  return units;
}

/* if only space lies between the last note of @parts and the one to come,
 * say the word once; returns the text of the new one */
function continueNotes(parts, said, lang) {
  let i = parts.length - 1;
  while (i >= 0 && !parts[i].text.trim())
    i--;
  if (i < 0 || !parts[i].note)
    return said;
  const joined = joinNotes(parts[i].text, said, lang);
  if (!joined)
    return said;
  parts[i].text = joined[0];
  for (const p of parts.slice(i + 1))
    p.text = "";
  return joined[1];
}

/* text of a unit plus a map from its offsets back to DOM positions */
function unitText(unit) {
  let text = "";
  const map = [];
  for (const p of unit.parts) {
    map.push({offset: text.length, part: p});
    // a line break in the source is a space on the screen, but a sentence
    // end for Intl.Segmenter; same length, so the offsets stay right
    const keep = p.node && /^(pre|pre-wrap|pre-line|break-spaces)$/.test(
      getComputedStyle(p.node.parentElement).whiteSpace);
    text += p.node && !keep ? p.text.replace(/[\r\n]/g, " ") : p.text;
  }
  return {text, map};
}

function domPoint(map, offset) {
  let i = map.length - 1;
  while (i > 0 && map[i].offset > offset)
    i--;
  // skip <br> parts, which have no node
  while (i < map.length - 1 && !map[i].part.node)
    i++;
  const {part} = map[i];
  // a formula or an announced table: its end is in its last text
  if (part.lastNode && offset - map[i].offset >= part.text.length)
    return {node: part.lastNode, offset: part.lastNode.length};
  let local = Math.max(offset - map[i].offset, 0);
  if (part.len === undefined)
    local = Math.min(local, part.text.length);
  else                              // sent as another text than the page has
    local = local >= part.text.length ? part.len : Math.min(local, part.len);
  return {node: part.node, offset: part.start + local};
}

function rangeOf(map, start, end) {
  const r = document.createRange();
  const a = domPoint(map, start), b = domPoint(map, end);
  if (!a.node || !b.node)
    return null;
  r.setStart(a.node, a.offset);
  r.setEnd(b.node, b.offset);
  return r;
}

/* where to cut a sentence longer than MAX_SENTENCE: after the last
 * punctuation mark of its second half, else at a space, not after a word
 * of a few letters ("в | механизме") */
function cutPoint(text, start) {
  let cut = -1;
  const window = text.slice(start, start + MAX_SENTENCE);
  for (const m of window.matchAll(/[,;:)\]»”](?=\s)|\s(?=[—–]\s)/g))
    if (m.index >= MAX_SENTENCE / 2)
      cut = start + m.index + 1;
  if (cut > start)
    return cut;
  const space = text.lastIndexOf(" ", start + MAX_SENTENCE);
  for (cut = space; cut > start && /\s\p{L}{1,3}$/u.test(text.slice(start, cut));)
    cut = text.lastIndexOf(" ", cut - 1);
  if (cut <= start)
    cut = space;
  return cut > start ? cut : start + MAX_SENTENCE;
}

function cutLong(text, start, end, out) {
  while (end - start > MAX_SENTENCE) {
    const cut = cutPoint(text, start);
    out.push([start, cut]);
    start = cut;
  }
  out.push([start, end]);
}

/* initials, and abbreviations a sentence does not end with */
const ABBREVIATION = new RegExp("(^|[\\s(,«\"„])(\\p{Lu}|\\p{L}{1,3}\\.\\p{L}{1,2}|\\p{L}{1,4}\\.-\\p{L}{1,6}|" +
                                "Mr|Mrs|Ms|Dr|Prof|St|vs|etc|e\\.g|i\\.e|Eds|Mio|Mrd|Tsd|Nr|ca|bzw|usw|vgl|Jh|Jhd|Abs|Bd|" +
                                "т|г|гг|ул|им|см|др|пр|н|э|млн|млрд|тыс|руб|св|проф|акад|изд|греч|лат|англ|фр|франц|" +
                                "нем|исп|итал|араб|евр|ивр|яп|польск|укр|санскр|перс)\\.\\s*$", "u");
/* these only before a number: "Vol. 2", "No. 5", "стр. 7" */
const BEFORE_NUMBER = /(^|[\s(,])([Vv]ol|[Nn]o|[Ff]ig|pp|p|s|c|č|стр|рис|табл|вып|с|сс|ч|п|гл)\.\s*$/u;
/* after "12." a sentence goes on when a month or a lower-case word follows */
const ORDINAL_NEXT = new RegExp("^\\s*(\\p{Ll}|(Jan|Feb|Mär|Mar|Apr|Mai|May|Jun|Jul|Aug|Sep|Okt|Oct|Nov|Dez|Dec)" +
                                "|(Januar|Februar|März|April|Juni|Juli|August|September|Oktober|November|Dezember)\\b)", "u");

/*
 * Addresses written out in the text: read as they are, cut to a length, or
 * as the word "link" (a setting). A link with words for its text is just
 * those words.
 */
let linkWord = false;             // say "link" instead of the address
let linkMax = 0;                  // else: cut to so many characters, 0: all
const URL_IN_TEXT = /(?:(?:https?|ftp):\/\/|www\.)[^\s<>"«»]+/giu;
const LINK_WORD = {ru: "ссылка", uk: "посилання", be: "спасылка", en: "link", de: "Link",
                   fr: "lien", es: "enlace", it: "link", pt: "link", pl: "link", nl: "link"};

/* [start, end] of each address, without the punctuation after it */
function urlSpans(text) {
  return [...text.matchAll(URL_IN_TEXT)].map((m) => {
    let url = m[0];
    const count = (c) => url.split(c).length;
    while (/[.,;:!?…'’”—–]$/.test(url) ||
           (url.endsWith(")") && count("(") < count(")")) ||
           (url.endsWith("]") && count("[") < count("]")))
      url = url.slice(0, -1);
    return [m.index, m.index + url.length];
  });
}

function spokenUrl(url, lang) {
  if (linkWord)
    return LINK_WORD[(lang || "").split(/[-_]/)[0].toLowerCase()] || LINK_WORD.en;
  if (!linkMax)
    return url;
  // the beginning says where it leads: do not spend the length on "https"
  const short = url.replace(/^[a-z]+:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
  if (short.length <= linkMax)
    return short;
  // cut after a whole part of it, if that keeps at least half
  let cut = linkMax;
  while (cut > linkMax / 2 && !/[\/?&=#._-]/.test(short[cut]))
    cut--;
  return short.slice(0, cut > linkMax / 2 ? cut : linkMax);
}

/* sentences of a unit: [{text, range, lang}] */
function sentencesOf(unit, lang) {
  const {text, map} = unitText(unit);
  const spans = [];
  let seg;
  try {
    seg = new Intl.Segmenter(lang || undefined, {granularity: "sentence"});
  } catch (e) {
    seg = new Intl.Segmenter(undefined, {granularity: "sentence"});
  }
  const notes = map.filter((m) => m.part.note && m.part.text)
                   .map((m) => [m.offset, m.offset + m.part.text.length]);
  const urls = urlSpans(text);
  let done = 0;
  for (const s of seg.segment(text)) {
    let from = Math.max(s.index, done);
    const to = s.index + s.segment.length;
    // a footnote that opens a segment belongs to the sentence before
    for (const [a, b] of notes)
      if (spans.length && b > from && a < to && !text.slice(from, Math.max(a, from)).trim())
        from = done = spans[spans.length - 1][1] = b;
    const segment = text.slice(from, to);
    if (!segment.trim())
      continue;
    // citation marks like "[12]" are not sentences of their own
    // nor are breaks after initials and short abbreviations ("A. Writer", "Dr. No", "т. е.")
    const prev = spans.length ? text.slice(spans[spans.length - 1][0], from) : "";
    // nor a day or ordinal number before a month or a lower-case word ("Am 12. Januar")
    if (spans.length && (/^\s*\[\d+\]\s*$/.test(segment) ||
        ABBREVIATION.test(prev) || /^\s*&/.test(segment) ||
        urls.some(([a, b]) => a < from && from < b) ||   // "page?id=1"
        (BEFORE_NUMBER.test(prev) && /^\s*\d/.test(segment)) ||
        (/(^|\s)\d{1,2}\.\s*$/.test(prev) && ORDINAL_NEXT.test(segment)))) {
      spans[spans.length - 1][1] = to;
      continue;
    }
    cutLong(text, from, to, spans);
  }
  const out = [];
  for (let [a, b] of spans) {
    while (a < b && /\s/.test(text[a])) a++;
    while (b > a && /\s/.test(text[b - 1])) b--;
    let t = "", at = a;
    for (const [from, to] of urls)
      if (from >= at && to <= b) {
        t += text.slice(at, from) + spokenUrl(text.slice(from, to), lang);
        at = to;
      }
    // an unfilled parameter of a wiki template ("{{{2}}}") is junk on the page
    t = (t + text.slice(at, b)).replace(/\s*\{\{\{\d+\}\}\}/g, "").replace(/\s+/g, " ");
    if (!/[\p{L}\p{N}]/u.test(t))
      continue;
    const range = rangeOf(map, a, b);
    if (range)
      out.push({text: t, range, lang});
  }
  return out;
}

/* ---------- languages ---------- */

let langOverride = null;          // set from the popup for this page
let siteCorrections = {};          // detected -> corrected, per site

/*
 * Letters only one Cyrillic language has: they tell the language even in a
 * short headline ("главные новости"), where Firefox's detector can't.
 * Null when there are none, or the letters of two languages are mixed.
 * Not ъ: Bulgarian uses it far more than Russian.
 */
const CYRILLIC_LETTERS = [
  ["be", /[ўЎ]/],
  ["uk", /[їЇєЄґҐ]/],
  ["sr", /[ђЂћЋџЏљЉњЊ]/],
  ["mk", /[ѓЃќЌѕЅ]/],
  ["ru", /[ыЫэЭёЁ]/],
];

function cyrillicHint(text) {
  const found = CYRILLIC_LETTERS.filter(([, re]) => re.test(text)).map(([l]) => l);
  // Belarusian also has і, ы, э and ё
  if (found.includes("be"))
    return found.every((l) => l === "be" || l === "ru") ? "be" : null;
  if (/[іІ]/.test(text) && found.includes("ru"))
    return found.length === 1 ? "be" : null;
  if (!found.length && /[іІ]/.test(text) && /[а-яА-Я]/.test(text))
    return "uk";
  return found.length === 1 ? found[0] : null;
}

/*
 * A voice reads only its own alphabet: an English one can't read Cyrillic.
 * The script of @text when it is not Latin, "Latn" or null (no letters) else.
 * A fifth of Cyrillic letters is enough: Russian text is full of Latin names
 * and titles, and a Russian voice gets through those.  With @guessed (the
 * language is only carried over from other text) two letters are enough.
 */
const SCRIPTS = [["Cyrl", "ru"], ["Grek", "el"], ["Arab", "ar"], ["Hebr", "he"],
                 ["Deva", "hi"], ["Armn", "hy"], ["Geor", "ka"], ["Thai", "th"]]
  .map(([script, lang]) => ({script, lang, re: new RegExp("\\p{Script=" + script + "}", "gu")}));

function textScript(text, guessed = false) {
  const letters = (text.match(/\p{L}/gu) || []).length;
  if (!letters)
    return null;
  const count = SCRIPTS.map((s) => [s.script, (text.match(s.re) || []).length]);
  const cyrillic = count[0][1];
  if (cyrillic * 5 >= letters || (guessed && cyrillic >= 2))
    return "Cyrl";
  const [script, n] = count.reduce((a, b) => b[1] > a[1] ? b : a);
  return n * 2 > letters ? script : "Latn";
}

/* the scripts @lang is written in, as far as that matters here */
function langScripts(lang) {
  try {
    const l = new Intl.Locale(lang.replace(/_/g, "-"));
    // written in either
    if (!l.script && ["sr", "bs", "uz", "az", "kk", "mn", "tg", "tt"].includes(l.language))
      return ["Cyrl", "Latn", "Arab"];
    return [l.maximize().script];
  } catch (e) {
    return [];
  }
}

/*
 * @lang, unless @text is in a script it is not written in (not Latin): then
 * the first of @others that is, else the main language of that script.
 */
function fitScript(lang, text, others, guessed = false) {
  const script = textScript(text, guessed);
  if (!script || script === "Latn" || langScripts(lang || "en").includes(script))
    return lang;
  return others.find((l) => l && langScripts(l).includes(script)) ||
         SCRIPTS.find((s) => s.script === script).lang;
}

/* sentences read as @lang: those in another alphabet get a language of theirs,
 * so what was detected before (a long English quote) does not carry over */
function fitSentences(ss, unit) {
  if (langOverride)
    return ss;                            // chosen by hand
  const d = declaredLang(unit.block);
  for (const s of ss) {
    const script = textScript(s.text, unit.guessed);
    const lang = fitScript(s.lang, s.text, [
      reader.byScript.get(script), cyrillicHint(s.text), reader.pageLang, d && d.lang,
      ...(navigator.languages || [navigator.language]),
    ], unit.guessed);
    if (lang !== s.lang)
      s.lang = reader.lastLang = lang;    // numbers after it go the same way
  }
  return ss;
}

/*
 * @loose: also an unreliable answer when one language has at least half the
 * text. For the whole text to read: headlines, dates and names mixed in
 * (opennet.ru: "ru 57%, sr 18%") make it unreliable, yet clear enough.
 */
async function detect(text, loose = false) {
  // the indentation of the source is not text: with it "Передняя сторона"
  // passed for long enough to detect, and came out Ukrainian
  text = text.replace(/\s+/g, " ").trim();
  if (!browser.i18n.detectLanguage || text.length < 30)
    return cyrillicHint(text);
  try {
    const r = await browser.i18n.detectLanguage(text.slice(0, 2000));
    const best = r.languages.find((l) => l.language !== "und");
    if (best && (r.isReliable || (loose && best.percentage >= 50)))
      return best.language;
    return cyrillicHint(text);
  } catch (e) {
    return null;
  }
}

/*
 * An explicit lang on the block or its section wins; the page's own <html
 * lang> is often just the site's template, so a reliable detection that
 * disagrees with it wins over it.
 */
async function langOf(unit, text) {
  if (langOverride)
    return langOverride;
  if (unit.lang)
    return unit.lang;                    // our own words
  const d = declaredLang(unit.block);
  if (d && d.own)
    return d.lang;
  const found = await detect(text.replace(URL_IN_TEXT, " "));
  if (found) {
    const fixed = siteCorrections[found] || found;
    reader.lastLang = fixed;
    const script = textScript(text);
    if (script && langScripts(fixed).includes(script))
      reader.byScript.set(script, fixed);
    if (!d || !d.lang.toLowerCase().startsWith(fixed.split("-")[0].toLowerCase()))
      return fixed;
    return d.lang;
  }
  // Too short or unclear to tell (headlines, menus, ">> ещё 3 мини-новости"):
  // the language of the last text detected, else of all the text to read,
  // else what the page says; the browser's language only as the last resort.
  unit.guessed = true;
  if (reader.lastLang)
    return reader.lastLang;
  if (reader.pageLang && (!d || !d.lang.toLowerCase().startsWith(reader.pageLang.split("-")[0].toLowerCase())))
    return reader.pageLang;
  return d ? d.lang : navigator.language;
}

/* ---------- what to read ---------- */

/*
 * Sites where Readability takes the wrong part of the page, with what to
 * read there instead, in document order.
 */
const PROFILES = [
  // It takes the comments for the article, with scraps of their headers, and
  // drops the news and the short comments. Read the title, the news and the
  // texts of the comments; the last two selectors are a forum thread's.
  {host: /(^|\.)opennet\.(ru|me)$/,
   read: "#r_title, #r_memo, .cblk td.ctxt, #m0 td.fhdr > b, td.ftxt",
   skip: "#edit_link"},          // "исправить" and the rating of the news
  // A list of news (the front of a section): Readability keeps only the
  // longest one. A topic page has no article.news and is left to it.
  {host: /(^|\.)linux\.org\.ru$/,
   read: "article.news > header h1, article.news .entry-body > .msg, article.mini-news > a",
   skip: "p:has(> a[href*='#cut'])"},     // "( читать дальше... )"
];

function profileUnits() {
  const profile = PROFILES.find((p) => p.host.test(location.hostname));
  if (!profile)
    return null;
  const accept = (t) => !t.parentElement.closest(profile.skip);
  const units = [...document.querySelectorAll(profile.read)]
    // a data table of the text itself; the tables around it lay out the site
    .flatMap((el) => tablesAndCards(collectUnits(el, accept), el));
  return units.length ? units : null;
}

/* the main text of the page */
function articleUnits() {
  const own = profileUnits();
  if (own)
    return own;
  const article = readabilityUnits();
  const listed = listedItems(article);
  const entries = headedStories(article) || datedEntries(article);
  if (listed && !(entries && sameList(entries, listed)))
    return listed;
  return entries || article;
}

/*
 * Are the @entries (dated posts, headed stories) most of what the @listed
 * items hold? Then they are the better reading of the same list: without the
 * numbers and subjects over forum posts, without the offers between stories.
 */
function sameList(entries, listed) {
  const blocks = new Set(listed.map((u) => u.block));
  return entries.filter((u) => blocks.has(u.block)).length >= 0.6 * entries.length &&
         textLength(entries) >= 0.7 * textLength(listed);
}

/* ---------- a list of equal items ---------- */

/*
 * The front of a news site or of a blog: items of one kind, one after another,
 * each headed by a title that leads to its own page. Readability takes one of
 * them, or scraps of several.
 */
const MIN_ITEMS = 3;
const MAX_BEFORE_TITLE = 200;  // characters of an item above its title
const SHORT_LIST = 400;        // characters; so little may as well be a menu
const wordCount = (t) => t.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length;
const elsewhere = (a) => /^https?:/.test(a.href) &&
                         a.href.split("#")[0] !== location.href.split("#")[0];

const READ_MORE = new RegExp("\\b(read|more|continue|learn|details|full story|watch|view)\\b|" +
                             "weiter|mehr|lesen|далее|дальше|подробнее|читать|смотреть|→|»", "iu");
// a link that may name the item after these words: "Read more: The December Issue"
const MORE_LINK = /^(read more|continue reading|weiterlesen|читать (дальше|далее|полностью))(?![\p{L}])/iu;
const commentLink = (a) => /comment/i.test((a.getAttribute("class") || "") + a.hash);

/* a link to the whole of an item: said to be so, or lying empty over the card */
function leadsOn(a) {
  const text = a.textContent.trim();
  if (!elsewhere(a))
    return false;
  if (!text)
    return !a.querySelector("img");
  return text.length < 30 ? READ_MORE.test(text) : MORE_LINK.test(text);
}

/*
 * The title of a card whose link has none of its own, only the label for
 * screen readers: the element that shows the text of the label. None in a card
 * with a heading, which heads it.
 */
function labelled(a) {
  const label = oneLine(a.getAttribute("aria-label") || "");
  if (label.length < 20 || wordCount(label) < 3 || oneLine(a.textContent).length >= 20 ||
      !elsewhere(a))
    return null;
  for (let e = a.parentElement; e && e !== document.body; e = e.parentElement) {
    if ([...e.querySelectorAll("a[href]")].some((x) => x.href !== a.href) ||
        e.querySelector("h1, h2, h3, h4, h5"))
      return null;
    const found = [...e.querySelectorAll("*")]
      .find((x) => !x.contains(a) && oneLine(x.textContent) === label);
    if (found)
      return found;
  }
  return null;
}

/* what may head an item: a heading, or a link of a phrase's length on a line
 * of its own */
function titles() {
  const found = [];
  for (const el of document.body.querySelectorAll("h1, h2, h3, h4, h5, a[href]")) {
    if (el.closest(OUTSIDE))
      continue;
    const text = oneLine(el.textContent);
    let href = null;
    const shown = el.tagName === "A" && labelled(el);
    if (shown) {
      if (visible(shown))
        found.push({el: shown, href: el.href});
      continue;
    }
    if (el.tagName === "A") {
      if (!elsewhere(el) || text.length < 20 || wordCount(text) < 3 ||
          MORE_LINK.test(text) || commentLink(el) ||
          el.closest("h1, h2, h3, h4, h5") || el.querySelector("h1, h2, h3, h4, h5") ||
          text.length < 0.8 * blockOf(el).textContent.replace(/\s+/g, " ").trim().length)
        continue;
      href = el.href;
    } else {
      if (text.replace(DATE, "").replace(/[^\p{L}]/gu, "").length < 3)
        continue;
      if (leadsAway(el))
        href = (el.closest("a[href]") || el.querySelector("a[href]")).href;
    }
    if (visible(el))
      found.push({el, href});
  }
  return found;
}

/* the items: for each title the largest element around it that has no other,
 * grouped with the others of its kind */
function listItems() {
  const heads = titles();
  const key = (t) => t.href || t.el;
  // for each element the one title it holds, null when it holds several
  const holds = new Map();
  for (const t of heads)
    for (let e = t.el; e && e !== document.body; e = e.parentElement) {
      const other = holds.get(e);
      if (other === null)
        break;
      holds.set(e, other === undefined || other === key(t) ? key(t) : null);
    }
  const items = [];
  const taken = new Set();
  for (const t of heads) {
    if (taken.has(key(t)))
      continue;                  // a second link of an item, or it again
    let el = t.el;
    while (el.parentElement && holds.get(el.parentElement) === key(t))
      el = el.parentElement;
    if (items.length && items[items.length - 1].el.contains(t.el))
      continue;
    // a title without a link: the item is a card with a link of its own over
    // it or under it ("Read more"). Sections of an article have none, only the
    // links of their text
    if (!t.href && ![...el.querySelectorAll("a[href]")].some(leadsOn))
      continue;
    const above = document.createRange();
    above.setStart(el, 0);
    above.setEndBefore(t.el);
    if (above.toString().replace(/\s+/g, " ").trim().length > MAX_BEFORE_TITLE)
      continue;
    const cls = [...el.classList].find((c) => !/\d/.test(c));
    taken.add(key(t));
    // the kind of the card; where cards of one list differ in their classes
    // (bbc.com), linked headings in the same wrapper are alike too
    const wrap = t.href && t.el.tagName !== "A" && t.el.parentElement.getAttribute("class");
    items.push({el, title: t.el, kind: `${t.el.tagName} ${el.tagName}.${cls || ""}`,
                wrap: wrap ? `${t.el.tagName} ${wrap}` : null});
  }
  const count = new Map();
  for (const i of items)
    for (const k of [i.kind, i.wrap])
      if (k)
        count.set(k, (count.get(k) || 0) + 1);
  return items.filter((i) => Math.max(count.get(i.kind), count.get(i.wrap) || 0) >= MIN_ITEMS);
}

// an author named in a box of its own: "Von Martina Kix", "Ein Interview von …",
// "Aus Hamburg berichtet …"
const NAME = "\\p{Lu}[\\p{L}.'’-]*";
const AUTHOR = new RegExp("^([Ee]ine? [\\p{L}-]+ von|[Aa]ufgezeichnet von|[Aa]us [\\p{L}-]+ berichte[nt]|" +
  `[Vv]on|[Bb]y) ${NAME}(,? (und |and |& )?((von|van|de|der|den|zu|da|del) )*${NAME})+$`, "u");

/* a line under a title that is not its text: an author, a date, a category */
const BYLINE = /^(by|written by|posted|von|автор|read more|weiterlesen|читать)(?![\p{L}])/iu;

// a line that starts with the day and the time: "28 December 08:47 PM EST - …"
const DATELINE = /^(\d{1,2}\.? \p{L}+\.?|\p{Lu}\p{Ll}+\.? \d{1,2}),?( \d{4})?,?( at| в)? \d{1,2}:\d{2}(?!\d)/u;

/* the title of an item and the text under it: no category, author, date or
 * buttons */
function itemText({el, title}) {
  const all = oneLine(title.textContent);
  // not the author named within or beside the title
  const accept = (t) => {
    const own = oneLine(t.parentElement.textContent);
    return own === all || !AUTHOR.test(own);
  };
  const units = storyText(el, title, accept).filter((u) => {
    const text = unitText(u).text.trim();
    if (BYLINE.test(text) && wordCount(text) < 8 || DATELINE.test(text) && wordCount(text) < 20)
      return false;
    if (u.block.closest("h2, h3, h4, h5, h6"))
      return true;
    const words = wordCount(text.replace(DATE, ""));
    const own = u.block.closest("p, li, blockquote, pre");
    if (own && own !== el && el.contains(own))
      return words >= 4 || /[.!?…:]$/.test(text) && words > 0;
    return words >= 6;
  });
  // a link round a whole teaser brings its labels ("Video") along
  let head = collectUnits(title, accept);
  if (head.some((u) => wordCount(unitText(u).text) >= 3))
    head = head.filter((u) => wordCount(unitText(u).text) >= 2);
  return [...head, ...units];
}

/*
 * The longest stretch of running text in @article outside the @items and
 * unbroken by a heading: paragraphs of an article, not the teasers of a list,
 * each under its own title.
 */
function longestProse(article, items) {
  let run = 0, most = 0;
  for (const u of article) {
    if (u.block.closest("h1, h2, h3, h4") || items.some((i) => i.el.contains(u.block))) {
      run = 0;
      continue;
    }
    const text = unitText(u).text.trim();
    if (wordCount(text) >= 12)
      most = Math.max(most, run += text.length);
  }
  return most;
}

/*
 * All the items of a list, when the page is one. Else null: an article has its
 * running text outside the items (those of related articles) or they are its
 * sections.
 */
function listedItems(article) {
  const items = listItems();
  if (items.length < MIN_ITEMS)
    return null;
  const texts = items.map(itemText).filter((u) => u.length);
  if (texts.length < MIN_ITEMS)
    return null;
  const body = items[0].el.closest(ENTRY_BODY);
  if (body && items.every((i) => body.contains(i.el)) && hasTitle())
    return null;
  if (article) {
    const own = longestProse(article, items);
    if (own > 300 && (hasTitle() || own > textLength(texts.flat())))
      return null;
  }
  const head = pageHeading(items[0].el);
  const units = texts.flat();
  if (article && textLength(units) < Math.min(SHORT_LIST, textLength(article)))
    return null;
  if (head && !items.some((i) => i.el.contains(head)))
    units.unshift(...collectUnits(head));
  return tablesAndCards(units);
}

/* does the page have a title of its own, as an article does? */
const hasTitle = () => [...document.querySelectorAll("h1")]
  .some((h) => !h.closest(OUTSIDE) && !h.querySelector("img, svg") && h.textContent.trim() &&
               visible(h) && !screenReaderOnly(h, new Map()) && !leadsAway(h));

/* ---------- a list of stories ---------- */

const MIN_STORY = 150;     // characters of text under a heading
const OUTSIDE = "nav, aside, footer, [role='navigation'], [role='complementary']";
/* what a story in a list carries besides its text */
const STORY_EXTRA = "header, footer, nav, aside, time, button";
const STORY_EXTRA_CLASS = new RegExp("(^|[-_\\s])(meta|tags?|sign|author|byline|date|share|footer|" +
  "toolbar|actions|rating|votes?|comments?|group|stats|hubs|labels|readmore|category|categories|" +
  "article-info)([-_\\s]|$)", "i");

const textLength = (units) => units.reduce((n, u) => n + unitText(u).text.trim().length, 0);

/*
 * is @h a heading that leads to another page, as a story's in a list does?
 * Not the permalink of a forum post: its number and date, or a link to a
 * place on this very page.
 */
function leadsAway(h) {
  const a = h.closest("a[href]") || h.querySelector("a[href]");
  return !!a && /^https?:/.test(a.href) &&
         !document.getElementById(new URL(a.href).hash.slice(1)) &&
         a.href.split("#")[0] !== location.href.split("#")[0] &&
         a.textContent.trim().length >= 0.8 * h.textContent.trim().length &&
         h.textContent.replace(DATE, "").replace(/[\d\s#:.,|()\-–—]+/g, "").length >= 3;
}

/* the text of the story in @el under its heading @h: no signature, tags or
 * "read more" */
function storyText(el, h, accept) {
  const units = collectUnits(el, (t) => {
    if (h.contains(t.parentElement) || accept && !accept(t))
      return false;
    for (let e = t.parentElement; e && e !== el; e = e.parentElement)
      // (the classes of a wrapper of the whole story say nothing: tag-news)
      if (e.matches(STORY_EXTRA) ||
          (!e.contains(h) && STORY_EXTRA_CLASS.test(e.getAttribute("class") || "")))
        return false;
    return true;
  });
  return units.filter(notLinks);
}

/* not a unit that is mostly links: "read more", "12 comments" */
function notLinks(u) {
  let all = 0, linked = 0;
  for (const p of u.parts)
    if (p.node) {
      const n = p.text.trim().length;
      all += n;
      if (p.node.parentElement.closest("a"))
        linked += n;
    }
  return linked <= 0.7 * all;
}

/*
 * Readability is made for one article: on a list of news or posts it takes one
 * of them and drops the others. Such a list is told by its headings: they lead
 * to other pages, and two or more have their own text under them. Returns all
 * the stories when what Readability took (@article) lies within them, else
 * null: on the page of one article the text is not under such a heading.
 */
function headedStories(article) {
  const heads = [...document.querySelectorAll("h1, h2, h3")]
    .filter((h) => !h.closest(OUTSIDE) && visible(h) && leadsAway(h));
  if (heads.length < 2)
    return null;
  const stories = [];
  for (const h of heads) {
    // the largest element around the heading that has no other one
    let el = h;
    while (el.parentElement && el.parentElement !== document.body &&
           !heads.some((x) => x !== h && el.parentElement.contains(x)))
      el = el.parentElement;
    if ([...el.querySelectorAll("h1")].some((x) => !heads.includes(x)))
      continue;
    stories.push({el, h, text: storyText(el, h)});
  }
  const full = stories.filter((s) => textLength(s.text) >= MIN_STORY);
  if (full.length < 2)
    return null;
  if (article) {
    const inside = article.filter((u) => full.some((s) => s.el.contains(u.block)));
    // Readability may also take a box that is none of them (xakep.ru: the
    // shop): on a page with no title of its own, a list of many outweighs it
    const beside = !hasTitle() && full.length >= 4 &&
      textLength(article) < full.reduce((n, s) => n + textLength(s.text), 0);
    if (!beside && textLength(inside) < 0.8 * textLength(article))
      return null;
  }
  // the short ones between the full ones belong to the list too
  let list = full[0].el;
  while (!full.every((s) => list.contains(s.el)))
    list = list.parentElement;
  const units = stories.filter((s) => list.contains(s.el))
    .flatMap((s) => [...collectUnits(s.h), ...s.text]);
  return units.length ? tablesAndCards(units) : null;
}

/* ---------- entries one after another ---------- */

/* posts of a forum thread, comments, news without links in their headings:
 * blocks of one kind, each with its date */
const ENTRY = "article, li[class], div[class], section[class], table[class]";
const DATE = new RegExp("\\d{1,2}\\.\\d{1,2}\\.\\d{2,4}|\\d{4}-\\d\\d-\\d\\d|" +
  "\\d{1,2}\\.\\s*(jan|feb|mär|apr|mai|jun|jul|aug|sep|okt|nov|dez)[a-zä]*\\.?\\s+\\d{4}|" +
  "\\d{1,2}\\s+(янв|фев|мар|апр|мая|май|июн|июл|авг|сен|окт|ноя|дек)|" +
  "(jan|feb|mar|apr|may|june?|july?|aug|sep|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2},?\\s+\\d{4}|" +
  "\\d{1,2}\\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?,?\\s+\\d{4}|" +
  "(сегодня|вчера|today|yesterday)[,\\s]+(в\\s|at\\s)?\\d|(минут|час|дн|hour|day)[а-яa-z]* (назад|ago)", "i");
/* what an entry carries besides its text */
const ENTRY_EXTRA_CLASS = new RegExp("(^|[-_\\s])(meta|sign|signature|author|byline|date|userpic|" +
  "profile|postprofile|toolbar|actions|rating|votes?|reply|share|footer|nav)([-_\\s]|$)", "i");

/* where forums, comment threads and blogs keep the text of an entry */
const ENTRY_BODY = ".msg-text, .postmsg, .postbody .content, .message-body, .comment-content, " +
  ".comment-body, .tm-comment__body-content, .post-body, .post_body, .postcontent, " +
  ".entry-content, .cooked, [itemprop='articleBody'], [itemprop='text']";

/*
 * The text of the entry @el: its body when the markup names one, so that the
 * author's column and the signature are left out. Its heading is read too,
 * unless it is a date, "Re: …" or the @title of the page.
 */
function entryText(el, title) {
  const bodies = [...el.querySelectorAll(ENTRY_BODY)];
  const outer = bodies.filter((b) => !/signature/i.test(b.className) &&
                                     !bodies.some((x) => x !== b && x.contains(b)));
  return collectUnits(el, (t) => {
    const heading = t.parentElement.closest("h1, h2, h3, h4");
    if (heading && el.contains(heading)) {
      const text = heading.textContent.trim();
      return !DATE.test(text) && !/^re:/i.test(text) && text !== title;
    }
    if (outer.length && !outer.some((b) => b.contains(t)))
      return false;
    // (above the body the classes speak of the layout: message-w-userpic)
    for (let e = t.parentElement; e && e !== el && !outer.includes(e); e = e.parentElement)
      if (e.matches(STORY_EXTRA) || ENTRY_EXTRA_CLASS.test(e.getAttribute("class") || ""))
        return false;
    return true;
  }).filter(notLinks);
}

/* the groups of such blocks: the outermost of each tag and
 * class */
function entryGroups() {
  const groups = new Map();
  for (const el of document.body.querySelectorAll(ENTRY)) {
    if (el.closest(OUTSIDE))
      continue;
    // a class with a number in it is the block's own: post-123
    const cls = [...el.classList].find((c) => !/\d/.test(c));
    if (!cls && el.tagName !== "ARTICLE")
      continue;
    const key = el.tagName + "." + (cls || "");
    if (!groups.has(key))
      groups.set(key, []);
    const g = groups.get(key);
    if (!g.length || !g[g.length - 1].contains(el))
      g.push(el);
  }
  return [...groups.values()].filter((g) => g.length >= 2);
}

/*
 * The heading to read before the entries: the last one above the first of them
 * that the title of the tab repeats (a forum may keep its own name in h1 and
 * the topic's in h2), else the first h1.
 */
function pageHeading(first) {
  const above = [...document.querySelectorAll("h1, h2")].filter((h) =>
    !h.closest(OUTSIDE) && visible(h) && h.textContent.trim() &&
    !screenReaderOnly(h, new Map()) && !h.querySelector("img, svg") &&
    (first.contains(h) ? h.tagName === "H1"
                       : first.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_PRECEDING));
  return above.filter((h) => document.title.includes(h.textContent.trim())).pop() ||
         above.find((h) => h.tagName === "H1");
}

/*
 * All the entries, from the first, when what Readability took lies among them
 * (the longest post of a thread): it drops the rest. Else null, as on the page
 * of an article, whose text is not in a block like the comments below it.
 */
function datedEntries(article) {
  const taken = article ? textLength(article) : 0;
  let best = null, most = 600;
  for (const g of entryGroups()) {
    const list = g.filter((el) => visible(el));
    const dated = list.filter((el) => el.querySelector("time") || DATE.test(el.textContent));
    if (dated.length < 2 || dated.length < 0.8 * list.length)
      continue;
    if (article && textLength(article.filter((u) => dated.some((e) => e.contains(u.block)))) <
                   0.8 * taken)
      continue;
    // (the undated ones of the same class are not entries: a search box)
    const length = dated.reduce((n, el) => n + el.textContent.replace(/\s+/g, " ").length, 0);
    if (length > most) {
      best = dated;
      most = length;
    }
  }
  if (!best)
    return null;
  // one article with teasers of other ones beside it is not such a list
  const holder = article && best.find((e) => article.some((u) => e.contains(u.block)));
  const teaser = (e) => [...e.querySelectorAll("h1, h2, h3, h4")].some(leadsAway);
  if (holder && [...holder.querySelectorAll("h1")].some((h) => !leadsAway(h)) &&
      best.filter((e) => e !== holder && teaser(e)).length >= (best.length - 1) / 2)
    return null;
  const head = pageHeading(best[0]);
  const title = head ? head.textContent.trim() : "";
  const units = best.flatMap((el) => entryText(el, title));
  if (!units.length)
    return null;
  if (head)
    units.unshift(...collectUnits(head));
  return tablesAndCards(units);
}

/* a link on a line of its own to the whole article or to its comments, or the
 * box of its author and category (Joomla): not a part of the text */
function beside(el) {
  if (el.closest(".article-info"))
    return true;
  const a = el.closest("a[href]");
  return !!a && (MORE_LINK.test(oneLine(a.textContent)) || commentLink(a)) &&
         oneLine(blockOf(a).textContent) === oneLine(a.textContent);
}

function readabilityUnits() {
  const live = [];
  const index = new WeakMap();
  const clone = document.cloneNode(true);
  // walk both trees in step: the clone has the same shape. Each element
  // gets a mark of its own name: Readability drops wrappers by copying
  // their attributes onto the child, and one shared name would lose the
  // child's mark (bsky.app: the post text, under a wrapper div)
  const a = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
  const b = document.createTreeWalker(clone.documentElement, NodeFilter.SHOW_ELEMENT);
  let x = a.currentNode, y = b.currentNode;
  while (x && y) {
    if (x.tagName !== y.tagName)
      break;                                  // the page changed under us
    index.set(x, live.length);
    y.setAttribute("data-sdr-" + live.length, "");
    live.push(x);
    x = a.nextNode();
    y = b.nextNode();
  }
  // Wikipedia's text with a tooltip (dates in the old style) is no comment
  // section, but Readability goes by the class name and drops it
  for (const el of clone.querySelectorAll(".ts-comment-commentedText"))
    el.removeAttribute("class");
  // nor is a formula hidden from the eye gone: keep it (see MATH_WRAPPER)
  for (const el of clone.querySelectorAll(MATH_WRAPPER))
    el.removeAttribute("style");
  let article = null;
  for (const opts of [{nbTopCandidates: 10, charThreshold: 800}, {}]) {
    try {
      article = new Readability(clone.cloneNode(true),
                                Object.assign({serializer: (el) => el}, opts)).parse();
    } catch (e) {
      article = null;
    }
    if (article && article.length > 200)
      break;
  }
  if (!article || !article.content)
    return null;
  const kept = new Set();
  for (const el of [article.content, ...article.content.querySelectorAll("*")])
    for (const name of el.getAttributeNames())
      if (name.startsWith("data-sdr-"))
        kept.add(Number(name.slice(9)));
  if (!kept.size)
    return null;
  // Readability also moves text into new elements without marks (a div of
  // text and links becomes a <p>: bsky.app posts). Text nodes are moved,
  // not changed: take a text it kept if an ancestor is in the article.
  const texts = new Map();
  const w = document.createTreeWalker(article.content, NodeFilter.SHOW_TEXT);
  for (let t; (t = w.nextNode());)
    texts.set(t.nodeValue, (texts.get(t.nodeValue) || 0) + 1);
  const inArticle = (el) => {
    for (; el; el = el.parentElement)
      if (kept.has(index.get(el)))
        return true;
    return false;
  };
  let units = collectUnits(document.body, (t) => {
    // "Main article: …", "See also: …" above a section
    if (t.parentElement.closest(HATNOTE) || beside(t.parentElement))
      return false;
    const n = texts.get(t.nodeValue) || 0;
    const parentKept = kept.has(index.get(t.parentElement));
    if (!parentKept && !(n && inArticle(t.parentElement)))
      return false;
    if (n)
      texts.set(t.nodeValue, n - 1);
    return true;
  });
  addHeadings(units);
  units = dropAppendices(units);
  // Readability keeps the title out of the content: read it first
  const h1 = units.length && firstHeading(units[0].block);
  if (h1)
    units.unshift(...collectUnits(h1));
  return units.length ? tablesAndCards(sideBoxesLater(units)) : null;
}

/* ---------- what the article leaves out ---------- */

/* hatnotes, and on MediaWiki also what is about the article or leads away from
 * it: maintenance notices, the box of a series, contents */
const HATNOTE = ".hatnote, .hauptartikel, .mw-parser-output :is(.sieheauch, .rellink, " +
                ".excerpt-hat, .ambox, .box-Expand_section, .sidebar, .navbox, .toc)";
/* headings of the lists after the text */
const APPENDIX = new RegExp("^(примечания|комментарии|источники|сноски|литература|ссылки|" +
  "см\\. также|примітки|література|посилання|джерела|див\\. також|notes|footnotes|references|" +
  "citations|bibliography|sources|further reading|external links|see also|" +
  "einzelnachweise|anmerkungen|literatur|weblinks|quellen|siehe auch)$", "i");

/* the h1…h6 that @unit is, or null */
function headingOf(unit) {
  const p = unit.parts.find((p) => p.node);
  return p ? p.node.parentElement.closest("h1, h2, h3, h4, h5, h6") : null;
}

/*
 * Without the notes, literature and links at the end: from the first such
 * heading after which no other section of its rank follows. A "Sources" in
 * the middle of a text is read.
 */
function dropAppendices(units) {
  let cut = -1, level = 0;
  units.forEach((u, i) => {
    const h = headingOf(u);
    if (!h)
      return;
    const l = Number(h.tagName[1]);
    const title = unitText(u).text.replace(/\s+/g, " ").trim()
                             .replace(/^[\d.]+ /, "").replace(/\s*:$/, "");
    if (APPENDIX.test(title)) {
      if (cut < 0)
        cut = i;
      level = cut === i ? l : Math.min(level, l);
    } else if (l <= level) {
      cut = -1;
      level = 0;
    }
  });
  return cut > 0 ? units.slice(0, cut) : units;
}

const TABLE_WORD = {ru: "Таблица пропущена", uk: "Таблицю пропущено", en: "Table skipped",
                    de: "Tabelle übersprungen", fr: "Tableau ignoré", es: "Tabla omitida"};
const CARD_WORD = {ru: "Карточка", uk: "Картка", en: "Info box", de: "Infobox",
                   fr: "Infobox", es: "Ficha"};
const MAX_CELL = 200;      // more text in a cell, on average: the table is layout

/* a table of data, not one that only lays out the page */
function isDataTable(t) {
  if (t.closest(".infobox") || /^(presentation|none)$/.test(t.getAttribute("role")))
    return false;
  const marked = t.matches(".wikitable, .standard, .sortable, [role='grid'], [role='table']");
  if (!marked && (t.querySelector("table") ||
                  !t.querySelector(":scope > caption, :scope > * > tr > th")))
    return false;
  const rows = [...t.rows];
  const cells = rows.reduce((n, r) => n + r.cells.length, 0);
  return rows.length >= 2 && rows.some((r) => r.cells.length >= 2) &&
         t.textContent.replace(/\s+/g, " ").length < MAX_CELL * cells;
}

/* the outermost data table @el is in, inside @within, or null */
function dataTableOf(el, within) {
  let found = null;
  for (let t = el.closest("table"); t && within.contains(t); t = t.parentElement.closest("table"))
    if (isDataTable(t))
      found = t;
  return found;
}

/* what ⏮ ⏭ step by: the row of a table of data or of a card, else the unit */
function rowOf(unit) {
  const tr = unit.block.closest("tr");
  const table = tr && tr.closest("table");
  return table && (table.closest(".infobox") || isDataTable(table)) ? tr : unit;
}

/*
 * A unit of our own words in place of, or before, the element @el; @words by
 * language, @more follows them. Null when @el has no text to stand on.
 */
function announce(el, words, more = "") {
  const ends = textEnds(el);
  if (!ends)
    return null;
  let lang = wordsLang(el, el);
  if (!words[lang])
    lang = "en";
  return {block: el, lang, parts: [{node: ends[0], lastNode: ends[1], start: 0,
                                     len: ends[0].length, text: words[lang] + more + "."}]};
}

/* data tables are only named, unless the setting says to read them; a card
 * beside the text is named before it is read */
function tablesAndCards(units, within = document.body) {
  const out = [];
  const seen = new Set();
  for (const u of units) {
    const table = !readTables && dataTableOf(u.block, within);
    if (table) {
      if (!seen.has(table)) {
        seen.add(table);
        const title = table.caption ? collectUnits(table.caption)
          .map((c) => unitText(c).text).join(" ").replace(/\s+/g, " ").trim()
          .replace(/[.:]$/, "") : "";
        const a = announce(table, TABLE_WORD, title && ": " + title);
        if (a)
          out.push(Object.assign(a, {skipped: table}));
      }
      continue;
    }
    const card = u.block.closest(".infobox");
    if (card && !seen.has(card)) {
      seen.add(card);
      const a = announce(card, CARD_WORD);
      if (a)
        out.push(a);
    }
    out.push(u);
  }
  return out;
}

/*
 * The box beside the text that @el is in, if any: floated, narrow and more
 * than a line or two high (a card on the right, a picture with its caption).
 * Wikipedia's card is one also in a narrow window, where nothing floats.
 */
function sideBox(el) {
  for (; el && el !== document.body; el = el.parentElement) {
    if (el.classList.contains("infobox"))
      return el;
    const float = getComputedStyle(el).float;
    // not a column of the layout: those are wide or have headings
    if (float !== "none" && el.offsetHeight >= 100 &&
        el.offsetWidth <= 0.6 * el.parentElement.clientWidth &&
        !el.querySelector("h1, h2, h3"))
      return el;
  }
  return null;
}

/*
 * A box beside the introduction often comes before it in the document, but
 * on the screen one starts with the text: read it where the introduction
 * ends, before the first subheading.
 */
function sideBoxesLater(units) {
  // by the text's element: Wikipedia's headings are inline in a block
  const heading = (u) => u.parts.find((p) => p.node).node.parentElement.closest("h2, h3, h4, h5, h6");
  let end = units.findIndex((u) => heading(u) && !sideBox(u.block));
  if (end < 0)
    end = units.length;
  const text = [], beside = [];
  for (const u of units.slice(0, end))
    (sideBox(u.block) ? beside : text).push(u);
  return [...text, ...beside, ...units.slice(end)];
}

/*
 * Readability drops section headings it takes for navigation (Wikipedia's,
 * each in a wrapper with an "[edit]" link). Put back into @units those that
 * head a part of the article.
 */
function addHeadings(units) {
  if (!units.length)
    return;
  const after = (a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
  const headings = [...document.querySelectorAll("h2, h3, h4, h5, h6")];
  const length = (list) => list.reduce((n, u) => n + unitText(u).text.trim().length, 0);
  const found = [];
  headings.forEach((h, i) => {
    if (!visible(h) || units.some((u) => h.contains(u.block) || u.block.contains(h)))
      return;
    // the block of the article it stands before, up to the next heading of
    // its own rank or higher: that is what it heads
    const at = units.findIndex((u) => after(h, u.block));
    const next = headings.slice(i + 1).find((x) => x.tagName <= h.tagName);
    if (at < 0 || (next && !after(units[at].block, next)))
      return;
    const nav = h.closest(NOT_ARTICLE);
    if (nav && !units.some((u) => nav.contains(u.block)))
      return;
    // its wrapper holds nothing but the heading: else it is the title of a
    // box ("Read also") whose content is not in the article
    let box = h;
    while (box.parentElement && !units.some((u) => box.parentElement.contains(u.block)))
      box = box.parentElement;
    const own = collectUnits(h);
    if (length(collectUnits(box)) - length(own) > 30)
      return;
    // inside the article: not above its first block
    if (at > 0)
      found.push({at, own});
  });
  for (const {at, own} of found.reverse())
    units.splice(at, 0, ...own);
}

/* the title heading just before the article's first block, if any */
function firstHeading(block) {
  const all = [...document.querySelectorAll("h1")].filter(visible);
  for (const h of all.reverse()) {
    if (h.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING &&
        !h.contains(block) && !block.contains(h))
      return h;
  }
  return null;
}

/* without an article: the visible text outside navigation and asides;
 * @all: everything, also menus, header and footer ("Read the whole page") */
function pageUnits(root = document.body, all = false) {
  return collectUnits(root, all ? null : (t) => !t.parentElement.closest(NOT_ARTICLE));
}

function selectionUnits() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.toString().trim())
    return null;
  const units = [];
  for (let i = 0; i < sel.rangeCount; i++) {
    const r = sel.getRangeAt(i);
    units.push(...collectUnits(r.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement, null, r));
  }
  return units.length ? units : null;
}

/* from @el on: the rest of the article if @el is in it, else of the page */
function unitsFrom(el) {
  const list = articleUnits() || pageUnits();
  const i = list.findIndex((u) => u.block === el || el.contains(u.block) || u.block.contains(el));
  if (i >= 0) {
    // asked to read from a table that was only named: read it
    const table = list[i].skipped;
    if (table && table.contains(el)) {
      const cells = collectUnits(table);
      const k = cells.findIndex((u) => el.contains(u.block) || u.block.contains(el));
      return [...cells.slice(Math.max(k, 0)), ...list.slice(i + 1)];
    }
    return list.slice(i);
  }
  // A block outside the main text (a menu, a side column: opennet.ru's
  // "Пользователю, начинающим"): read it first, then what follows it on
  // the page, not the next paragraph of the article somewhere else.
  const own = pageUnits(document.body, true);
  const j = own.findIndex((u) => u.block === el || el.contains(u.block) || u.block.contains(el) ||
                                 el.compareDocumentPosition(u.block) & Node.DOCUMENT_POSITION_FOLLOWING);
  return j < 0 ? null : own.slice(j);
}

/* ---------- the reader ---------- */

const hlSentence = new Highlight();
const hlBlock = new Highlight();
CSS.highlights.set("speechd-reader-sentence", hlSentence);
CSS.highlights.set("speechd-reader-block", hlBlock);

const reader = {
  units: [], unit: 0,           // what is being read
  queue: [],                    // sentences of units already split
  sent: [],                     // sentences in speechd: {id, s}
  nextId: 1,
  lastLang: null,               // last language detected: for short units
  byScript: new Map(),          // the same, for each alphabet
  lang: null,                   // of the sentence sounding
  pageLang: null,               // detected on all the units together
  generation: 0,
  requeue: 0,                   // timer: put lost sentences back
  rest: 0,                      // timer: the rest before a heading
  jump: null,                   // unit ⏮ ⏭ is going to, being split
  settle: 0,                    // timer: speak where ⏮ ⏭ arrived
  spoke: false,                 // something was sent since the start
  paused: false,
  active: false,
  part: null,                   // the chosen element that alone is being read
};
let lastPart = null;            // such a part read to its end: ⏭ goes on from it

function clearHighlight() {
  hlSentence.clear();
  hlBlock.clear();
}

function stop(tell = true) {
  reader.generation++;
  reader.active = false;
  reader.paused = false;
  clearTimeout(reader.rest);
  reader.rest = 0;
  clearTimeout(reader.settle);
  reader.settle = 0;
  reader.jump = null;
  reader.spoke = false;
  reader.part = null;
  lastPart = null;
  reader.units = [];
  reader.queue = [];
  reader.sent = [];
  reader.lastLang = null;
  reader.byScript.clear();
  reader.lang = null;
  reader.pageLang = null;
  clearHighlight();
  panelUpdate();
  if (tell)
    browser.runtime.sendMessage({type: "stop"}).catch(() => {});
}

async function start(units, part = null) {
  stop();
  units = units && withoutCaptions(units);
  if (!units || !units.length)
    return {error: browser.i18n.getMessage("nothingToRead")};
  reader.units = units;
  reader.unit = 0;
  reader.active = true;
  reader.part = part;
  panelUpdate();
  let sample = "";
  for (const u of units) {
    if (sample.length >= 2000)
      break;
    sample += unitText(u).text + "\n";
  }
  const pageLang = await detect(sample, true);
  // stopped or started anew meanwhile (not by ⏮ ⏭, which keep the units)
  if (reader.units !== units)
    return {ok: true, units: units.length};
  reader.pageLang = pageLang && (siteCorrections[pageLang] || pageLang);
  await fill(reader.generation);
  return {ok: true, units: units.length};
}

/* the next sentences of the queue that go in one utterance: one paragraph,
 * one language */
function takeGroup() {
  const ss = [reader.queue.shift()];
  let chars = ss[0].text.length;
  while (reader.queue.length && ss.length < GROUP_SENTENCES) {
    const s = reader.queue[0];
    if (s.unit !== ss[0].unit || s.lang !== ss[0].lang || chars + s.text.length > GROUP_CHARS)
      break;
    chars += s.text.length;
    ss.push(reader.queue.shift());
  }
  return ss;
}

const SECTION_WORD = {ru: "Раздел", uk: "Розділ", be: "Раздзел", en: "Section",
                      de: "Abschnitt", fr: "Section", es: "Sección", it: "Sezione",
                      pt: "Seção", pl: "Rozdział", nl: "Sectie"};

/* ---------- captions of pictures ---------- */

const CAPTION = "figcaption, .thumbcaption, .gallerytext, .wp-caption-text, .infobox-caption";
const CAPTIONED = "figure, .thumbinner, .gallerybox, .wp-caption";
const CAPTION_WORD = {ru: "Подпись к изображению", uk: "Підпис до зображення",
                      be: "Подпіс да выявы", en: "Image caption", de: "Bildunterschrift",
                      fr: "Légende de l’image", es: "Pie de imagen", it: "Didascalia",
                      pt: "Legenda da imagem", pl: "Podpis pod ilustracją",
                      nl: "Bijschrift"};

/* the caption of a picture that @el is in, or null (a <figcaption> may also
 * stand under a quotation or a listing) */
function captionOf(el) {
  const cap = el && el.closest(CAPTION);
  if (!cap)
    return null;
  const holder = cap.closest(CAPTIONED) || cap.parentElement;
  return holder.querySelector("img, picture") ? cap : null;
}

/* without the captions, if they are not to be read; captions alone were chosen
 * by hand and stay */
function withoutCaptions(units) {
  if (captions !== "skip")
    return units;
  const rest = units.filter((u) => !captionOf(u.block));
  return rest.length ? rest : units;
}

/* a unit cut into the sentences to speak */
async function unitSentences(unit) {
  const lang = await langOf(unit, unitText(unit).text);
  const ss = fitSentences(sentencesOf(unit, lang), unit)
             .map((s, n) => Object.assign(s, {unit, first: !n}));
  const cap = captions === "mark" && ss.length && captionOf(unit.block);
  const before = cap && reader.units[reader.units.indexOf(unit) - 1];
  if (cap && !(before && captionOf(before.block) === cap)) {
    const word = CAPTION_WORD[(ss[0].lang || "").split(/[-_]/)[0].toLowerCase()];
    if (word)
      ss[0].text = `${word}: ${ss[0].text}`;
  }
  const heading = ss.length && headingOf(unit);
  if (heading) {
    ss[0].rest = true;
    const word = SECTION_WORD[(ss[0].lang || "").split(/[-_]/)[0].toLowerCase()];
    if (sectionWord && word && heading.tagName !== "H1")
      ss[0].text = `${word}. ${ss[0].text}`;
  }
  return ss;
}

/* keep IN_FLIGHT utterances in speechd */
async function fill(gen) {
  if (reader.jump !== null || reader.settle)
    return;                       // skip calls again when it has arrived
  while (gen === reader.generation && !reader.paused && !reader.rest &&
         reader.sent.length < IN_FLIGHT) {
    if (!reader.queue.length) {
      if (reader.unit >= reader.units.length)
        break;
      const ss = await unitSentences(reader.units[reader.unit++]);
      if (gen !== reader.generation)
        return;
      reader.queue.push(...ss);
      continue;
    }
    // a heading: let what sounds end, then be silent for a moment
    if (reader.queue[0].rest) {
      if (reader.sent.length)
        break;                          // the end of it calls fill again
      reader.queue[0].rest = false;
      if (reader.spoke) {
        reader.rest = setTimeout(() => {
          reader.rest = 0;
          fill(gen);
        }, HEADING_PAUSE);
        break;
      }
    }
    const ss = takeGroup();
    const id = reader.nextId++;
    // at: the sentence that sounds (the last mark heard)
    reader.sent.push({id, ss, at: 0});
    reader.spoke = true;
    browser.runtime.sendMessage({type: "speak", id, parts: ss.map((s) => s.text),
                                 lang: ss[0].lang}).catch(() => {});
  }
  if (gen === reader.generation && !reader.paused && !reader.sent.length && !reader.queue.length &&
      reader.unit >= reader.units.length) {
    const part = reader.part;
    stop(false);
    if (part) {
      lastPart = part;
      panelUpdate();
    }
    browser.runtime.sendMessage({type: "done"}).catch(() => {});
  }
}

function show(s) {
  if (s.lang !== reader.lang) {
    reader.lang = s.lang;
    tipRefresh();
  }
  hlSentence.clear();
  hlSentence.add(s.range);
  hlBlock.clear();
  const block = document.createRange();
  block.selectNodeContents(s.unit.block);
  hlBlock.add(block);
  const rect = s.range.getBoundingClientRect();
  if (rect.height && (rect.top < 0 || rect.bottom > window.innerHeight))
    s.unit.block.scrollIntoView({block: "center", behavior: "smooth"});
  else if (window !== window.top)
    s.unit.block.scrollIntoView({block: "nearest", behavior: "smooth"});
}

function onEvent(msg) {
  const i = reader.sent.findIndex((x) => x.id === msg.id);
  if (i < 0)
    return;
  const x = reader.sent[i];
  if (msg.event === "begin") {
    show(x.ss[x.at]);
    return;
  }
  if (msg.event === "mark") {
    if (Number.isInteger(msg.part) && msg.part >= 0 && msg.part < x.ss.length) {
      x.at = msg.part;
      show(x.ss[x.at]);
    }
    return;
  }
  if (msg.event === "error") {
    stop(false);
    browser.runtime.sendMessage({type: "done"}).catch(() => {});
    notice(msg.message || browser.i18n.getMessage("speechFailed"));
    return;
  }
  if (msg.event === "lost" || msg.event === "cancel") {
    // lost: the server went away (a crash on a settings reload, the rate
    // back to default).  cancel: speechd dropped it for another client (a
    // screen reader spoke); our own stop clears reader.sent first, so a
    // cancel that finds its entry is not ours.  A message is a whole
    // paragraph: speak again from the sentence that was sounding, in
    // their order, once all of them have come in
    x.lost = true;
    x.cancelled = msg.event === "cancel";
    if (!reader.requeue)
      reader.requeue = setTimeout(requeueLost, 50, reader.generation);
    return;
  }
  reader.sent.splice(i, 1);
  fill(reader.generation);
}

const MAX_RETRIES = 3;      // lost: the server keeps failing on them
const MAX_CANCELS = 20;     // cancelled by others: give up some time

function requeueLost(gen) {
  reader.requeue = 0;
  if (gen !== reader.generation)
    return;
  // from the sentence that was sounding
  const gone = reader.sent.filter((x) => x.lost);
  const lost = gone.flatMap((x) => x.ss.slice(x.at));
  reader.sent = reader.sent.filter((x) => !x.lost);
  let failed = false;
  for (const x of gone)
    for (const s of x.ss.slice(x.at))
      if (x.cancelled ? (s.cancels = (s.cancels || 0) + 1) > MAX_CANCELS
                      : (s.tries = (s.tries || 0) + 1) > MAX_RETRIES)
        failed = true;
  if (failed) {
    stop();
    notice(browser.i18n.getMessage("speechFailed"));
    return;
  }
  reader.queue.unshift(...lost);
  fill(gen);
}

/* where the row (or paragraph) of unit @i begins */
function rowStart(i) {
  const row = rowOf(reader.units[i]);
  while (i > 0 && rowOf(reader.units[i - 1]) === row)
    i--;
  return i;
}

/* the unit being read, and whether it is still at the start of its row */
function position() {
  if (reader.jump !== null)
    return {unit: reader.jump, start: true};
  const x = reader.sent[0];
  const s = x ? x.ss[x.at] : reader.queue[0];
  if (!s)
    return {unit: Math.max(reader.unit - 1, 0), start: true};
  const unit = reader.units.indexOf(s.unit);
  // head: where ⏮ ⏭ arrived, past cells with nothing to say
  return {unit, start: !!s.first && (!!s.head || rowStart(unit) === unit)};
}

/* the page's units around the chosen part @el: [before it, after it] */
function around(el) {
  const holds = (u) => el.contains(u.block) || u.block.contains(el);
  let list = articleUnits() || pageUnits();
  if (!list.some(holds))          // outside the main text, as in unitsFrom
    list = pageUnits(document.body, true);
  const rest = withoutCaptions(list.filter((u) => !holds(u)));
  const before = (u) => el.compareDocumentPosition(u.block) & Node.DOCUMENT_POSITION_PRECEDING;
  return [rest.filter(before), rest.filter((u) => !before(u))];
}

/* ⏮ ⏭ past an end of a chosen part: the rest of the page joins it */
function widen() {
  const [before, after] = around(reader.part);
  reader.part = null;
  reader.units.splice(0, 0, ...before);     // the same array: start() asks
  reader.units.push(...after);
  reader.unit += before.length;
  if (reader.jump !== null)
    reader.jump += before.length;
}

/* ⏮ ⏭: to the previous (@step -1) or the next (1) paragraph, or row of a
 * table. Back from the middle of one goes to its start first, as a player
 * does with a track; past the last one there is nowhere to go. */
async function skip(step) {
  if (!reader.active || !reader.units.length)
    return {ok: false};
  let at = position();
  if (reader.part) {
    const last = rowOf(reader.units[at.unit]) === rowOf(reader.units[reader.units.length - 1]);
    if (step > 0 ? last : at.start && rowStart(at.unit) === 0) {
      widen();
      at = position();
    }
  }
  let to = rowStart(at.unit);
  if (step > 0) {
    const row = rowOf(reader.units[to]);
    while (to < reader.units.length && rowOf(reader.units[to]) === row)
      to++;
    if (to >= reader.units.length)
      return {ok: true};
  } else if (at.start && to > 0) {
    to = rowStart(to - 1);
  }
  const gen = ++reader.generation;
  clearTimeout(reader.requeue);
  clearTimeout(reader.rest);
  clearTimeout(reader.settle);
  reader.requeue = reader.rest = reader.settle = 0;
  // once for a row of presses: nothing is in speechd until they settle
  if (reader.sent.length)
    browser.runtime.sendMessage({type: "skip"}).catch(() => {});
  reader.sent = [];
  reader.queue = [];
  reader.jump = to;
  // a unit with nothing to say (a dash in a cell) is passed over, and so is
  // a row of nothing else
  let ss = [], end = to;
  while (to >= 0 && to < reader.units.length) {
    const row = rowOf(reader.units[to]);
    for (end = to; end < reader.units.length && rowOf(reader.units[end]) === row; end++) {
      ss = await unitSentences(reader.units[end]);
      if (gen !== reader.generation)
        return {ok: true};
      if (ss.length)
        break;
    }
    if (ss.length)
      break;
    to = step > 0 ? end : to > 0 ? rowStart(to - 1) : -1;
  }
  reader.jump = null;
  reader.unit = ss.length ? end + 1 : to < 0 ? 0 : reader.units.length;
  reader.queue = ss;
  if (ss.length) {
    ss[0].head = true;
    ss[0].rest = false;           // asked for: no silence before a heading
    show(ss[0]);
  }
  if (!reader.paused)
    reader.settle = setTimeout(() => {
      reader.settle = 0;
      fill(gen);
    }, SKIP_SETTLE);
  return {ok: true};
}

/* ---------- which synthesizer and voice ---------- */

/* the language of the sentence sounding; when quiet, the one the page would
 * most likely be read in */
async function currentLang() {
  if (reader.active && reader.lang)
    return reader.lang;
  if (langOverride)
    return langOverride;
  let sample = "";
  for (const u of pageUnits()) {
    if (sample.length >= 2000)
      break;
    sample += unitText(u).text + "\n";
  }
  const found = await detect(sample, true);
  if (found)
    return siteCorrections[found] || found;
  return document.documentElement.lang || navigator.language;
}

async function voiceText() {
  const lang = await currentLang();
  const r = await browser.runtime.sendMessage({type: "voice", lang}).catch((e) => ({error: e.message}));
  if (!r || r.error)
    return (r && r.error) || browser.i18n.getMessage("speechFailed");
  let name = lang;
  try {
    const code = lang.split(/[-_]/)[0].toLowerCase();
    name = new Intl.DisplayNames([browser.i18n.getUILanguage()], {type: "language"}).of(code) +
           " (" + code + ")";
  } catch (e) { /* a tag Intl does not know */ }
  const voice = !r.voice ? browser.i18n.getMessage("voiceAuto")
    : r.auto ? browser.i18n.getMessage("voiceByDefault", r.voice) : r.voice;
  return browser.i18n.getMessage("voiceInfo", [r.synthesizer || "?", voice, name]);
}

/* ---------- a small notice in the page ---------- */

/*
 * Every element put on a page. It is shown by content/reader.css alone:
 * when the extension is reloaded or removed, Firefox takes that sheet away
 * but leaves the elements, with nothing behind their buttons any more.
 */
function ours(el, classes) {
  el.className = "speechd-reader-ui " + classes;
  el.style.visibility = "hidden";
}

function notice(text) {
  const el = document.createElement("div");
  ours(el, "speechd-reader-notice");
  el.setAttribute("role", "alert");
  el.textContent = text;
  document.documentElement.append(el);
  setTimeout(() => el.remove(), 5000);
}

/* ---------- the element picker: an alternative to Readability ---------- */

const picker = {
  on: false, box: null, label: null, el: null, trail: [],
};

function pickerShow(el) {
  picker.el = el;
  const r = el.getBoundingClientRect();
  Object.assign(picker.box.style, {
    left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px",
  });
  const words = (el.innerText || "").trim().split(/\s+/).filter(Boolean).length;
  picker.label.textContent = el.tagName.toLowerCase() +
    (el.id ? "#" + el.id : "") + " · " + words + " words";
  picker.label.style.left = Math.max(r.left, 0) + "px";
  picker.label.style.top = (r.top > 24 ? r.top - 22 : Math.min(r.bottom + 2, window.innerHeight - 22)) + "px";
}

function pickerTarget(x, y) {
  for (const el of document.elementsFromPoint(x, y)) {
    if (!el.closest(".speechd-reader-ui") && el !== document.documentElement)
      return el === document.body ? null : el;
  }
  return null;
}

function onPickMove(e) {
  const el = pickerTarget(e.clientX, e.clientY);
  if (el && el !== picker.el) {
    picker.trail = [];
    pickerShow(el);
  }
}

function pickerUp() {
  const p = picker.el && picker.el.parentElement;
  if (p && p !== document.body && p !== document.documentElement) {
    picker.trail.push(picker.el);
    pickerShow(p);
  }
}

function pickerDown() {
  if (picker.trail.length)
    pickerShow(picker.trail.pop());
  else if (picker.el && picker.el.firstElementChild)
    pickerShow(picker.el.firstElementChild);
}

function onPickWheel(e) {
  if (onPanel(e))
    return;
  e.preventDefault();
  e.stopPropagation();
  if (e.deltaY < 0) pickerUp(); else pickerDown();
}

function onPickKey(e) {
  const keys = {
    Escape: () => pickerEnd(),
    ArrowUp: pickerUp,
    ArrowDown: pickerDown,
    ArrowLeft: () => picker.el && picker.el.previousElementSibling && pickerShow(picker.el.previousElementSibling),
    ArrowRight: () => picker.el && picker.el.nextElementSibling && pickerShow(picker.el.nextElementSibling),
    Enter: () => pickerChoose(e.shiftKey),
  };
  if (!keys[e.key])
    return;
  e.preventDefault();
  e.stopPropagation();
  keys[e.key]();
}

/* the panel works while picking: its 🎯 again, ⏹, ✕ */
const onPanel = (e) => e.target instanceof Element && e.target.closest(".speechd-reader-panel");

function onPickClick(e) {
  if (onPanel(e))
    return;
  e.preventDefault();
  e.stopPropagation();
  const el = pickerTarget(e.clientX, e.clientY);
  if (el && el !== picker.el && !picker.trail.length)
    pickerShow(el);
  pickerChoose(e.shiftKey);
}

function swallow(e) {
  if (onPanel(e))
    return;
  e.preventDefault();
  e.stopPropagation();
}

function pickerChoose(fromHere) {
  const el = picker.el;
  pickerEnd();
  if (!el)
    return;
  if (fromHere)
    start(unitsFrom(el));
  else
    start(collectUnits(el), el);
}

const PICK_EVENTS = [
  ["mousemove", onPickMove], ["wheel", onPickWheel], ["keydown", onPickKey],
  ["click", onPickClick], ["mousedown", swallow], ["mouseup", swallow], ["auxclick", swallow],
];

function pickerStart() {
  if (picker.on)
    return;
  stop();
  picker.on = true;
  picker.box = document.createElement("div");
  ours(picker.box, "speechd-reader-pick");
  picker.label = document.createElement("div");
  ours(picker.label, "speechd-reader-pick-label");
  const help = document.createElement("div");
  ours(help, "speechd-reader-notice");
  help.textContent = browser.i18n.getMessage("pickHelp");
  picker.help = help;
  document.documentElement.append(picker.box, picker.label, help);
  for (const [t, f] of PICK_EVENTS)
    window.addEventListener(t, f, {capture: true, passive: false});
  // start with the article Readability found, so the keyboard alone works
  const units = articleUnits();
  const first = units && units.find((u) => u.block !== document.body);
  pickerShow(first ? first.block : document.body.firstElementChild || document.body);
}

function pickerEnd() {
  if (!picker.on)
    return;
  picker.on = false;
  for (const [t, f] of PICK_EVENTS)
    window.removeEventListener(t, f, {capture: true});
  picker.box.remove();
  picker.label.remove();
  picker.help.remove();
  picker.el = null;
  picker.trail = [];
}

/* ---------- a "read from here" button next to the paragraph under the mouse ---------- */

const hover = {on: false, button: null, blocks: null, block: null, timer: 0};

function hoverBlocks() {
  if (!hover.blocks) {
    const units = articleUnits() || pageUnits();
    hover.blocks = new Set(units.map((u) => u.block));
  }
  return hover.blocks;
}

function hoverPlace(block) {
  hover.block = block;
  if (!block) {
    hover.button.hidden = true;
    return;
  }
  const r = block.getBoundingClientRect();
  const size = 24;
  // at the start of the first line: in the left margin, else in the space
  // the indent and the margin leave, and only on a page that has neither,
  // half-transparent over the first letter
  const text = document.createRange();
  text.selectNodeContents(block);
  const first = [...text.getClientRects()].find((l) => l.width > 0) || r;
  let left = r.left - size - 4;
  if (left < 2)
    left = Math.max(first.left - size - 4, 2);
  const top = first.top + (first.height - size) / 2;
  hover.button.style.left = left + "px";
  hover.button.style.top = Math.max(top, 0) + "px";
  hover.button.hidden = false;
}

/* the pointer is on the way from the paragraph to its button */
function nearButton(x, y) {
  if (!hover.block || hover.button.hidden)
    return false;
  const b = hover.button.getBoundingClientRect();
  const r = hover.block.getBoundingClientRect();
  const left = Math.min(b.left, r.left) - 8, right = Math.max(b.right, r.right) + 8;
  const top = Math.min(b.top, r.top) - 8, bottom = Math.max(b.bottom, r.bottom) + 8;
  return x >= left && x <= right && y >= top && y <= bottom;
}

function onHoverMove(e) {
  if (picker.on)
    return;
  clearTimeout(hover.timer);
  if (e.target === hover.button)
    return;
  const near = nearButton(e.clientX, e.clientY);
  hover.timer = setTimeout(() => {
    const blocks = hoverBlocks();
    let el = document.elementFromPoint(e.clientX, e.clientY);
    while (el && !blocks.has(el))
      el = el.parentElement;
    if (near) {
      // between the paragraph and its button: keep it, and give the pointer
      // time to get there over gaps and neighbours
      if (el !== hover.block)
        hover.timer = setTimeout(() => hoverPlace(null), 700);
    } else {
      hoverPlace(el);
    }
  }, near ? 150 : 80);
}

function hoverStart() {
  if (hover.on)
    return;
  hover.on = true;
  hover.button = document.createElement("button");
  ours(hover.button, "speechd-reader-play");
  hover.button.textContent = "▶";
  hover.button.title = browser.i18n.getMessage("playTitle");
  hover.button.hidden = true;
  hover.button.addEventListener("mouseenter", () => clearTimeout(hover.timer));
  hover.button.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const block = hover.block;
    hoverPlace(null);
    if (block)
      start(unitsFrom(block));
  });
  document.documentElement.append(hover.button);
  document.addEventListener("mousemove", onHoverMove, {passive: true});
  window.addEventListener("scroll", () => hoverPlace(null), {passive: true});
  // the page may load more text later
  new MutationObserver(() => { hover.blocks = null; })
    .observe(document.body, {childList: true, subtree: true});
}

function hoverStop() {
  if (!hover.on)
    return;
  hover.on = false;
  document.removeEventListener("mousemove", onHoverMove);
  hover.button.remove();
}

/* ---------- the floating panel: the popup's controls, kept in the page ---------- */

const panel = {host: null, root: null, el: {}};

const PANEL_CSS = `
:host { all: initial; }
.bar {
  position: fixed; z-index: 2147483647; display: flex; flex-wrap: wrap;
  align-items: center; gap: 4px; box-sizing: border-box;
  /* one row unless the window is narrow: by itself a fixed box is squeezed
     into what is right of its left edge, and ✕ went to a second row */
  width: max-content; max-width: calc(100vw - 16px);
  padding: 4px 6px; border-radius: 8px; border: 1px solid #8f8f9d;
  background: #f9f9fb; color: #15141a; font: 13px/1.3 system-ui, sans-serif;
  box-shadow: 0 2px 8px rgba(0, 0, 0, .3); user-select: none;
}
button, select {
  font: inherit; margin: 0; padding: 3px 7px; border: 1px solid #c4c4c9;
  border-radius: 4px; background: #fff; color: inherit; cursor: pointer;
}
button:disabled { opacity: .45; cursor: default; }
select { max-width: 9em; padding: 2px; }
.grip { cursor: move; padding: 0 2px; opacity: .6; font-size: 15px; }
.main { font-weight: 600; }
.speed { display: flex; align-items: center; gap: 3px; }
input[type=range] { width: 80px; margin: 0; }
.val { min-width: 2.2em; text-align: end; font-variant-numeric: tabular-nums; opacity: .8; }
.gear { font-size: 16px; line-height: 1.05; }
.close { border: none; background: none; padding: 2px 5px; opacity: .7; }
.tip {
  position: absolute; bottom: calc(100% + 4px); width: max-content;
  max-width: calc(100vw - 16px); box-sizing: border-box; white-space: pre-wrap;
  padding: 5px 9px; border-radius: 6px; border: 1px solid #8f8f9d;
  background: inherit; box-shadow: 0 2px 8px rgba(0, 0, 0, .3); pointer-events: none;
}
.tip.below { bottom: auto; top: calc(100% + 4px); }
/* after the rules above: the same selectors, so the later rule wins */
@media (prefers-color-scheme: dark) {
  .bar { background: #2b2a33; color: #fbfbfe; border-color: #5b5b66; }
  button, select { background: #42414d; color: #fbfbfe; border-color: #5b5b66; }
  option { background: #2b2a33; color: #fbfbfe; }
  .close { background: none; }
}
`;

function msg(name) {
  return browser.i18n.getMessage(name);
}

function panelButton(text, title, onclick, cls = "") {
  const b = document.createElement("button");
  b.textContent = text;
  b.title = title;
  if (cls)
    b.className = cls;
  b.addEventListener("click", (e) => {
    e.stopPropagation();
    onclick();
  });
  return b;
}

async function panelLanguages(select) {
  const names = new Intl.DisplayNames([navigator.language], {type: "language"});
  const auto = document.createElement("option");
  auto.value = "";
  auto.textContent = msg("popLangAuto");
  select.append(auto);
  let accept = [];
  try { accept = await browser.i18n.getAcceptLanguages(); } catch (e) { /* none */ }
  const codes = new Set([...accept, navigator.language, document.documentElement.lang || "en",
    "en", "ru", "uk", "de", "fr", "es", "it", "pl", "cs", "pt", "zh", "ja"]
    .map((c) => String(c).split(/[-_]/)[0].toLowerCase())
    .filter((c) => /^[a-z]{2,3}$/.test(c)));
  const name = (c) => { try { return names.of(c); } catch (e) { return c; } };
  for (const c of [...codes].sort((a, b) => name(a).localeCompare(name(b)))) {
    const o = document.createElement("option");
    o.value = c;
    o.textContent = name(c) + " (" + c + ")";
    select.append(o);
  }
  select.value = langOverride || "";
}

async function panelRate(change) {
  let settings = {rate: null};
  try {
    settings = Object.assign(settings, (await browser.storage.local.get("settings")).settings);
    if (change !== undefined) {
      settings.rate = change;
      await browser.storage.local.set({settings});
    }
  } catch (e) { /* storage unavailable: keep the default */ }
  const {range, val, reset} = panel.el;
  range.value = settings.rate === null ? 0 : settings.rate;
  val.textContent = settings.rate === null ? "" : settings.rate;
  reset.disabled = settings.rate === null;
}

/* what the other tabs do: the panel of a quiet tab stops or pauses the one
 * that speaks */
const busy = {speaking: false, own: false, paused: false};

/* our own tooltip, not title="": the answer comes from the host a moment
 * later and changes while reading */
let tipAsked = 0;
async function tipRefresh() {
  const tip = panel.host && panel.el.tip;
  if (!tip || tip.hidden)
    return;
  const asked = ++tipAsked;
  const text = await voiceText();
  if (asked !== tipAsked || !panel.host || panel.el.tip !== tip)
    return;
  tip.textContent = text;
  tipPlace();
}

/* above the bar, below it at the top of the window, and inside the window */
function tipPlace() {
  const {bar, gear, tip} = panel.el;
  tip.style.left = "0px";
  tip.classList.remove("below");
  const b = bar.getBoundingClientRect(), i = gear.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  if (b.top < t.height + 8)
    tip.classList.add("below");
  const x = Math.max(8, Math.min(i.left, window.innerWidth - t.width - 8));
  tip.style.left = x - b.left - bar.clientLeft + "px";
}

function tipShow() {
  const {tip} = panel.el;
  if (!tip.hidden)
    return;
  tip.textContent = "…";
  tip.hidden = false;
  tipPlace();
  tipRefresh();
}

function tipHide() {
  if (panel.el.tip)
    panel.el.tip.hidden = true;
}

function panelUpdate() {
  if (!panel.host)
    return;
  const {prev, pause, next, stopB} = panel.el;
  const other = !reader.active && busy.speaking && !busy.own;
  prev.disabled = pause.disabled = stopB.disabled = !reader.active && !other;
  next.disabled = prev.disabled && !lastPart;
  pause.textContent = (other ? busy.paused : reader.paused) ? "▶" : "⏸";
  panel.el.lang.value = langOverride || "";
}

function panelClamp(x, y) {
  const bar = panel.el.bar;
  const w = bar.offsetWidth, h = bar.offsetHeight;
  x = Math.min(Math.max(x, 0), Math.max(window.innerWidth - w, 0));
  y = Math.min(Math.max(y, 0), Math.max(window.innerHeight - h, 0));
  bar.style.left = x + "px";
  bar.style.top = y + "px";
  bar.style.right = bar.style.bottom = "auto";
  bar.style.transform = "none";
  return [x, y];
}

function panelDrag(e) {
  if (e.button !== 0)
    return;
  e.preventDefault();
  const r = panel.el.bar.getBoundingClientRect();
  const dx = e.clientX - r.left, dy = e.clientY - r.top;
  let pos = [r.left, r.top];
  const move = (m) => { pos = panelClamp(m.clientX - dx, m.clientY - dy); };
  const up = () => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", up, true);
    browser.storage.local.set({panelPos: {x: pos[0], y: pos[1]}}).catch(() => {});
  };
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", up, true);
}

function panelResize() {
  if (panel.host && panel.el.bar.style.top)
    panelClamp(parseFloat(panel.el.bar.style.left), parseFloat(panel.el.bar.style.top));
}

async function panelShow() {
  if (panel.host)
    return;
  const host = document.createElement("div");
  ours(host, "speechd-reader-panel");
  const root = host.attachShadow({mode: "closed"});
  const style = document.createElement("style");
  style.textContent = PANEL_CSS;
  const bar = document.createElement("div");
  bar.className = "bar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", msg("extName"));
  // until it is placed: at the bottom in the middle, like a player
  bar.style.left = "50%";
  bar.style.bottom = "16px";
  bar.style.transform = "translateX(-50%)";

  const grip = document.createElement("span");
  grip.className = "grip";
  grip.textContent = "⠿";
  grip.title = msg("panelMove");
  grip.addEventListener("mousedown", panelDrag);

  const el = panel.el;
  el.bar = bar;
  const read = panelButton("▶ " + msg("popRead"), msg("popReadTitle"), async () => {
    const r = await act({action: "auto"});
    if (r && r.error && !r.hint) notice(r.error);
  }, "main");
  el.pause = panelButton("⏸", msg("popPause"), () => {
    if (reader.active)
      act({action: "toggle-pause"});
    else
      browser.runtime.sendMessage({type: "pause-any"}).catch(() => {});
  });
  // here, or in the tab that speaks
  const move = (action) => {
    if (reader.active || (action === "next" && lastPart && !busy.speaking))
      act({action});
    else
      browser.runtime.sendMessage({type: "skip-any", action}).catch(() => {});
  };
  el.prev = panelButton("⏮", msg("popPrev"), () => move("prev"));
  el.next = panelButton("⏭", msg("popNext"), () => move("next"));
  el.stopB = panelButton("⏹", msg("popStop"), () => {
    pickerEnd();
    if (reader.active)
      stop();
    else
      browser.runtime.sendMessage({type: "stop-any"}).catch(() => {});
  });
  const pick = panelButton("🎯", msg("popPickTitle"), () => pickerStart());
  const page = panelButton("📄", msg("popPageTitle"), async () => {
    const r = await act({action: "page"});
    if (r && r.error && !r.hint) notice(r.error);
  });

  el.lang = document.createElement("select");
  el.lang.title = msg("popLang");
  el.lang.addEventListener("change", () => {
    langOverride = el.lang.value || null;
    tipRefresh();
    if (!reader.active)         // a frame of this page may be reading
      browser.runtime.sendMessage({type: "frame-lang", lang: langOverride}).catch(() => {});
  });

  // the gear opens the settings; hovering over it tells who speaks
  el.gear = panelButton("⚙\uFE0E", "", () => {
    el.gear.blur();           // else the tooltip is back after the window
    tipHide();
    browser.runtime.sendMessage({type: "options"}).catch((e) => notice(e.message));
  }, "gear");
  el.gear.setAttribute("aria-label", msg("settingsTitle"));
  el.gear.setAttribute("aria-describedby", "tip");
  el.tip = document.createElement("div");
  el.tip.id = "tip";
  el.tip.className = "tip";
  el.tip.setAttribute("role", "tooltip");
  el.tip.hidden = true;
  for (const [type, fn] of [["mouseenter", tipShow], ["focus", tipShow],
                            ["mouseleave", tipHide], ["blur", tipHide]])
    el.gear.addEventListener(type, fn);

  const speed = document.createElement("span");
  speed.className = "speed";
  speed.title = msg("popSpeed");
  el.range = document.createElement("input");
  el.range.type = "range";
  el.range.min = -100;
  el.range.max = 100;
  el.range.step = 5;
  el.range.addEventListener("change", () => panelRate(Number(el.range.value)));
  el.range.addEventListener("input", () => { el.val.textContent = el.range.value; });
  el.val = document.createElement("span");
  el.val.className = "val";
  el.reset = panelButton("↺", msg("popSpeedDefault"), () => panelRate(null));
  speed.append("🐢", el.range, el.val, el.reset);

  const close = panelButton("✕", msg("panelClose"), panelHide, "close");
  bar.append(grip, read, el.prev, el.pause, el.next, el.stopB, pick, page, el.lang, el.gear, speed, close, el.tip);
  root.append(style, bar);
  panel.host = host;
  panel.root = root;
  document.documentElement.append(host);
  window.addEventListener("resize", panelResize, {passive: true});

  panelUpdate();
  panelLanguages(el.lang);
  panelRate();
  browser.runtime.sendMessage({type: "status"}).then((s) => {
    if (s && s.speakingTab !== null && s.speakingTab !== undefined) {
      Object.assign(busy, {speaking: true, own: s.speakingTab === s.you && !s.speakingFrame,
                           paused: !!s.paused});
      panelUpdate();
    }
  }).catch(() => {});
  try {
    const {panelPos} = await browser.storage.local.get("panelPos");
    if (panelPos && Number.isFinite(panelPos.x) && Number.isFinite(panelPos.y))
      panelClamp(panelPos.x, panelPos.y);
  } catch (e) { /* default place */ }
}

function panelHide() {
  if (!panel.host)
    return;
  window.removeEventListener("resize", panelResize);
  panel.host.remove();
  panel.host = panel.root = null;
  panel.el = {};
}

/* ---------- a page whose text is in a frame ---------- */

/*
 * A Hugging Face Space, a Claude artifact: the window is one frame and the
 * page around it a header. The background goes into the frames (each gets
 * this script) and the one with the most text reads; the panel stays here.
 */
const FRAME_SHARE = 0.5;       // of the window: such a frame is the page
const FRAME_PAGE_TEXT = 500;   // characters; a page with more reads itself
const FRAME_SOME_TEXT = 200;   // a page with more is read though the frame can't be

function bigFrame() {
  for (const f of document.querySelectorAll("iframe, frame")) {
    const r = f.getBoundingClientRect();
    const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
    const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    if (w > 0 && h > 0 && w * h >= FRAME_SHARE * window.innerWidth * window.innerHeight && visible(f))
      return f;
  }
  return null;
}

function documentUnits(action) {
  if (action === "page")
    return pageUnits(document.body, true);
  return (action === "auto" && selectionUnits()) || articleUnits() || pageUnits();
}

/* the frame cannot be entered: say so, and offer to open it by itself */
function frameHint(url) {
  for (const el of document.querySelectorAll(".speechd-reader-frame"))
    el.remove();
  const el = document.createElement("div");
  ours(el, "speechd-reader-notice speechd-reader-frame");
  el.setAttribute("role", "alert");
  const open = document.createElement("button");
  open.textContent = msg("frameOpen");
  open.addEventListener("click", () => location.assign(url));
  const close = document.createElement("button");
  close.textContent = "✕";
  close.title = msg("panelClose");
  close.addEventListener("click", () => el.remove());
  el.append(msg("textInFrame"), " ", open, " ", close);
  document.documentElement.append(el);
  setTimeout(() => el.remove(), 20000);
}

async function read(action) {
  const units = documentUnits(action);
  const frame = readFrames && window === window.top &&
                !(action === "auto" && selectionUnits()) && bigFrame();
  const length = frame && units ? textLength(units) : 0;
  if (frame && length < FRAME_PAGE_TEXT) {
    stop();
    const r = await browser.runtime.sendMessage({type: "read-frame", action, length,
                                                 lang: langOverride}).catch(() => null);
    if (r && r.ok)
      return r;
    if (r && r.blocked && /^https?:/.test(frame.src)) {
      frameHint(frame.src);
      if (length < FRAME_SOME_TEXT)
        return {error: msg("textInFrame"), hint: true};
    }
  }
  return start(units);
}

/* ---------- messages ---------- */

async function act(msg) {
  await settingsLoaded;
  switch (msg.action) {
  case "auto":
  case "article":
  case "page":
    if (msg.lang !== undefined)
      langOverride = msg.lang;
    return read(msg.action);
  case "measure": {      // for the background: how much would be read here
    if (msg.of === "auto" && selectionUnits())
      return Number.MAX_SAFE_INTEGER;
    const units = documentUnits(msg.of);
    return units ? textLength(units) : 0;
  }
  case "selection":
    return start(selectionUnits());
  case "from-here": {
    let el = null;
    if (msg.targetElementId != null && browser.menus && browser.menus.getTargetElement)
      el = browser.menus.getTargetElement(msg.targetElementId);
    return start(el ? unitsFrom(el) : null);
  }
  case "pick-element":
    pickerStart();
    return {ok: true};
  case "stop":
    stop();
    return {ok: true};
  case "prev":
  case "next":
    if (!reader.active && msg.action === "next" && lastPart && lastPart.isConnected)
      return start(around(lastPart)[1]);
    return skip(msg.action === "prev" ? -1 : 1);
  case "toggle-pause":
    if (!reader.active)
      return {ok: false};
    reader.paused = !reader.paused;
    if (reader.paused) {
      // not speechd's PAUSE: many modules answer it like STOP, and speechd
      // keeps the message and later speaks it again, mangled, from the
      // start. Cancel instead and speak again from the sentence that was
      // sounding on resume.
      clearTimeout(reader.requeue);
      reader.requeue = 0;
      clearTimeout(reader.rest);
      reader.rest = 0;
      clearTimeout(reader.settle);
      reader.settle = 0;
      reader.queue.unshift(...reader.sent.flatMap((x) => x.ss.slice(x.at)));
      reader.sent = [];
    }
    browser.runtime.sendMessage({type: reader.paused ? "pause" : "resume"}).catch(() => {});
    panelUpdate();
    if (!reader.paused)
      fill(reader.generation);
    return {ok: true, paused: reader.paused};
  case "voice":
    return {ok: true, text: await voiceText()};
  case "set-lang":
    langOverride = msg.lang || null;
    panelUpdate();
    tipRefresh();
    return {ok: true};
  case "panel":
    await panelShow();
    return {ok: true};
  case "panel-hide":
    panelHide();
    return {ok: true};
  case "attach":       // injected by now; nothing more to do
  case "state":
    return {active: reader.active, paused: reader.paused, picking: picker.on, buttons: hover.on,
            panel: !!panel.host,
            lang: langOverride,
            pageLang: document.documentElement.lang || null};
  }
  return {error: "unknown action"};
}

browser.runtime.onMessage.addListener((msg) => {
  if (!msg)
    return;
  if (msg.type === "action")
    return act(msg);
  if (msg.type === "event")
    return onEvent(msg);
  if (msg.type === "stopped")
    stop(false);
  if (msg.type === "busy") {
    Object.assign(busy, {speaking: msg.speaking, own: msg.own, paused: msg.paused});
    panelUpdate();
  }
});

/*
 * Firefox gives Alt+Shift+letter to the page's accesskeys before the
 * extension's own keys: on Wikipedia Alt+Shift+R opened "Recent changes"
 * (accesskey "r") instead of reading. Where the page has an accesskey on
 * one of our keys, take the key here and ask for the command ourselves.
 */
let shortcuts = null;          // [{name, mods: "AS", key: "R"}]
function shortcutOf(e) {
  return (e.ctrlKey ? "C" : "") + (e.altKey ? "A" : "") + (e.shiftKey ? "S" : "") + (e.metaKey ? "M" : "");
}
async function loadShortcuts() {
  try {
    const all = await browser.runtime.sendMessage({type: "shortcuts"});
    shortcuts = (all || []).map(({name, shortcut}) => {
      const parts = shortcut.split("+");
      const key = parts.pop();
      const has = (m) => parts.some((p) => p === m);
      return {name, key: key.toUpperCase(),
              mods: (has("Ctrl") || has("MacCtrl") ? "C" : "") + (has("Alt") ? "A" : "") +
                    (has("Shift") ? "S" : "") + (has("Command") ? "M" : "")};
    }).filter((c) => /^[A-Z0-9]$/.test(c.key) && c.mods.includes("A"));
  } catch (e) {
    shortcuts = [];
  }
}
function onShortcutKey(e) {
  if (!shortcuts || !shortcuts.length || retired || !e.altKey || e.repeat)
    return;
  const m = /^(Key|Digit)([A-Z0-9])$/.exec(e.code);
  if (!m)
    return;
  const mods = shortcutOf(e);
  const c = shortcuts.find((s) => s.key === m[2] && s.mods === mods);
  if (!c)
    return;
  const taken = [...document.querySelectorAll("[accesskey]")].some((el) =>
    el.getAttribute("accesskey").toUpperCase().split(/\s+/).includes(c.key));
  if (!taken)
    return;                 // nothing in the page: Firefox sends the command
  e.preventDefault();
  e.stopImmediatePropagation();
  browser.runtime.sendMessage({type: "command", name: c.name}).catch(() => {});
}
if (window === window.top) {
  loadShortcuts();
  window.addEventListener("keydown", onShortcutKey, true);
  // the user can change the keys in about:addons at any time
  window.addEventListener("focus", loadShortcuts);
}

// the page goes away (a link, a reload): the paragraphs already in speechd
// would be read on with no panel to stop them, and the other tabs would
// show "reading" for good
window.addEventListener("pagehide", () => {
  if (reader.active || reader.sent.length)
    stop();
});

/* the panel is on by default; both settings and the panel's place follow
 * changes made in any tab */
function applySettings(s = {}) {
  if (retired || window !== window.top)
    return;
  if (s.buttons !== false) hoverStart(); else hoverStop();
  if (s.panel !== false) panelShow(); else panelHide();
}
function textSettings(s = {}) {
  readFootnotes = !!s.footnotes;
  linkWord = s.links === "word";
  linkMax = s.linkLimit && s.linkMax > 0 ? s.linkMax : 0;
  readTables = !!s.tables;
  readFrames = s.frames !== false;
  sectionWord = !!s.sectionWord;
  captions = s.captions === "plain" || s.captions === "skip" ? s.captions : "mark";
  hover.blocks = null;              // the article may be another now
}
const settingsLoaded = browser.storage.local.get("settings").then((r) => {
  textSettings(r.settings);
  applySettings(r.settings);
}).catch(() => applySettings());
browser.storage.onChanged.addListener((changes) => {
  if (changes.settings) {
    const o = changes.settings.oldValue || {}, n = changes.settings.newValue || {};
    textSettings(n);
    if (o.buttons !== n.buttons || o.panel !== n.panel)
      applySettings(n);
    if (o.rate !== n.rate && panel.host)
      panelRate();
  }
  const p = changes.panelPos && changes.panelPos.newValue;
  if (p && panel.host && Number.isFinite(p.x) && Number.isFinite(p.y))
    panelClamp(p.x, p.y);
});

/*
 * After the extension is reloaded or updated, Firefox puts a new copy of
 * this script into open pages, but the old copy's panel and ▶ button stay
 * in the page: two panels one over the other. The new copy tells the old
 * one to take its UI away. The event name is the same for every version.
 */
const REPLACE = "speechd-reader-replace";
let retired = false;
document.dispatchEvent(new CustomEvent(REPLACE));
document.addEventListener(REPLACE, function retire() {
  document.removeEventListener(REPLACE, retire);
  retired = true;
  try {
    stop(false);
    pickerEnd();
    hoverStop();
    panelHide();
  } catch (e) {
    // the old copy's extension APIs are gone
  }
});
// also what an old copy without this left (and what failed above)
for (const el of document.querySelectorAll(".speechd-reader-ui"))
  el.remove();

window.__speechdReader = {act, collectUnits, articleUnits, pageUnits, sentencesOf, unitText};
})();
