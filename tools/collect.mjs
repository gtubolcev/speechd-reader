#!/usr/bin/env node
// What the extension would send to speech, without sound and without
// speech-dispatcher: opens pages in a headless Firefox (WebDriver BiDi),
// runs content/reader.js there with a stand-in for the extension APIs and
// prints one JSON line per utterance: {url, mode, lang, parts}.
//
//   node collect.mjs --work DIR [--mode article|page|both] [--footnotes]
//                    [--links word|N] [--tables] [--section-word] URL...

import {spawn} from "node:child_process";
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const EXT = join(dirname(fileURLToPath(import.meta.url)), "..", "extension");
const LOAD_TIMEOUT = 60000, READ_TIMEOUT = 120000, PAUSE = 2000;

const args = process.argv.slice(2);
let work = null, mode = "both", footnotes = false, links = {}, article = {};
const urls = [];
while (args.length) {
  const a = args.shift();
  if (a === "--work") work = resolve(args.shift());
  else if (a === "--mode") mode = args.shift();
  else if (a === "--footnotes") footnotes = true;
  else if (a === "--tables") article.tables = true;
  else if (a === "--section-word") article.sectionWord = true;
  else if (a === "--links") {
    const v = args.shift();
    links = v === "word" ? {links: "word"} : {linkLimit: true, linkMax: Number(v)};
  }
  else urls.push(a);
}
if (!work || !urls.length || !["article", "page", "both"].includes(mode)) {
  console.error("usage: collect.mjs --work DIR [--mode article|page|both] [--footnotes] [--links word|N] [--tables] [--section-word] URL...");
  process.exit(2);
}

// The extension APIs reader.js uses. Speech "ends" at once. The language is
// told by the letters alone: Firefox's detector is not available to pages.
const STUB = `
var captured = [], handler = null, finish = null;
var browser = {
  i18n: {
    getMessage: (k) => k,
    detectLanguage: async (t) => {
      const ru = (t.match(/[а-яё]/gi) || []).length, en = (t.match(/[a-z]/gi) || []).length;
      if (!ru && !en)
        return {isReliable: false, languages: []};
      return {isReliable: true, languages: [{language: ru >= en ? "ru" : "en", percentage: 100}]};
    },
  },
  runtime: {
    sendMessage: async (m) => {
      if (m.type === "speak") {
        captured.push({lang: m.lang, parts: [...m.parts]});
        setTimeout(() => handler({type: "event", event: "end", id: m.id}), 0);
      } else if (m.type === "done") {
        finish && finish();
      }
      return m.type === "shortcuts" ? [] : undefined;
    },
    onMessage: {addListener: (f) => { handler = f; }},
  },
  storage: {
    local: {get: async () => ({settings: {buttons: false, panel: false, footnotes: ${footnotes}, ...${JSON.stringify({...links, ...article})}}}), set: async () => {}},
    onChanged: {addListener: () => {}},
  },
};
`;

// no silence before headings: a list of stories has hundreds of them
const source = STUB + readFileSync(join(EXT, "lib/Readability.js"), "utf8") + "\n" +
               readFileSync(join(EXT, "content/reader.js"), "utf8")
                 .replace(/const HEADING_PAUSE = \d+;/, "const HEADING_PAUSE = 0;");

const READ = (action) => `(async () => {
  captured.length = 0;
  const done = new Promise((r) => { finish = r; });
  const r = await window.__speechdReader.act({action: "${action}"});
  if (!r.error)
    await done;
  return JSON.stringify(captured);
})()`;

mkdirSync(work, {recursive: true});
// profile and temporary files on disk, never /tmp: profiles are large
const tmp = mkdtempSync(join(work, "firefox."));
const profile = join(tmp, "profile");
mkdirSync(profile);
writeFileSync(join(profile, "user.js"), [
  ["intl.accept_languages", '"ru,en"'],
  ["browser.shell.checkDefaultBrowser", "false"],
  ["datareporting.policy.dataSubmissionEnabled", "false"],
  ["media.autoplay.default", "5"],
  ["media.volume_scale", '"0.0"'],
].map(([k, v]) => `user_pref("${k}", ${v});`).join("\n"));

const firefox = spawn("/usr/lib/firefox/firefox",
  ["--headless", "--no-remote", "--profile", profile, "--window-size=1280,900",
   "--remote-debugging-port", "0"],
  {env: {...process.env, TMPDIR: tmp, HOME: tmp}, stdio: ["ignore", "ignore", "pipe"]});
const exited = new Promise((r) => firefox.on("exit", r));

let ws, nextId = 1;
const waiting = new Map();

function send(method, params, timeout = LOAD_TIMEOUT) {
  const id = nextId++;
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      fail(new Error(method + ": timeout"));
    }, timeout);
    waiting.set(id, (m) => {
      clearTimeout(timer);
      if (m.type === "error") fail(new Error(`${method}: ${m.message}`));
      else ok(m.result);
    });
    ws.send(JSON.stringify({id, method, params}));
  });
}

async function connect() {
  const address = await new Promise((ok, fail) => {
    let err = "";
    const timer = setTimeout(() => fail(new Error("Firefox did not start: " + err)), 30000);
    firefox.stderr.on("data", (d) => {
      err = (err + d).slice(-4000);
      const m = /WebDriver BiDi listening on (ws:\S+)/.exec(err);
      if (m) {
        clearTimeout(timer);
        ok(m[1]);
      }
    });
  });
  ws = new WebSocket(address + "/session");
  await new Promise((ok, fail) => { ws.onopen = ok; ws.onerror = () => fail(new Error("no websocket")); });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    const f = waiting.get(m.id);
    if (f) {
      waiting.delete(m.id);
      f(m);
    }
  };
  await send("session.new", {capabilities: {}});
}

async function evaluate(context, expression, timeout) {
  const r = await send("script.evaluate",
    {expression, target: {context, sandbox: "speechd-reader"}, awaitPromise: true}, timeout);
  if (r.type === "exception")
    throw new Error(r.exceptionDetails.text);
  return r.result.value;
}

let failed = 0;
try {
  await connect();
  const tree = await send("browsingContext.getTree", {});
  const context = tree.contexts[0].context;
  for (const [n, url] of urls.entries()) {
    if (n)
      await new Promise((r) => setTimeout(r, PAUSE));
    try {
      try {
        await send("browsingContext.navigate", {context, url, wait: "complete"});
      } catch (e) {
        if (!e.message.includes("timeout"))
          throw e;
        console.error(`${url}: not fully loaded, reading what there is`);
      }
      await new Promise((r) => setTimeout(r, 1000));
      await evaluate(context, source, LOAD_TIMEOUT);
      for (const m of mode === "both" ? ["article", "page"] : [mode]) {
        const said = JSON.parse(await evaluate(context, READ(m), READ_TIMEOUT));
        for (const u of said)
          process.stdout.write(JSON.stringify({url, mode: m, ...u}) + "\n");
        console.error(`${url} ${m}: ${said.length} utterances`);
      }
    } catch (e) {
      failed++;
      console.error(`${url}: ${e.message}`);
    }
  }
  await send("browser.close", {}, 10000).catch(() => {});
} catch (e) {
  failed = urls.length;
  console.error(e.message);
} finally {
  ws && ws.close();
  const killer = setTimeout(() => firefox.kill("SIGKILL"), 10000);
  firefox.kill();
  await exited;
  clearTimeout(killer);
  rmSync(tmp, {recursive: true, force: true, maxRetries: 10, retryDelay: 500});
}
process.exitCode = failed ? 1 : 0;
