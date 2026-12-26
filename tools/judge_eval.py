#!/usr/bin/env python3
"""How well models find wrong normalizations: judge-gold.tsv, checked by hand.

    python3 -I judge_eval.py MODEL...
"""
import json, os, random, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import normcheck

def main():
    with open(os.path.join(HERE, "judge-gold.tsv")) as f:
        cases = [l.rstrip("\n").split("\t") for l in f if not l.startswith("#")]
    random.Random(1).shuffle(cases)         # right and wrong ones mixed
    bad = sum(c[0] == "bad" for c in cases)
    with tempfile.TemporaryDirectory() as work:
        for model in sys.argv[1:]:
            total, found, missed, false = None, 0, [], []
            for start in range(0, len(cases), normcheck.BATCH):
                part = cases[start:start + normcheck.BATCH]
                errors, usage = normcheck.ask(model, [(c[1], c[2]) for c in part], work)
                total = usage if total is None else total + usage
                for n, (verdict, source, new) in enumerate(part, 1):
                    if verdict == "bad" and n in errors:
                        found += 1
                    elif verdict == "bad":
                        missed.append(f"{source} => {new}")
                    elif n in errors:
                        false.append(f"{source} => {new}   ({errors[n].get('should')}: "
                                     f"{errors[n].get('why')})")
            print(f"== {model}: found {found} of {bad}, false alarms {len(false)} of "
                  f"{len(cases) - bad}; {total['input']} + {total['output']} tokens, "
                  f"${total['usd']:.4f}, {total['seconds']:.0f} s")
            for s in missed:
                print("  missed:", s)
            for s in false:
                print("  false: ", s)

if __name__ == "__main__":
    main()
