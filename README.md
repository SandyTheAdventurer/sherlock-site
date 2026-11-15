# sherlock-site

The public face of **Holmes** (part of the **Sherlock** project): a 7.4M-parameter reasoning model trained from scratch, which looks up what it knows in stores and has every line it writes checked by an exact referee.

- **Frontend**: a static Astro site on GitHub Pages (`site/`).
- **Backend**: a FastAPI service on the laptop, behind the nginx tunnel (`api/`). It runs the real model on visitors' cases.
- **Research**: the `sherlock/` submodule, pinned to one research commit. `sync/sync.py` turns it into site data, so the site follows the research without hand edits, and only research you pin is published.

```
  sherlock/ (submodule, pinned commit)      sherlock-site
  ├─ results.md  ──┐                        ├─ sync/sync.py        reads the submodule, writes site data
  ├─ idea.md §0  ──┼── sync/sync.py ──►     ├─ site/src/data/      site.json, roadmap.json, examples.json, store.json
  ├─ git log     ──┘                        ├─ site/src/content/   cases/NNN.md, one per results section
  └─ holmes/ (code) ────────────────►       ├─ api/                FastAPI: /api/health, /api/store, /api/solve
  ~/sherlock/runs/s2c-s0 (checkpoint) ──►   │                      (runs/ is git-ignored, so it comes from the checkout)
                                            ├─ api/store/          the site's own knowledge store (curated)
                                            └─ Dockerfile, docker-compose.yml, deploy/
```

## The page

One page: the project on the left, the chat with Holmes on the right.

| Part | What it is | Content from |
|---|---|---|
| Side panel | **About**, **Roadmap**, **Casebook** and **Store** as tabs, read beside the chat. Drag its edge to resize (300 px up to the window less 420 px for the chat); click the edge, the ‹ button or press `[` to fold it to a spine of the page keys, and click a key to open it again. Width, fold and the last tab are remembered per browser. On phones it is a drawer opened with ☰ | below |
| About tab (`#about`, key `A`) | the idea, how it works, two evidence charts | `site.json` |
| Roadmap tab (`#roadmap`, `R`) | each step, its bar, status and evidence | `idea.md` §0 + `overrides.toml` |
| Casebook tab (`#casebook`, `C`; `#case-57` opens one) | every results section with its verdict; filters; a case opens in the tab | `results.md` via sync |
| Store tab (`#store`, `S`) | every rule Holmes can look up; click a word to add it to your case | `api/store/` |
| Chat | Holmes introduces himself and replays a saved case. Visitors write facts and a question; Holmes solves it live through the API, with every lookup and step shown. Each reply reads as plain English by default (`holmes.english.plain_en`; site-side word fixes in `ENGLISH` in `api/holmes_api/solver.py`) and switches to your words, Holmes's words or the model's slot tokens. "New case" clears it | the API; saved cases in `examples.json` when the laptop is off |
| Buttons above the composer | every saved case, replayed exactly as solved (✓ right and valid; ✗ a slip) | `sync/examples.toml` |

Tabs are URL hashes, so links can point at a page or a case. `/casebook/N/` also exists as a standalone page (readable without JavaScript); the casebook tab loads its article from there. The tab pages lay out by the panel's width (container queries), not the window's.

The look: colour by source. Signal yellow is Holmes and anything you press, netrunner cyan is only the store, mint and red are only verdicts. Chakra Petch in sentence case for everything read, JetBrains Mono only for Baker (the model's language). Holmes's trace is a deduction wire: lookups and numbered steps on one rail, ending in the verdict's colour. Dark only. Chart series use darker steps of the same hues (`--s1..3` in `global.css`), checked with the dataviz palette validator against the dark surface.

## Updating the site as Holmes moves on

```sh
git submodule update --init                       # once, after cloning
git submodule update --remote sherlock            # pin the latest pushed research commit (or: cd sherlock && git checkout <sha>)
python sync/sync.py              # after moving the pin, a roadmap change or a store edit (re-solves examples on the GPU)
python sync/sync.py --no-model   # same, keeping the saved example solutions (when the GPU is busy training)
cd site && npm run build         # or commit and push: the Pages workflow builds and deploys
```

The pin is the publishing decision: nothing in `~/sherlock` reaches the site until it is pushed and the submodule is moved to it. Code (`holmes/`) for the API and the Docker image comes from the pinned commit too. Checkpoints don't: `runs/` is git-ignored, so they come from `~/sherlock/runs` (`HOLMES_RUNS`). The Pages workflow doesn't check out the submodule; it builds from the committed `site/src/data` and `site/src/content`, so CI never needs access to the private repo.

What sync does automatically: new results sections become casebook pages with a verdict (from the title's PASS/FAIL wording), a date (from git) and a summary (the section's numbered findings). New sections go into the last chapter.

What stays by hand, in `sync/overrides.toml`:
- **Roadmap status** (`[roadmap."4"] status = "active"`), and the cases that decided it.
- **A new chapter** when a new phase starts (`[[chapter]] from = 57 ...`).
- **A verdict or summary** a title gets wrong (`[case."39"] verdict = "mixed"`).
- **Chart numbers** (`[charts.*]`), each with its source.
- **What is public** (`[publish]`): the repo link, full section text, sections to hide.

Example cases for the hero and the try page live in `sync/examples.toml`. Every one is shown as Holmes solved it, wrong answers and invalid traces included.

## The store

`api/store/*.txt` is the site's own knowledge store: one rule per line in Baker (`if x is-dog then x is-mammal .`). It was seeded from sherlock's `holmes/make_basics.py` stores and `holmes/caseworld/shelf_rules`, and is curated here from now on.

```sh
cd api && python -m holmes_api.lint     # rules that can fire together with opposite conclusions
```

Keep it **small and consistent**. Sherlock's store-scale test shows accuracy falling from 98.5% at 538 rules to chance at 2M, because the needed rule gets crowded out of the 8 each lookup returns. The lint caught 9 conflicts in the seed. The real one: iron + wet → rusts, even when painted. The others were missing facts, such as gold not being iron, and an ostrich not being stated flightless. Cases the lookup cap can't reach are refused with a message that says so.

## Running the backend

Without Docker (uses the global Python, like sherlock):

```sh
cd api && uvicorn holmes_api.app:app --host 127.0.0.1 --port 8000
# or as a service: deploy/holmes-api.service (instructions inside)
```

With Docker (a self-contained image: API, store, the submodule's `holmes` package and the served checkpoint):

```sh
git submodule update --init
docker compose up -d --build          # checkpoint from ../sherlock/runs; SHERLOCK_RUNS_DIR=... to change
```

The GPU reservation needs the NVIDIA Container Toolkit (`nvidia-container-toolkit`, then `sudo nvidia-ctk runtime configure --runtime=docker` and restart docker). Without it the container refuses to start (the GPU is the default). To run on CPU on purpose, set `HOLMES_DEVICE=cpu` and remove the `deploy:` block in `docker-compose.yml`. A case then takes a few seconds instead of under one. For a CPU-only image, pass `TORCH_INDEX=https://download.pytorch.org/whl/cpu`.

Then add `deploy/nginx-holmes.conf` to the nginx server block behind the tunnel.

| Variable | Default | |
|---|---|---|
| `HOLMES_REPO` | `sherlock/` (the submodule) | where the `holmes` code is imported from |
| `HOLMES_RUNS` | `~/sherlock` | a checkout that has `runs/` (checkpoints are git-ignored) |
| `HOLMES_RUN` | `runs/s2c-s0` | which run to serve |
| `HOLMES_CKPT` | `scored` | the checkpoint file's name in the run (`last` for most runs) |
| `HOLMES_TOKENIZER` | `runs/g1-all-s0/tokenizer.json` | used only if neither the run nor its training data has `tokenizer.json`; relative to `HOLMES_RUNS` |
| `HOLMES_STORE` | `api/store` | the store folder |
| `HOLMES_DEVICE` | `cuda` | the GPU by default; startup fails loudly without one. `cpu` to run on CPU on purpose, `auto` to fall back silently |
| `HOLMES_ORIGINS` | the Pages origin + localhost | CORS |
| `HOLMES_RATE` | `20` | solves per visitor per minute |
| `HOLMES_TRUST_PROXY` | `0` (`1` in the image) | read the visitor's IP from `CF-Connecting-IP` / `X-Forwarded-For` |
| `HOLMES_LOG` | unset | JSONL of cases posed (case, answer, valid; never IPs) |

**Serving a newer model.** Point `HOLMES_RUN` (and `HOLMES_CKPT`) at it. The demo path needs a run trained on shelf records in slots, as `g1-all-s0` and `s2c-s0` are. To go back to g1: `HOLMES_RUN=runs/g1-all-s0 HOLMES_CKPT=last`. Re-run `sync.py` so the saved examples come from the same model.

**Scaling.** One process holds the model and solves one case at a time (about 0.1 to 1 s on the 3050). To serve more, run more containers, one per GPU, behind a load balancer. The image needs nothing from the host.

## Frontend

```sh
cd site
npm install
PUBLIC_HOLMES_API=http://127.0.0.1:8000 npm run dev     # http://localhost:4321/sherlock-site/
```

Deploying: push to `main` on GitHub. In Settings → Pages, set the source to GitHub Actions. In Settings → Variables, set `HOLMES_API` to the tunnel's https address. The workflow sets `BASE_PATH=/<repo>/`. For a custom domain or a `<user>.github.io` repo, set `BASE_PATH=/` there.

The tunnel is ngrok: `ngrok http --url=https://yi-unprovidential-unexplainedly.ngrok-free.dev 8000`, with the API run with `HOLMES_TRUST_PROXY=1` so the rate limit counts visitors, not the tunnel. A free ngrok address shows browsers a warning page unless the request carries `ngrok-skip-browser-warning`; the page sends it and the API's CORS allows it. The workflow uses that address when the `HOLMES_API` variable is unset.

Without `PUBLIC_HOLMES_API`, or while the laptop is off, the try page says Holmes is out and plays saved cases.

## Before going public

The site publishes what `[publish]` in `overrides.toml` allows. With the defaults, that is the full text of every results section, but no link to the private repo. Set `case_full_text = false` to publish only titles, verdicts and summaries. `hide_cases` drops sections entirely.
