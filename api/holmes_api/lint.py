"""Store lint: rules that can fire together with opposite conclusions.

    python -m holmes_api.lint            # from api/

For every pair `if A then x Q` / `if B then x not Q`, the two bodies are joined; if the join holds no literal together
with its negation (directly, or after one closure step through the store), some thing can satisfy both and the store
then says both Q and not Q about it. The referee answers `true` whenever Q is derivable, so such a pair silently
decides cases. Fix it by giving the general rule its exception (`... and x not is-painted then x rusts .`).
Single-variable rules only; two-thing rules (x, y) are skipped.
"""

from __future__ import annotations

import sys

from .solver import load_store


def _parse(rule: str):
    w = rule.split()
    if w[0] != "if" or "then" not in w or "y" in w or "z" in w:
        return None
    i = w.index("then")
    body, head = " ".join(w[1:i]), w[i + 1:-1]
    lits = []
    for part in body.split(" and "):
        p = part.split()
        if p[0] != "x":
            return None
        lits.append((p[1] != "not", p[-1]))
    if head[0] != "x":
        return None
    return lits, (head[1] != "not", head[-1])


def conflicts(lines: list[str]) -> list[tuple[str, str]]:
    rules = [(r, p) for r in lines if (p := _parse(r))]
    implied = {}          # one closure step: what a single literal gives on its own
    for r, (body, head) in rules:
        if len(body) == 1:
            implied.setdefault(body[0], set()).add(head)
    out = []
    pos = [(r, b) for r, (b, (s, q)) in rules if s]
    neg = {}
    for r, (b, (s, q)) in rules:
        if not s:
            neg.setdefault(q, []).append((r, b))
    for r1, (b1, (s1, q1)) in rules:
        if not s1:
            continue
        for r2, b2 in neg.get(q1, []):
            joined = set(b1) | set(b2)
            for lit in list(joined):
                joined |= implied.get(lit, set())
            if not any((not s, w) in joined for s, w in joined):
                out.append((r1, r2))
    return out


def main() -> None:
    store = load_store()
    found = conflicts(store.lines)
    for a, b in found:
        print(f"CONFLICT\n  {a}\n  {b}")
    print(f"{len(found)} conflicting pairs in {len(store.lines)} rules")
    sys.exit(1 if found else 0)


if __name__ == "__main__":
    main()
