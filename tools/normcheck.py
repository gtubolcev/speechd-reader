#!/usr/bin/env python3
"""Find wrong text normalization in what the extension reads on web pages.

No sound and no speech-dispatcher: collect.mjs takes the text out of the page,
liblinux-tts-text (the modules' own normalizer) rewrites it, plain rules find
what was left unread, and a model (--judge) may look at the rewrites it has
not judged before.

    python3 -I normcheck.py [--judge claude-haiku-5-5] URL...

Mass runs (dump2sent.mjs makes the FILE) judge through the Message Batches
API, which is billed to a Console account (ant auth login, or
ANTHROPIC_API_KEY) and needs the anthropic package:

    python3 -I normcheck.py --sent FILE --judge claude-sonnet-5-6 --batch [--dry-run]
"""
import argparse, ctypes, difflib, fcntl, hashlib, json, os, re, subprocess, sys, time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = "/usr/lib/x86_64-linux-gnu/linux-tts/liblinux-tts-text.so.0"
BATCH = 60              # rewrites in one call of the model
CALLS = 4               # calls at the same time
PER_BATCH = 5000        # requests in one batch (the API takes 100,000 or 256 MB)
POLL = 60               # seconds between looks at a batch

PROMPT = """Ты проверяешь нормализатор текста для синтеза русской речи: он раскрывает числа, \
знаки, сокращения и латиницу в слова. Каждый пункт: номер, кусок исходного текста, где [[так]] \
помечено заменённое место, и после «=>» то, что нормализатор поставил вместо помеченного.
Найди только пункты, где диктор с таким текстом прочитал бы неправильно:
- неверный смысл (буквы прочитаны как римское число, сокращение раскрыто не тем словом);
- неверный падеж, род или число; количественное числительное вместо порядкового или наоборот;
- потерянные или лишние цифры и слова;
- сокращение или знак оставлены нераскрытыми.
Не ошибки: фонетическая запись (ово вместо ого, э вместо е, ё), русская транскрипция иноязычных \
слов, близкая к их произношению, чтение по буквам аббревиатур, которые так и читают, различия \
только в знаках препинания.
Тоже верно: год порядковым числительным и там, где слова «год» нет («М.: Наука, две тысячи пятый»); \
дата в именительном падеже, когда она стоит сама по себе («одиннадцатое ноября»); \
«по состоянию на двенадцатое августа».
Ответь только JSON, без текста вокруг: {"errors":[{"n":номер,"should":"как надо",\
"why":"причина в нескольких словах"}]}. Если ошибок нет: {"errors":[]}."""

# ---------- normalizer ----------

class Normalizer:
    def __init__(self, config, lib=LIB):
        L = self.lib = ctypes.CDLL(lib)
        L.linux_tts_text_new.restype = ctypes.c_void_p
        L.linux_tts_text_new.argtypes = [ctypes.c_char_p]
        L.linux_tts_text_prepare.restype = ctypes.c_void_p
        L.linux_tts_text_prepare.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long,
                                             ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p]
        L.linux_tts_text_string_free.argtypes = [ctypes.c_void_p]
        self.handle = L.linux_tts_text_new(config.encode())

    def __call__(self, text):
        p = self.lib.linux_tts_text_prepare(self.handle, text.encode(), -1, b"ru", 0, None)
        if not p:
            return text
        out = ctypes.string_at(p).decode()
        self.lib.linux_tts_text_string_free(p)
        return out

# ---------- what changed ----------

# the pronunciation respelling of the modules (common/ru-respell.c): the same
# word, not a normalization; both sides are brought to one form
RESPELL = [("солнц", "сонц"), ("чувств", "чуств"), ("здравств", "здраств"),
           ("счастлив", "счаслив"), ("сегодн", "севодн"), ("завистлив", "завислив"),
           ("участлив", "учаслив"), ("совестлив", "совеслив"), ("пожалуйст", "пожалуст"),
           ("конечно", "конешно"), ("скучн", "скушн"), ("нарочно", "нарошно"),
           ("яичниц", "яишниц"), ("дорого", "дорога"), ("настрого", "настрога")]

def canon(word):
    w = word.lower().replace("\u0301", "").replace("ё", "е").replace("э", "е")
    w = re.sub(r"[^\w]+", "", w)
    for written, said in RESPELL:
        w = w.replace(written, said)
    return re.sub(r"([ое])го(ся)?$", lambda m: m[1] + "во" + (m[2] or ""), w)

ORDINAL = re.compile(r"\b([а-яё]*(?:перв|втор|четв[её]рт|пят|шест|седьм|восьм|девят|девяност|"
                     r"десят|дцат|сороков|сот|тысячн|миллионн|нулев|одн))ово\b|"
                     r"\b([а-яё]*треть)ево\b", re.I)

def spelled(text):
    """ordinals back from the pronunciation ("пятово") to the spelling: the
    model took it for a wrong case"""
    return ORDINAL.sub(lambda m: m[1] + "ого" if m[1] else m[2] + "его", text)

def aligned(a, b):
    """difflib opcodes between the words of a and b.  A range ("234—239.") is
    matched by its parts: else its dash, read as a word of its own, takes the
    next dash of the source and the pairs after it shift"""
    parts, owner = [], []
    for n, word in enumerate(a):
        m = re.fullmatch(r"(\W*?[\d.,]+)([—–-])(\d[\d.,]*\W*)", word)
        for part in ((m[1], "—", m[3]) if m else (word,)):
            parts.append(part)
            owner.append(n)
    owner.append(len(a))
    matcher = difflib.SequenceMatcher(None, [canon(w) or w for w in parts],
                                      [canon(w) or w for w in b], autojunk=False)
    ops = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":          # one by one: a run may end inside a word
            ops += [(tag, i1 + k, i1 + k + 1, j1 + k, j1 + k + 1) for k in range(i2 - i1)]
        else:
            ops.append((tag, i1, i2, j1, j2))
    out = []
    for tag, i1, i2, j1, j2 in ops:
        if out:
            last, k1, k2, l1, l2 = out[-1]
            split = k2 > 0 and owner[k2 - 1] == owner[k2]    # mid-word
            if split or (last != "equal" and tag != "equal"):
                out[-1] = ("replace", k1, i2, l1, j2)
                continue
        out.append((tag, i1, i2, j1, j2))
    for tag, i1, i2, j1, j2 in out:
        yield tag, owner[i1], owner[i2 - 1] + 1 if i2 > i1 else owner[i1], j1, j2

def rewrites(source, result):
    """(first, end, new text): words of source that came out differently"""
    a, b = source.split(), result.split()
    for tag, i1, i2, j1, j2 in aligned(a, b):
        if tag == "equal":
            continue
        if i1 == i2 and i1 and j1:          # words added: show what they follow
            i1, j1 = i1 - 1, j1 - 1
        old, new = " ".join(a[i1:i2]), " ".join(b[j1:j2])
        if canon(old) == canon(new) and (canon(old) or not re.search(r"[№§%°×→=+]", old)):
            continue                    # punctuation or spacing only
        yield i1, i2, spelled(new)

def context(words, i1, i2):
    return " ".join(words[max(0, i1 - 4):i1] + ["[[" + " ".join(words[i1:i2]) + "]]"] +
                    words[i2:i2 + 3])

def pair_key(words, i1, i2, new):
    old = " ".join(words[i1:i2])
    # for numbers and abbreviations the neighbours tell case and gender
    # ("5 мая" is not "5 домов"); a name spelled out is the same anywhere
    if not re.search(r"\d|[а-яё]\.|\b[IVXLC]+\b", old):
        return json.dumps(["", old, "", new], ensure_ascii=False)
    near = lambda i: canon(words[i]) if 0 <= i < len(words) else ""
    return json.dumps([near(i1 - 1), old, near(i2), new], ensure_ascii=False)

# ---------- what was left unread (no model needed) ----------

LEFT = [        # first: "пропало" (lost), found by comparing the texts
    ("цифры", re.compile(r"\S*\d\S*")),
    ("латиница", re.compile(r"\S*[A-Za-z]\S*")),
    ("знаки", re.compile(r"\S*(?:[№§%°²³×→←=]|(?<=\w)[:/](?=\w))\S*")),
    # a short word with a period and no new sentence after it
    ("сокращения", re.compile(r"(?<![\w-])(?!(?:ноль|один|одна|два|две|три|пять|семь|сто)\.)"
                              r"[а-яё]{1,4}\.(?=\s*[а-яё0-9),;:–—-])")),
]

def leftovers(result):
    for kind, pattern in LEFT:
        for m in pattern.finditer(result):
            yield kind, m[0], result[max(0, m.start() - 30):m.end() + 30]

# ---------- the model ----------

def question(items):
    """items: [(source with [[mark]], new)]"""
    return "\n".join(f"{n}. {src} => {new or '(ничего)'}" for n, (src, new) in enumerate(items, 1))

def ask(model, items, work):
    """items: [(source with [[mark]], new)]; returns ({n: error}, usage)"""
    text = question(items)
    env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}
    # nothing of the user's setup goes with the request: no CLAUDE.md, hooks,
    # plugins, tools or saved session
    # a model may answer with broken JSON now and then: ask again
    for attempt in range(3):
        r = subprocess.run(
            ["claude", "-p", "--safe-mode", "--model", model, "--effort", "low",
             "--system-prompt", PROMPT,
             "--tools", "", "--strict-mcp-config", "--no-session-persistence",
             "--output-format", "json"],
            input=text, capture_output=True, text=True, timeout=600, cwd=work, env=env)
        try:
            answer = json.loads(r.stdout)
            if answer.get("is_error"):
                raise ValueError(answer.get("result"))
            body = answer["result"]
            errors = json.loads(body[body.index("{"):body.rindex("}") + 1])["errors"]
            errors = {int(e["n"]): e for e in errors}
            break
        except (ValueError, KeyError, TypeError) as e:
            failed = f"{model}: unusable answer: {e}\n{r.stdout[:500]}{r.stderr[:500]}"
    else:
        sys.exit(failed)
    u = answer.get("usage", {})
    usage = Counter(calls=1, usd=answer.get("total_cost_usd", 0),
                    input=u.get("input_tokens", 0) + u.get("cache_creation_input_tokens", 0) +
                          u.get("cache_read_input_tokens", 0),
                    output=u.get("output_tokens", 0),
                    seconds=answer.get("duration_ms", 0) / 1000)
    return errors, usage

def cache_name(model):
    """verdicts are kept per model and wording of the question"""
    return f"{model} {hashlib.sha1(PROMPT.encode()).hexdigest()[:8]}"

def keep(known, keys, errors):
    for n, k in enumerate(keys, 1):
        e = errors.get(n)
        known[k] = None if e is None else {"should": e.get("should", ""), "why": e.get("why", "")}

def judge(model, pairs, cache, work, save):
    """pairs: {key: (source with [[mark]], new)}; returns (how many were new,
    {key: error or None}, usage)"""
    known = cache.setdefault(cache_name(model), {})
    todo = [k for k in pairs if k not in known]
    total = Counter()
    batches = [todo[i:i + BATCH] for i in range(0, len(todo), BATCH)]
    with ThreadPoolExecutor(CALLS) as pool:
        asked = {pool.submit(ask, model, [pairs[k] for k in keys], work): keys
                 for keys in batches}
        failed = None
        for done in as_completed(asked):
            if done.cancelled():
                continue
            try:
                errors, usage = done.result()
            except (Exception, SystemExit) as e:    # the usage limit, as a rule
                failed = failed or e
                for waiting in asked:
                    waiting.cancel()
                continue                            # keep what still comes in
            total += usage
            keep(known, asked[done], errors)
            save()
        if failed:
            raise failed
    return len(todo), {k: known[k] for k in pairs}, total

# ---------- the same through the Message Batches API ----------
# For mass runs: claude -p stops at the 5-hour limit of a subscription.

SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["errors"],
    "properties": {"errors": {"type": "array", "items": {
        "type": "object", "additionalProperties": False, "required": ["n", "should", "why"],
        "properties": {"n": {"type": "integer"}, "should": {"type": "string"},
                       "why": {"type": "string"}}}}},
}

def params(model, items):
    return {"model": model, "max_tokens": 16000, "system": PROMPT,
            "output_config": {"effort": "low",
                              "format": {"type": "json_schema", "schema": SCHEMA}},
            "messages": [{"role": "user", "content": question(items)}]}

def errors_of(message):
    """{item number: error} of an answer, or None when it cannot be used"""
    if message.stop_reason != "end_turn":
        return None
    try:
        text = "".join(b.text for b in message.content if b.type == "text")
        return {int(e["n"]): e for e in json.loads(text)["errors"]}
    except (ValueError, KeyError, TypeError):
        return None

def load(path, default):
    try:
        with open(path) as f:
            return json.load(f)
    except FileNotFoundError:
        return default

def store(path, data):
    """whole or not at all: these files stand for money spent"""
    with open(path + ".new", "w") as f:
        json.dump(data, f, ensure_ascii=False, indent=1)
    os.replace(path + ".new", path)

def api_client():
    try:
        import anthropic
    except ImportError:
        sys.exit("--batch needs the Anthropic SDK: the package 'anthropic' is not installed")
    passing = (anthropic.APIConnectionError, anthropic.RateLimitError,
               anthropic.InternalServerError)
    return anthropic.Anthropic(max_retries=4), passing

def collect_batches(client, passing, cache, work, save, wait):
    """takes the answers of the batches sent, by this run or an earlier one;
    returns how many requests got no usable answer"""
    path = os.path.join(work, "batches.json")
    sent, unusable = load(path, []), 0
    while sent:
        for batch in list(sent):
            try:
                state = client.messages.batches.retrieve(batch["id"])
                if state.processing_status != "ended":
                    continue
                known = cache.setdefault(batch["cache"], {})
                reasons = Counter()
                for r in client.messages.batches.results(batch["id"]):
                    keys = batch["requests"].get(r.custom_id)
                    if keys is None:
                        continue
                    errors = (errors_of(r.result.message)
                              if r.result.type == "succeeded" else None)
                    if errors is None:
                        unusable += 1
                        reasons[r.result.message.stop_reason if r.result.type == "succeeded"
                                else r.result.type] += 1
                        if r.result.type == "errored" and reasons["errored"] == 1:
                            print(f"{batch['id']}: {r.result.error}", file=sys.stderr)
                    else:
                        keep(known, keys, errors)
            except passing as e:
                print(f"{batch['id']}: {e}; trying again", file=sys.stderr)
                continue
            save()                  # first the verdicts, then forget the batch
            sent.remove(batch)
            store(path, sent)
            if reasons:
                print(f"{batch['id']}: no usable answer: {dict(reasons)}", file=sys.stderr)
        if not sent or not wait:
            break
        print(f"waiting for {len(sent)} batch(es), "
              f"{sum(len(b['requests']) for b in sent)} requests", file=sys.stderr, flush=True)
        time.sleep(POLL)
    return unusable

def judge_batch(model, pairs, cache, work, save, wait, max_requests):
    """as judge(); returns (new, {key: error or None}, requests with no answer),
    or None when a batch is still running and @wait is false"""
    path = os.path.join(work, "batches.json")
    known = cache.setdefault(cache_name(model), {})
    client = None
    unusable = 0
    if load(path, []):              # paid for already: take these first
        client, passing = api_client()
        unusable = collect_batches(client, passing, cache, work, save, wait)
        if load(path, []):
            return None
    todo = [k for k in pairs if k not in known]
    groups = [todo[i:i + BATCH] for i in range(0, len(todo), BATCH)]
    if len(groups) > max_requests:
        sys.exit(f"{len(todo)} new rewrites are {len(groups)} requests, more than "
                 f"--max-requests {max_requests}: nothing was sent")
    if groups:
        if client is None:
            client, passing = api_client()
        # one request at once first: a wrong setting or credential shows now,
        # not when the batch has ended
        try:
            first = client.messages.create(**params(model, [pairs[k] for k in groups[0]]))
        except Exception as e:
            sys.exit(f"the API did not take the first request: {e}")
        errors = errors_of(first)
        if errors is None:
            sys.exit(f"the first answer cannot be used (stop reason {first.stop_reason}): "
                     "nothing more was sent")
        keep(known, groups[0], errors)
        save()
        rest = {f"r{i}": keys for i, keys in enumerate(groups[1:], 1)}
        ids = list(rest)
        sent = []
        for i in range(0, len(ids), PER_BATCH):
            part = ids[i:i + PER_BATCH]
            made = client.messages.batches.create(requests=[
                {"custom_id": c, "params": params(model, [pairs[k] for k in rest[c]])}
                for c in part])
            sent.append({"id": made.id, "cache": cache_name(model),
                         "requests": {c: rest[c] for c in part}})
            store(path, sent)
            print(f"sent {made.id}: {len(part)} requests", file=sys.stderr, flush=True)
        if sent:
            unusable += collect_batches(client, passing, cache, work, save, wait)
            if load(path, []):
                return None
    return len(todo), {k: known.get(k) for k in pairs}, unusable

# ---------- the run ----------

def collect(urls, mode, work):
    r = subprocess.run(["node", os.path.join(HERE, "collect.mjs"), "--work", work,
                        "--mode", mode, *urls],
                       stdout=subprocess.PIPE, text=True, timeout=180 * len(urls) + 60)
    if not r.stdout:
        sys.exit("nothing was collected")
    return r.stdout

def quiet(function):
    """the library's GPU probing writes to stdout and stderr"""
    sys.stdout.flush()
    sys.stderr.flush()
    saved = os.dup(1), os.dup(2)
    null = os.open(os.devnull, os.O_WRONLY)
    os.dup2(null, 1)
    os.dup2(null, 2)
    try:
        return function()
    finally:
        os.dup2(saved[0], 1)
        os.dup2(saved[1], 2)
        for fd in (null, *saved):
            os.close(fd)

def cell(s):
    return s.replace("|", "\\|").replace("\n", " ")

def main():
    default_work = os.path.join(HERE, "..", "..", "_tmp", "normcheck")
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("urls", nargs="*", metavar="URL")
    ap.add_argument("--sent", action="append", default=[], metavar="FILE",
                    help="collected before (sent.jsonl), instead of or besides URLs")
    ap.add_argument("--mode", default="both", choices=["article", "page", "both"])
    ap.add_argument("--judge", metavar="MODEL", help="ask this model about new rewrites")
    ap.add_argument("--verify", metavar="MODEL",
                    help="ask a stronger model about what --judge flagged")
    ap.add_argument("--batch", action="store_true",
                    help="judge through the Message Batches API (billed), for mass runs")
    ap.add_argument("--no-wait", action="store_true",
                    help="with --batch: send and leave; run again to take the answers")
    ap.add_argument("--max-requests", type=int, default=1000,
                    help=f"with --batch: send nothing if more requests than this "
                         f"are needed, {BATCH} rewrites each (default %(default)s)")
    ap.add_argument("--dry-run", action="store_true",
                    help="count what the model would be asked, ask nothing")
    ap.add_argument("--config", help="a module's .conf with other Text* settings")
    ap.add_argument("--work", default=default_work, help="results and the verdict cache")
    args = ap.parse_args()
    if not args.urls and not args.sent:
        ap.error("no pages")
    work = os.path.abspath(args.work)
    os.makedirs(work, exist_ok=True)
    lock = open(os.path.join(work, "lock"), "w")    # two runs would pay twice
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit(f"another normcheck is working in {work}")
    started = time.time()

    lines = []
    if args.urls:
        out = collect(args.urls, args.mode, work)
        with open(os.path.join(work, "sent.jsonl"), "w") as f:
            f.write(out)
        lines += out.splitlines()
    for path in args.sent:
        with open(path) as f:
            lines += f.read().splitlines()

    fragments, other = {}, 0            # text -> page it was first seen on
    for line in lines:
        u = json.loads(line)
        if not (u["lang"] or "").startswith("ru"):
            other += len(u["parts"])
            continue
        for part in u["parts"]:
            fragments.setdefault(part, u["url"])

    config = args.config
    if not config:
        config = os.path.join(work, "normcheck.conf")
        with open(config, "w") as f:    # no stress marks: only the words matter
            f.write("TextStress no\nTextNormalizationTimeout 20000\n"
                    "TextNormalizationStartTimeout 30000\n")
    normalizer = quiet(lambda: Normalizer(os.path.abspath(config)))
    results = quiet(lambda: {s: normalizer(s) for s in fragments})

    pairs, seen, left = {}, Counter(), {}
    for source, result in results.items():
        words = source.split()
        gone = {}       # what is not read at all -> where
        for m in re.finditer(r"\([^()]*\d[^()]*\)", source):
            if not canon(quiet(lambda: normalizer(m[0]))):
                gone[m[0]] = f"{source[max(0, m.start() - 60):m.start()]}[[{m[0]}]]" \
                             f"{source[m.end():m.end() + 20]}"
        for i1, i2, new in rewrites(source, result):
            old = " ".join(words[i1:i2])
            # the diff may hand words to a neighbour: ask about them alone
            if not canon(new) and canon(old) and not canon(quiet(lambda: normalizer(old))):
                gone.setdefault(old.strip(".,;:"), context(words, i1, i2))
            key = pair_key(words, i1, i2, new)
            pairs.setdefault(key, (context(words, i1, i2), new))
            seen[key] += 1
        for piece, around in gone.items():
            left.setdefault(("пропало", piece), [0, around])[0] += 1
        for kind, token, around in leftovers(result):
            entry = left.setdefault((kind, token), [0, around])
            entry[0] += 1

    cache_file = os.path.join(work, "verdicts.json")
    cache = load(cache_file, {})
    def save():
        store(cache_file, cache)

    found, notes = {}, []       # key -> error, and what the models did
    if args.dry_run and args.judge:
        known = cache.get(cache_name(args.judge), {})
        todo = sum(k not in known for k in pairs)
        waiting = sum(len(b["requests"]) for b in load(os.path.join(work, "batches.json"), []))
        notes.append(f"Пробный прогон, модели ничего не отправлено: новых замен {todo} "
                     f"из {len(pairs)}, запросов {-(-todo // BATCH)}"
                     + (f"; в отправленных пакетах ждёт запросов: {waiting}." if waiting else "."))
    for model, part in ((args.judge, False), (args.verify, True)):
        if args.dry_run or not model or (part and not args.judge):
            continue
        which = {k: pairs[k] for k in found} if part else pairs
        if args.batch:
            answer = judge_batch(model, which, cache, work, save, not args.no_wait,
                                 args.max_requests)
            if answer is None:
                print(f"the batch is still running: run the same command again\n{work}")
                return
            asked, verdicts, unusable = answer
            how = f"(Batch API); запросов без ответа {unusable}"
        else:
            asked, verdicts, usage = judge(model, which, cache, work, save)
            how = f"; вызовов {usage['calls']}"
        found = {k: e for k, e in verdicts.items() if e}
        notes.append(f"Модель {model} {how}: замен {len(which)}, из них новых {asked}, "
                     f"отмечено {len(found)}.".replace(" ;", ";"))

    # the errors, the most frequent first
    flagged = sorted(found, key=lambda k: -seen[k])
    with open(os.path.join(work, "errors.tsv"), "w") as f:
        for k in flagged:
            source, new = pairs[k]
            row = [str(seen[k]), source, new, found[k]["should"], found[k]["why"]]
            f.write("\t".join(" ".join(c.split()) for c in row) + "\n")

    with open(os.path.join(work, "pairs.tsv"), "w") as f:
        for key, (source, new) in pairs.items():
            f.write(f"{seen[key]}\t{source}\t{new}\n")

    report = ["# Проверка нормализации", ""]
    report += [f"- {u}" for u in (args.urls or args.sent)]
    report += ["", f"Фрагментов: {len(fragments)} (не русских, пропущено: {other}), "
                   f"разных замен: {len(pairs)}.", ""]
    if args.judge:
        report += notes + ["", "## Ошибки по мнению модели", "",
                           "Модель может ошибаться и пропускать: проверять глазами.", "",
                           "| раз | в тексте | получилось | надо | почему |", "|---|---|---|---|---|"]
        for key in flagged:
            source, new = pairs[key]
            e = found[key]
            report.append(f"| {seen[key]} | {cell(source)} | {cell(new)} | {cell(e['should'])} | "
                          f"{cell(e['why'])} |")
        report.append("")
    report += ["## Найдено без модели (пропало или не прочитано)", "",
               "| что | фрагмент | раз | где |", "|---|---|---|---|"]
    order = ["пропало"] + [k for k, _ in LEFT]
    for (kind, token), (n, around) in sorted(left.items(),
                                             key=lambda x: (order.index(x[0][0]), -x[1][0])):
        report.append(f"| {kind} | {cell(token)} | {n} | {cell(around)} |")
    report += ["", f"Все замены: `{os.path.join(work, 'pairs.tsv')}`.", ""]
    path = os.path.join(work, "report.md")
    with open(path, "w") as f:
        f.write("\n".join(report))

    for note in notes:
        print(note)
    print(f"{len(fragments)} fragments, {len(pairs)} rewrites, {len(left)} found by rules, "
          f"{time.time() - started:.1f} s\n{path}")

if __name__ == "__main__":
    main()
