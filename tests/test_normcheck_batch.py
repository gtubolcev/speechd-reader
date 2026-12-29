# Copyright (C) 2026 Grigory Tuboltsev
# SPDX-License-Identifier: MIT
"""The Batch API judge of tools/normcheck.py with a stand-in for the API:
nothing is sent. python3 tests/test_normcheck_batch.py"""
import json, os, sys, tempfile
from types import SimpleNamespace as NS

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "tools"))
import normcheck

normcheck.BATCH, normcheck.PER_BATCH, normcheck.POLL = 2, 2, 0

def answer(params, stop="end_turn"):
    """flags every item whose replacement is "плохо\""""
    text = params["messages"][0]["content"]
    errors = [{"n": int(line.split(".")[0]), "should": "хорошо", "why": "так"}
              for line in text.split("\n") if line.endswith("=> плохо")]
    return NS(stop_reason=stop, content=[NS(type="thinking"),
                                         NS(type="text", text=json.dumps({"errors": errors}))])

class Api:
    def __init__(self):
        self.created, self.sync, self.ended, self.broken = {}, 0, True, {}
        self.messages = NS(create=self.one, batches=NS(
            create=self.create, retrieve=self.retrieve, results=self.results))

    def one(self, **params):
        assert params["model"] == "m" and params["output_config"]["effort"] == "low"
        self.sync += 1
        return answer(params)

    def create(self, requests):
        ident = f"b{len(self.created)}"
        self.created[ident] = requests
        return NS(id=ident)

    def retrieve(self, ident):
        return NS(processing_status="ended" if self.ended else "in_progress")

    def results(self, ident):
        for r in reversed(self.created[ident]):     # in any order
            kind = self.broken.get(r["custom_id"])
            if kind == "errored":
                result = NS(type="errored", error="overloaded")
            else:
                result = NS(type="succeeded",
                            message=answer(r["params"], kind or "end_turn"))
            yield NS(custom_id=r["custom_id"], result=result)

PAIRS = {f"k{i}": (f"слово [[{i}]]", "плохо" if i % 3 == 0 else "ладно") for i in range(9)}
BAD = {"k0", "k3", "k6"}

def run(work, api, wait=True, limit=100, pairs=PAIRS):
    normcheck.api_client = lambda: (api, (ConnectionError,))
    path = os.path.join(work, "verdicts.json")
    cache = normcheck.load(path, {})
    return normcheck.judge_batch("m", pairs, cache, work,
                                 lambda: normcheck.store(path, cache), wait, limit)

def flagged(verdicts):
    return {k for k, e in verdicts.items() if e}

# one request at once, the rest in batches; no state left behind
with tempfile.TemporaryDirectory() as work:
    api = Api()
    new, verdicts, unusable = run(work, api)
    assert (new, unusable, api.sync) == (9, 0, 1)
    assert [len(b) for b in api.created.values()] == [2, 2]
    assert flagged(verdicts) == BAD and len(verdicts) == 9
    assert normcheck.load(os.path.join(work, "batches.json"), None) == []
    # all known now: nothing more is sent
    new, verdicts, unusable = run(work, api)
    assert (new, api.sync, len(api.created)) == (0, 1, 2) and flagged(verdicts) == BAD

# sent and left; a later run takes the answers and does not send again
with tempfile.TemporaryDirectory() as work:
    api = Api()
    api.ended = False
    assert run(work, api, wait=False) is None
    assert len(normcheck.load(os.path.join(work, "batches.json"), [])) == 2
    assert run(work, api, wait=False) is None and len(api.created) == 2
    api.ended = True
    new, verdicts, unusable = run(work, api)
    assert (new, unusable, len(api.created), api.sync) == (0, 0, 2, 1)
    assert flagged(verdicts) == BAD

# a failed and a cut-off request stay unknown and are asked again
with tempfile.TemporaryDirectory() as work:
    api = Api()
    api.broken = {"r1": "errored", "r4": "max_tokens"}
    new, verdicts, unusable = run(work, api)
    assert unusable == 2
    api.broken = {}
    new, verdicts, unusable = run(work, api)
    assert (new, unusable) == (3, 0) and flagged(verdicts) == BAD

# more than allowed: nothing is sent
with tempfile.TemporaryDirectory() as work:
    api = Api()
    try:
        run(work, api, limit=4)
    except SystemExit as e:
        assert "5 requests" in str(e)
    else:
        raise AssertionError("sent more than allowed")
    assert (api.sync, api.created) == (0, {})

# the first request refused: no batch
with tempfile.TemporaryDirectory() as work:
    api = Api()
    def refuse(**params):
        raise RuntimeError("invalid x-api-key")
    api.messages.create = refuse
    try:
        run(work, api)
    except SystemExit as e:
        assert "invalid x-api-key" in str(e)
    else:
        raise AssertionError("went on")
    assert api.created == {}

print("normcheck batch: ok")
