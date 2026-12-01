"""Turn the sherlock repo into the site's data. Run it whenever results.md, idea.md or the store changes:

    python sync/sync.py                 # everything, re-solving the example cases with the real model
    python sync/sync.py --no-model      # keep the last solved examples (no GPU, or the model is busy training)

Reads   sherlock/results.md       -> one casebook page per section (the submodule's pinned commit) (site/src/content/cases/NNN.md)
        sherlock/idea.md §0       -> the roadmap's steps and bars (site/src/data/roadmap.json)
        git log of the submodule  -> each section's date, the commit count, last update
        ~/sherlock/runs (HOLMES_RUNS) -> the checkpoint that solves the examples
        sync/overrides.toml       -> status, chapters, chart numbers, what to publish
        sync/examples.toml        -> example cases, solved by Holmes (site/src/data/examples.json)
        api/store/*.txt           -> the store browser (site/src/data/store.json), English phrases (phrases.json)
        sync/results.toml         -> the results pages' tables, curves and model cards (site/src/data/results.json)
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tomllib
from datetime import date
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent
# The research as published: the sherlock submodule's pinned commit. Move the pin to publish newer research:
#   git submodule update --remote sherlock && python sync/sync.py
REPO = Path(os.environ.get("HOLMES_REPO", SITE / "sherlock")).expanduser()
DATA = SITE / "site/src/data"
CASES = SITE / "site/src/content/cases"

sys.path.insert(0, str(SITE / "api"))


def git(*args: str) -> str:
    return subprocess.run(["git", "-C", str(REPO), *args], capture_output=True, text=True, check=True).stdout


# ---------- results.md -> cases ----------

HEAD = re.compile(r"^## (\d+)\. (.+)$")
PASS = re.compile(r"\bPASS(?:ES|ED)?\b|\bpass(?:es|ed)?\b", re.I)
FAIL = re.compile(r"\bFAIL(?:S|ED)?\b|\bfails?\b|did not work|collapses?\b", re.I)


def verdict(title: str) -> str:
    p, f = bool(PASS.search(title)), bool(FAIL.search(title))
    return "mixed" if p and f else "pass" if p else "fail" if f else "finding"


def plain(md: str) -> str:
    md = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", md)
    md = re.sub(r"\*\*|__", "", md)
    md = re.sub(r"(?<![\w])[_*]([^_*]+)[_*](?![\w])", r"\1", md)     # _italics_ and *italics*
    return " ".join(md.split())


FINDING = re.compile(r"^\d+\. \*\*(.+?)\*\*", re.M)


def summary(body: str, limit: int = 320) -> str:
    """The section's numbered findings (`65. **The translator is safe and the gap is silent.**`) read best: they are
    the log's own plain-language claims. Without any, the first paragraph that isn't a table, list or setup note."""
    found = [plain(f).rstrip(".") + "." for f in FINDING.findall(body)]
    if found:
        out = found[0]
        for f in found[1:]:
            if len(out) + len(f) + 1 > limit:
                break
            out += " " + f
        return out
    for para in re.split(r"\n\s*\n", body):
        if para.strip().startswith(("**Setup**", "**Decoded")):
            continue
        p = para.strip()
        if p and not p.startswith(("|", "#", "```", "- ", "* ")) and len(p) > 40:
            text = plain(p)
            if len(text) <= limit:
                return text
            cut = text[:limit]
            end = max(cut.rfind(". "), cut.rfind("; "))
            return (cut[: end + 1] if end > limit // 2 else cut.rsplit(" ", 1)[0] + " …").strip()
    return ""


def link_sections(md: str, known: set[int]) -> str:
    """`§49`, `section 13`, `results §55-56` -> links to the casebook pages (relative, so any base path works)."""
    def one(m: re.Match) -> str:
        n = int(m.group(2))
        return f"[{m.group(0)}](../{n}/)" if n in known else m.group(0)
    return re.sub(r"(§\s?|[Ss]ections? )(\d+)", one, md)


def parse_results(text: str) -> list[dict]:
    out, cur = [], None
    for line in text.splitlines():
        m = HEAD.match(line)
        if m:
            cur = {"n": int(m.group(1)), "title": m.group(2).strip().replace("`", ""), "body": []}
            out.append(cur)
        elif line.startswith("## "):
            cur = None            # Caveats, Next: not cases
        elif cur is not None:
            cur["body"].append(line)
    for c in out:
        c["body"] = "\n".join(c["body"]).strip()
    return out


def section_dates(ns: list[int]) -> dict[int, str]:
    dates = {}
    for n in ns:
        log = git("log", "--reverse", "--format=%ad", "--date=short", "-S", f"## {n}. ", "--", "results.md").split()
        if log:
            dates[n] = log[0]
    return dates


def chapter_of(n: int, chapters: list[dict]) -> dict:
    return max((c for c in chapters if c["from"] <= n), key=lambda c: c["from"])


def write_cases(cases: list[dict], ov: dict) -> list[dict]:
    pub = ov["publish"]
    hide = set(pub.get("hide_cases", []))
    cases = [c for c in cases if c["n"] not in hide]
    known = {c["n"] for c in cases}
    dates = section_dates([c["n"] for c in cases])
    CASES.mkdir(parents=True, exist_ok=True)
    for old in CASES.glob("*.md"):
        old.unlink()
    index = []
    for c in cases:
        ch = chapter_of(c["n"], ov["chapter"])
        o = ov.get("case", {}).get(str(c["n"]), {})
        meta = {"n": c["n"], "title": c["title"], "verdict": o.get("verdict", verdict(c["title"])), "chapter": ch["id"],
                "date": dates.get(c["n"], ""), "summary": o.get("summary", summary(c["body"]))}
        body = link_sections(c["body"], known) if pub.get("case_full_text", True) else ""
        front = "\n".join(f"{k}: {json.dumps(v, ensure_ascii=False)}" for k, v in meta.items())
        (CASES / f"{c['n']:03d}.md").write_text(f"---\n{front}\n---\n\n{body}\n")
        index.append(meta)
    return index


# ---------- idea.md §0 -> roadmap ----------

def step_tables(text: str) -> list[list[list[str]]]:
    """Every `| # | Step | ...` table in idea.md, as rows of cells."""
    tables, cur = [], None
    for line in text.splitlines():
        if line.startswith("| # | Step |"):
            cur = []
            tables.append(cur)
            continue
        if cur is not None:
            if not line.startswith("|"):
                cur = None
                continue
            cells = [c.strip() for c in line.strip("|").split("|")]
            if len(cells) >= 4 and not set(cells[0]) <= {"-", " "}:
                cur.append(cells)
    return tables


def parse_roadmap(text: str, ov: dict) -> list[dict]:
    """Release 1's steps: idea.md's step table that holds step 0, with overrides.toml's status and notes."""
    table = next((t for t in step_tables(text) if any(r[0] == "0" for r in t)), [])
    rows = []
    for cells in table:
        num, name, what, bar = cells[:4]
        o = ov.get("roadmap", {}).get(num, {})
        rows.append({"id": num, "name": o.get("name", plain(name)), "what": o.get("what", plain(what)), "bar": o.get("bar", plain(bar)),
                     "status": o.get("status", "planned"), "note": o.get("note", ""), "cases": o.get("cases", [])})
    for extra in ov.get("extra_step", []):
        at = next((i for i, r in enumerate(rows) if r["id"] == extra["after"]), len(rows) - 1)
        rows.insert(at + 1, {k: extra.get(k, "") for k in ("id", "name", "what", "bar", "status", "note")}
                    | {"cases": extra.get("cases", [])})
    return rows


def parse_release2(text: str) -> list[dict]:
    """Release 2's plan: the other step table (the one without step 0). Nothing in it has started."""
    table = next((t for t in step_tables(text) if not any(r[0] == "0" for r in t)), [])
    return [{"id": c[0], "name": plain(c[1]), "what": plain(c[2]), "bar": plain(c[3])} for c in table]


# ---------- examples, solved by the real model ----------

def solve_examples(path: Path) -> tuple[list[dict], dict]:
    from dataclasses import asdict
    from holmes_api.solver import Holmes
    spec = tomllib.loads(path.read_text())["case"]
    h = Holmes()
    out = []
    from holmes_api.solver import CaseError
    for i, c in enumerate(spec):
        try:
            sol = asdict(h.solve(c["facts"], c["question"], key=f"example-{i}"))
        except CaseError as e:
            print(f"  {c['title']}: SKIPPED, {e}")
            continue
        out.append({"title": c["title"], "blurb": c.get("blurb", ""), "hero": c.get("hero", False),
                    "facts": c["facts"], "question": c["question"]} | sol)
        ok = "right" if sol["answer"] == sol["truth"] else "WRONG"
        print(f"  {c['title']}: said {sol['answer']}, truth {sol['truth']} ({ok}), valid {sol['valid']}, {sol['ms']} ms")
    return out, {"run": h.run, "ckpt": h.ckpt, "params": h.params, "device": h.device.type}


# ---------- results.md tables -> the results pages (sync/results.toml picks them) ----------

SEP = re.compile(r"^\|[\s:|-]+\|$")


def cells(row: str) -> list[str]:
    return [c.strip() for c in row.strip().strip("|").split("|")]


def parse_tables(text: str) -> dict[int, list[dict]]:
    """Every table in every numbered section, in order, with the line above it (its caption)."""
    out: dict[int, list[dict]] = {}
    lines, sec, i = text.splitlines(), None, 0
    while i < len(lines):
        m = HEAD.match(lines[i])
        if m:
            sec = int(m.group(1))
        elif lines[i].startswith("## "):
            sec = None
        if sec is not None and lines[i].startswith("|") and i + 1 < len(lines) and SEP.match(lines[i + 1]):
            j = i - 1
            while j > 0 and not lines[j].strip():
                j -= 1
            cap = plain(lines[j]).replace("`", "") if not lines[j].startswith(("|", "#")) else ""
            head, rows, k = cells(lines[i]), [], i + 2
            while k < len(lines) and lines[k].startswith("|"):
                rows.append(cells(lines[k]))
                k += 1
            out.setdefault(sec, []).append({"caption": cap, "head": head, "rows": rows})
            i = k
            continue
        i += 1
    return out


NUM = re.compile(r"-?\d+(?:\.\d+)?")


def first_num(cell: str) -> float | None:
    m = NUM.search(cell.replace("**", ""))
    return float(m.group(0)) if m else None


def build_results(text: str, cases: list[dict]) -> dict:
    spec = tomllib.loads((SITE / "sync/results.toml").read_text())
    tables = parse_tables(text)
    titles = {c["n"]: c["title"] for c in cases}
    verdicts = {c["n"]: c["verdict"] for c in cases}

    def pick(item: dict) -> dict:
        n, t = item["section"], item["table"]
        try:
            tab = tables[n][t]
        except (KeyError, IndexError):
            raise SystemExit(f"results.toml: section {n} has no table {t}")
        want = item.get("caption", "")
        if want and not tab["caption"].lower().startswith(want.lower()):
            raise SystemExit(f"results.toml: section {n} table {t} is captioned {tab['caption'][:60]!r}, not {want!r}")
        return {**{k: v for k, v in item.items() if k != "caption"}, "section_title": titles.get(n, ""),
                "verdict": verdicts.get(n, ""), "head": tab["head"],
                "rows": [[c.replace("**", "").replace("`", "") for c in r] for r in tab["rows"]]}

    def curve(item: dict) -> dict:
        c = pick(item)
        xs, series = [], [{"name": h.replace("**", ""), "points": []} for h in c["head"][1:]]
        for r in c["rows"]:
            x = first_num(r[0])
            if x is None:            # "best val loss" and other non-step rows
                continue
            xs.append(r[0])
            for s, cell in zip(series, r[1:]):
                s["points"].append(first_num(cell))
        c["x"] = xs
        keep = item.get("series")
        c["series"] = [s for s in series if any(p is not None for p in s["points"]) and (not keep or s["name"] in keep)]
        return c

    fails = [c for c in cases if c["verdict"] in ("fail", "mixed")]
    return {
        "benchmarks": [pick(b) for b in spec.get("benchmark", [])],
        "curves": [curve(c) for c in spec.get("curve", [])],
        "failures": [pick(f) for f in spec.get("failure", [])],
        "failed_cases": [{"n": c["n"], "title": c["title"], "verdict": c["verdict"], "summary": c["summary"]} for c in fails],
        "models": [m | {"score_table": pick(m["scores"] | {"caption": ""})} for m in spec.get("model", [])],
    }


# ---------- English phrases -> the chat's plain-English input ----------

def build_phrases(store) -> dict:
    """Each store word said four ways by plain_en (fact, negated fact, question, negated question), with `zed` for the
    thing, so the chat can read a visitor's English back into words. Nothing is trained; it's the same table read
    backwards."""
    from holmes.english.plain_en import Plain
    from holmes_api.solver import ENGLISH
    en = Plain(store.lines, dict(ENGLISH))
    out = {}
    for w in store.words():
        q, nq = f"is zed {w} ?", f"is zed not {w} ?"
        say = [en.line(f"zed {w} .", q), en.line(f"zed not {w} .", q), en.line(q, q)]
        out[w] = [re.sub(r"[.?]$", "", s).lower() for s in say]
    return out


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--no-model", action="store_true", help="keep site/src/data/examples.json as it is")
    a = p.parse_args()

    ov = tomllib.loads((SITE / "sync/overrides.toml").read_text())
    DATA.mkdir(parents=True, exist_ok=True)

    # The pinned commit only (git show HEAD in the submodule): work in progress in ~/sherlock never reaches the site.
    cases = write_cases(parse_results(git("show", "HEAD:results.md")), ov)
    print(f"casebook: {len(cases)} sections")

    roadmap = parse_roadmap(git("show", "HEAD:idea.md"), ov)
    (DATA / "roadmap.json").write_text(json.dumps(roadmap, indent=1, ensure_ascii=False))
    print(f"roadmap: {len(roadmap)} steps")
    r2 = parse_release2(git("show", "HEAD:idea.md"))
    (DATA / "release2.json").write_text(json.dumps(r2, indent=1, ensure_ascii=False))
    print(f"release 2: {len(r2)} steps")

    from holmes_api.solver import load_store
    store = load_store()
    (DATA / "store.json").write_text(json.dumps({"subjects": store.subjects, "words": store.words()}, ensure_ascii=False))
    print(f"store: {len(store.lines)} rules")
    (DATA / "phrases.json").write_text(json.dumps(build_phrases(store), ensure_ascii=False))

    results = build_results(git("show", "HEAD:results.md"), cases)
    (DATA / "results.json").write_text(json.dumps(results, indent=1, ensure_ascii=False))
    print(f"results: {len(results['benchmarks'])} benchmarks, {len(results['curves'])} curves, "
          f"{len(results['failures'])} failure tables, {len(results['models'])} model cards")

    model = None
    if not a.no_model:
        examples, model = solve_examples(SITE / "sync/examples.toml")
        (DATA / "examples.json").write_text(json.dumps(examples, indent=1, ensure_ascii=False))
    elif (DATA / "examples.json").exists():      # keep the saved solutions, refresh what examples.toml says about them
        spec = {c["title"]: c for c in tomllib.loads((SITE / "sync/examples.toml").read_text())["case"]}
        from holmes_api.solver import add_english          # English is worked out from the words, no model needed
        saved = [add_english(e, store.lines) | {"blurb": spec[e["title"]].get("blurb", ""),
                                                "hero": spec[e["title"]].get("hero", False)}
                 for e in json.loads((DATA / "examples.json").read_text()) if e["title"] in spec]
        (DATA / "examples.json").write_text(json.dumps(saved, indent=1, ensure_ascii=False))
    else:
        (DATA / "examples.json").write_text("[]")
    prev = json.loads((DATA / "site.json").read_text()) if (DATA / "site.json").exists() else {}

    counts = {v: sum(c["verdict"] == v for c in cases) for v in ("pass", "fail", "mixed", "finding")}
    site = {
        "model_name": ov["site"]["model_name"],
        "project_name": ov["site"]["project_name"],
        "repo_url": ov["site"]["repo_url"] if ov["publish"].get("repo_link") else None,
        "synced": date.today().isoformat(),
        "repo_updated": git("log", "-1", "--format=%ad", "--date=short").strip(),
        "commits": int(git("rev-list", "--count", "HEAD").strip()),
        "research_commit": git("rev-parse", "--short", "HEAD").strip(),
        "model": model or prev.get("model"),
        "verdicts": counts,
        "chapters": ov["chapter"],
        "cases": cases,
        "charts": ov["charts"],
    }
    (DATA / "site.json").write_text(json.dumps(site, indent=1, ensure_ascii=False))
    print(f"site.json written ({counts})")


if __name__ == "__main__":
    main()
