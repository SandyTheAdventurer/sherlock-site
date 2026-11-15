"""The site's backend: Holmes on this laptop, reached through the tunnel; the frontend lives on GitHub Pages.

    uvicorn holmes_api.app:app --host 127.0.0.1 --port 8000

Settings (environment):
    HOLMES_REPO      sherlock checkout (default ~/sherlock)        HOLMES_RUN    run folder (default runs/s2c-s0)
    HOLMES_STORE     the store's folder (default api/store)         HOLMES_DEVICE cuda (default) | cpu | auto
    HOLMES_ORIGINS   comma-separated origins allowed by CORS
    HOLMES_RATE      solves per IP per minute (default 20)
    HOLMES_LOG       optional JSONL file of cases asked (case, answer, valid; never IPs)
    HOLMES_TRUST_PROXY  1 to take the client IP from X-Forwarded-For (set when behind nginx / the tunnel)
"""

from __future__ import annotations

import hashlib
import json
import os
import time
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from dataclasses import asdict
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from .solver import MAX_LINES, CaseError, Holmes

ORIGINS = [o.strip() for o in os.environ.get(
    "HOLMES_ORIGINS", "https://sandytheadventurer.github.io,http://localhost:4321,http://127.0.0.1:4321").split(",")
    if o.strip()]
RATE = int(os.environ.get("HOLMES_RATE", "20"))
LOG = os.environ.get("HOLMES_LOG")
TRUST_PROXY = os.environ.get("HOLMES_TRUST_PROXY", "0") == "1"

state: dict[str, Any] = {}


@asynccontextmanager
async def lifespan(_app: FastAPI):
    state["holmes"] = Holmes()
    state["holmes"].solve(["rex is-dog"], "is rex breathes-air ?", key="warmup")   # CUDA kernels compiled now, not on a visitor
    state["started"] = time.time()
    yield
    state.clear()


app = FastAPI(title="Holmes", version="0.1.0", lifespan=lifespan, docs_url="/api/docs", openapi_url="/api/openapi.json")
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["GET", "POST"], allow_headers=["content-type", "ngrok-skip-browser-warning"],
                   max_age=3600)

_hits: dict[str, deque[float]] = defaultdict(deque)


def _client(request: Request) -> str:
    if TRUST_PROXY:
        fwd = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for", "").split(",")[0]
        if fwd.strip():
            return fwd.strip()
    return request.client.host if request.client else "?"


def _limit(request: Request) -> None:
    now, q = time.time(), _hits[_client(request)]
    while q and now - q[0] > 60:
        q.popleft()
    if len(q) >= RATE:
        raise HTTPException(429, "Holmes needs a moment: too many cases from you in the last minute.")
    q.append(now)
    if len(_hits) > 10000:                       # forget idle visitors
        for k in [k for k, v in _hits.items() if not v or now - v[-1] > 60]:
            del _hits[k]


class Case(BaseModel):
    facts: list[str] = Field(..., max_length=MAX_LINES, examples=[["rex is-dog"]])
    question: str = Field(..., max_length=200, examples=["is rex breathes-air ?"])


@app.get("/api/health")
def health():
    h: Holmes = state["holmes"]
    return {"ok": True, "model": h.run, "params": h.params, "device": h.device.type,
            "store_lines": len(h.store.lines), "up_s": int(time.time() - state["started"])}


@app.get("/api/store")
def store():
    h: Holmes = state["holmes"]
    return {"subjects": h.store.subjects, "words": h.store.words()}


@app.post("/api/solve")
def solve(case: Case, request: Request):
    _limit(request)
    h: Holmes = state["holmes"]
    try:
        key = hashlib.sha1(json.dumps([case.facts, case.question]).encode()).hexdigest()[:12]
        sol = h.solve(case.facts, case.question, key=key)
    except CaseError as e:
        raise HTTPException(422, str(e))
    out = asdict(sol)
    if LOG:
        try:
            with open(Path(LOG), "a") as f:
                f.write(json.dumps({"t": int(time.time()), "case": sol.case, "answer": sol.answer, "truth": sol.truth,
                                    "valid": sol.valid}) + "\n")
        except OSError:
            pass
    return out
