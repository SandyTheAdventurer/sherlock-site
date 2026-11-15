"""Holmes behind the site: a case in plain words in, a checked trace out, shown in four layers.

    English       Rex is a dog, so Rex is a mammal.             the visitor's words said as sentences (plain_en)
    plain words   rex is-dog so rex is-mammal .                 what the visitor wrote
    Holmes words  coachman walks-with-a-limp so coachman ... .   the translator's fixed vocabulary
    slots         e48 p110 so e48 p37 .                          the tokens the model actually reads and writes

The model never sees the visitor's words: build_record (sherlock, holmes.make_basics) translates the case onto
Holmes's own words and then into slots, the store answers his `ask rules` lines through the same tables, and the
shelf checker (the referee) judges every line. Nothing here changes how Holmes reasons; it only wires sherlock's
own pieces together and maps the trace back.
"""

from __future__ import annotations

import os
import re
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent.parent
# Code comes from the sherlock submodule (pinned to one research commit); checkpoints from a checkout that has runs/
# (git ignores runs/ and data/, so the submodule never holds them).
REPO = Path(os.environ.get("HOLMES_REPO", SITE / "sherlock")).expanduser()
RUNS = Path(os.environ.get("HOLMES_RUNS", Path.home() / "sherlock")).expanduser()
RUN = os.environ.get("HOLMES_RUN", "runs/s2c-s0")      # s2c: the standing-mix model, passes every bar (results §57)
CKPT = os.environ.get("HOLMES_CKPT", "scored")
# Used when neither the run nor its training data has tokenizer.json (s2c was fetched from the PC without either).
# s2c's data (s1c) copies g1's word list unchanged (utils/mix/build_s1*.py), so g1's file is s2c's.
TOKENIZER = os.environ.get("HOLMES_TOKENIZER", "runs/g1-all-s0/tokenizer.json")
STORE_DIR = Path(os.environ.get("HOLMES_STORE", Path(__file__).resolve().parent.parent / "store"))
DEVICE = os.environ.get("HOLMES_DEVICE", "cuda")      # cuda (default) | cpu | auto (cuda if present, else cpu)

if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))

# Limits on what a visitor may send (the model was trained on cases of about this size).
MAX_LINES = 14
MAX_LINE_CHARS = 120
WORD = re.compile(r"^[a-z0-9][a-z0-9-]*$")
STRUCTURE = {"if", "then", "and", "not", "x", "y", "z", "is", "."}


class CaseError(ValueError):
    """A case the site can't hand to Holmes, with a message fit to show the visitor."""


@dataclass
class Store:
    subjects: dict[str, list[str]]

    @property
    def lines(self) -> list[str]:
        seen, out = set(), []
        for rules in self.subjects.values():
            for r in rules:
                if r not in seen:
                    seen.add(r)
                    out.append(r)
        return out

    def words(self) -> list[str]:
        """Every property and relation word the store knows: what a visitor can usefully say."""
        return sorted({w for r in self.lines for w in r.split() if w not in STRUCTURE})


def load_store(folder: Path = STORE_DIR) -> Store:
    from holmes.caseworld.shelves import parse_rule
    subjects: dict[str, list[str]] = {}
    for f in sorted(folder.glob("*.txt")):
        rules = [l.strip() for l in f.read_text().splitlines() if l.strip() and not l.lstrip().startswith("#")]
        for r in rules:
            try:
                parse_rule(r)
            except Exception as e:            # a bad line must fail at startup, not on a visitor's case
                raise SystemExit(f"{f.name}: can't read rule {r!r}: {e}")
        subjects[f.stem] = rules
    if not subjects:
        raise SystemExit(f"no store files in {folder}")
    return Store(subjects)


def normalise_case(facts: list[str], question: str) -> str:
    """The case as build_record reads it, or CaseError. Accepts lines with or without the final ' .' / ' ?'."""
    rows = []
    for raw in facts:
        line = " ".join(raw.strip().lower().rstrip(" .").split())
        if not line:
            continue
        rows.append(line)
    q = " ".join(question.strip().lower().rstrip(" ?").split())
    if q.startswith("is "):
        q = q[3:]
    if not rows:
        raise CaseError("Give Holmes at least one fact.")
    if not q:
        raise CaseError("Ask Holmes a question, such as `is rex breathes-air ?`.")
    if len(rows) + 1 > MAX_LINES:
        raise CaseError(f"Keep the case to {MAX_LINES - 1} lines or fewer.")
    for line in [*rows, q]:
        if len(line) > MAX_LINE_CHARS:
            raise CaseError(f"Line too long: {line[:40]}...")
        bad = [w for w in line.split() if not WORD.match(w)]
        if bad:
            raise CaseError(f"Words are lowercase letters, digits and hyphens: {bad[0]!r} isn't one.")
    if len(q.split()) not in (2, 3, 4):
        raise CaseError("The question names a thing and a property: `is rex breathes-air ?`, "
                        "`is rex not barks ?` or `is table pushes book ?`.")
    return "\n".join([*(f"{r} ." for r in rows), f"is {q} ?"])


@dataclass
class Line:
    kind: str            # ask | got | step | answer | other
    words: str           # in the visitor's words
    holmes: str          # in Holmes's own words
    slots: str           # as the model wrote or read it
    english: str = ""    # the visitor's words as an English sentence (holmes.english.plain_en)


@dataclass
class Solution:
    case: str
    answer: str | None             # what Holmes said
    truth: str                     # what follows from the case and the store (the referee's closure)
    valid: bool                    # every line of the trace checks
    errors: list[str]
    lines: list[Line] = field(default_factory=list)
    case_lines: list[Line] = field(default_factory=list)   # the case itself, in the four layers
    gold: list[str] = field(default_factory=list)      # the teacher's trace, in the visitor's words
    ms: int = 0
    model: str = ""


def _kind(line: list[str]) -> str:
    if not line:
        return "other"
    if line[0] in ("ask", "got"):
        return line[0]
    if line[0] == "answer":
        return "answer"
    return "step" if "so" in line else "other"


def _split(tokens: list[str]) -> list[list[str]]:
    out, cur = [], []
    for t in tokens:
        cur.append(t)
        if t == ".":
            out.append(cur)
            cur = []
    if cur:
        out.append(cur)
    return out


def _load(root: Path, run: str, ckpt: str, device):
    """sherlock's model and tokenizer for a run, like holmes.evaluate.load, but the tokenizer may come from anywhere:
    the run folder, its training data, or HOLMES_TOKENIZER. A run fetched from another machine (s2c-s0) arrives with
    neither of the last two, and the research repo is not ours to write into."""
    import torch
    from holmes.model import HolmesLM, ModelConfig
    from holmes.tokenizer import Tokenizer
    path = root / run / f"{ckpt}.pt"
    if not path.exists():
        raise SystemExit(f"no checkpoint at {path}: set HOLMES_RUNS to a sherlock checkout with runs/, or HOLMES_RUN/HOLMES_CKPT")
    ck = torch.load(path, map_location=device, weights_only=False)
    if "pretrained" in ck["config"]:
        raise SystemExit(f"{run} is a pretrained-model run; the site serves sherlock's own models only")
    trained_on = root / str(ck["args"]["data"]).replace("\\", "/")
    fallback = (root / Path(TOKENIZER).expanduser()) if TOKENIZER else None     # relative paths are under HOLMES_RUNS
    tried = [root / run / "tokenizer.json", trained_on / "tokenizer.json", fallback]
    words = next((t for t in tried if t and t.exists()), None)
    if words is None:
        raise SystemExit(f"no tokenizer for {run}: tried {[str(t) for t in tried if t]}; set HOLMES_TOKENIZER")
    tok = Tokenizer.load(words)
    if len(tok.vocab) != ck["config"]["vocab_size"]:
        raise SystemExit(f"{words} has {len(tok.vocab)} words, {run} expects {ck['config']['vocab_size']}")
    model = HolmesLM(ModelConfig(**ck["config"])).to(device)
    model.load_state_dict(ck["model"])
    return model, tok


# Where plain_en's guess from a word's shape is wrong for a word in our store. Each value is said as "Rex <value>".
ENGLISH = {
    "is-anaemic": "is anaemic", "is-burnt": "is burnt", "is-freezing": "is freezing",
    "is-tropics": "is in the tropics", "is-left-out": "is left out", "is-stressed-out": "is stressed out",
    "is-wet-outside": "is wet outside",
}


def add_english(sol: dict, store_lines: list[str]) -> dict:
    """Fill every line's `english` from its plain words, in place (also used by sync for saved solutions).
    The case's own rules join the store's, so a visitor's `if x is-dragon ...` reads "dragon" as a kind."""
    from holmes.english.plain_en import Plain
    facts = [l["words"] for l in sol["case_lines"] if l["kind"] != "question"]
    question = next((l["words"] for l in sol["case_lines"] if l["kind"] == "question"), None)
    en = Plain([*store_lines, *(f for f in facts if f.startswith("if "))], dict(ENGLISH))
    for l in [*sol["case_lines"], *sol["lines"]]:
        w = l["words"].split()
        if w[:2] == ["got", "none"]:
            l["english"] = "Nothing."
            continue
        l["english"] = en.line(l["words"], question)
        # plain_en (64af19d) asks about an overridden word ending in out/outside as a relation ("... something?")
        if w[:2] == ["ask", "rules"] and len(w) >= 3 and w[2] in ENGLISH:
            l["english"] = l["english"].replace(" something?", "?")
    return sol


class Holmes:
    """The model, loaded once. solve() is serialised: one 4 GB GPU, one case at a time (each takes about a second)."""

    def __init__(self, runs: Path = RUNS, run: str = RUN, ckpt: str = CKPT, store: Store | None = None,
                 device: str = DEVICE):
        import torch
        self.torch = torch
        if device == "auto":
            device = "cuda" if torch.cuda.is_available() else "cpu"
        if device.startswith("cuda") and not torch.cuda.is_available():
            raise SystemExit("HOLMES_DEVICE is cuda (the default) but no GPU is visible. Check the driver (and, in Docker, "
                             "the NVIDIA Container Toolkit), or set HOLMES_DEVICE=cpu to run slowly on purpose.")
        self.device = torch.device(device)
        self.model, self.tok = _load(runs, run, ckpt, self.device)
        self.model.eval()
        self.run = run
        self.ckpt = ckpt
        self.store = store or load_store()
        self._lock = threading.Lock()
        self.params = sum(p.numel() for p in self.model.parameters())

    def solve(self, facts: list[str], question: str, key: str = "site") -> Solution:
        from holmes.caseworld.shelfcase import check_shelf, reader_for
        from holmes.caseworld.slots import SlotReader
        from holmes.caseworld.translate import PoolFull
        from holmes.data import encode
        from holmes.evaluate import extract_answer, generate, store_responder
        from holmes.make_basics import build_record

        case = normalise_case(facts, question)
        try:
            rec = build_record(case, self.store.lines, f"site/{key}")
        except PoolFull:
            raise CaseError("This case needs more distinct words than Holmes has room for; try a smaller one.")
        except ValueError as e:
            if "the teacher gives" in str(e):     # the store's 8-rule lookups can't reach what closure derives
                raise CaseError("The store is too crowded around these words: its lookups return 8 rules at a time, "
                                "and the rule this case needs isn't among them. This is the open store-scale "
                                "problem; try fewer or more specific facts.")
            raise CaseError(f"Holmes can't read this case: {e}")
        except Exception as e:      # parse_rule and friends raise assorted errors on malformed rules
            raise CaseError(f"Holmes can't read this case ({type(e).__name__}).")

        t0 = time.perf_counter()
        ex = encode(rec, self.tok, "trace")
        prompt = ex.ids[: ex.n_prompt].tolist()
        with self._lock, self.torch.no_grad():
            outs = generate(self.model, [prompt], 512, self.tok.pad, self.tok.eos, self.device, 1,
                            store_responder([rec], self.tok))
        ms = int((time.perf_counter() - t0) * 1000)
        slot_tokens = [self.tok.vocab[i] for i in outs[0] if i not in (self.tok.pad, self.tok.eos)]

        # slots -> Holmes's words, replaying his asks through a fresh store (as the checker does), then -> plain words
        sr = SlotReader(reader_for(rec), rec["slots"], rec["id"])
        holmes_tokens = []
        for line in _split(slot_tokens):
            if line[0] == "ask" and line[-1] == ".":
                sr.respond(line)
            holmes_tokens.extend(line)
        holmes_tokens = [sr.map.to_word.get(t, t) for t in holmes_tokens]
        back = {v: k for k, v in sr.reader.table.items()}
        check = check_shelf(rec, holmes_tokens)

        lines = []
        for s_line, h_line in zip(_split(slot_tokens), _split(holmes_tokens)):
            lines.append(Line(_kind(h_line), " ".join(back.get(w, w) for w in h_line), " ".join(h_line),
                              " ".join(s_line)))
        case_lines = [Line("fact" if not w.startswith("is ") else "question", w, h, sl) for w, h, sl in
                      zip(rec["words_case"].split("\n"), rec["true_case"].split("\n"), rec["case"].split("\n"))]
        answer = extract_answer(holmes_tokens)
        sol = Solution(case=case, answer=answer, truth=rec["answer"], valid=bool(check.valid),
                       errors=[str(e) for e in check.errors][:5], lines=lines, case_lines=case_lines,
                       gold=rec["words_trace"].split("\n"), ms=ms, model=self.run)
        # vars() is each Line's own __dict__, so this fills the dataclasses in place
        add_english({"case_lines": [vars(l) for l in case_lines], "lines": [vars(l) for l in lines]}, self.store.lines)
        return sol
