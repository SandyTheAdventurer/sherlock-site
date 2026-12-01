# sherlock-site

The public face of **Holmes** (part of the **Sherlock** project): a 7.4M-parameter reasoning model trained from scratch, which looks up what it knows in stores and has every line it writes checked by an exact referee.

- **Frontend**: a static Astro site on GitHub Pages (`site/`).
- **Backend**: a FastAPI service on the laptop, behind the nginx tunnel (`api/`). It runs the real model on visitors' cases.
- **Research**: the `sherlock/` submodule, pinned to one research commit. `sync/sync.py` turns it into site data, so the site follows the research without hand edits, and only research you pin is published.

```
  sherlock/ (submodule, pinned commit)      sherlock-site
  ├─ results.md  ──┐                        ├─ sync/sync.py        reads the submodule, writes site data
  ├─ idea.md §0  ──┼── sync/sync.py ──►     ├─ site/src/data/      site.json, roadmap.json, release2.json, results.json,
                                            │                      examples.json, store.json, phrases.json
  ├─ git log     ──┘                        ├─ site/src/content/   cases/NNN.md, one per results section
  └─ holmes/ (code) ────────────────►       ├─ api/                FastAPI: /api/health, /api/store, /api/solve
  ~/sherlock/runs/s2c-s0 (checkpoint) ──►   │                      (runs/ is git-ignored, so it comes from the checkout)
                                            ├─ api/store/          the site's own knowledge store (curated)
                                            └─ Dockerfile, docker-compose.yml, deploy/
```

## The site

Several pages, each with one job. A top bar links them all, with a light/dark toggle (the system's choice until the visitor picks one).

| Route | What it is | Content from |
|---|---|---|
| `/` | The intro: one line on what Holmes is, a saved solve replaying line by line (with a pause button), the way into the chat, and the other pages (How it works, Roadmap, Results, Store) | `examples.json` (`hero = true` cases) |
| `/chat/` | The chat, with the **casebook** beside it: ready-made cases (`sync/examples.toml`); clicking one sends it to Holmes live, like a typed case. One running thread. Write in **English** or the **case grammar** (a toggle). English is read against the store's own English (`phrases.json`, from `plain_en`), so it understands store words, new kinds ("Rex is a dragon") and words a case's own rule brings ("Every dragon breathes fire"); anything else gets a message naming the sentence. Each user message shows what Holmes was actually given. Each answer opens its full trace in a side panel, in four layers (English, your words, Holmes's words, slots). While the laptop is unreachable, the composer and the casebook are disabled and the chat says "Holmes is offline right now." | the API |
| `/how-it-works/` | The reverse experiment, the path a case takes, one solve in all four layers, the referee catching a real slip, the store (and the store-scale chart), how he learned, and how to write a case | `examples.json`, `site.json` |
| `/results/` | The latest model against every bar, training curves, comparisons, the newest experiments, model cards; `/results/failures/`, `/results/models/<id>/`, and `/results/experiments/` with a page per experiment (`/results/experiments/N/`, readable without JavaScript). Old `/casebook/N/` links forward there | `results.json` (tables copied from results.md, picked in `sync/results.toml`); `results.md` via sync |
| `/roadmap/` | Release 1's steps as a path, then Release 2's plan | `idea.md`'s two step tables + `overrides.toml` |
| `/store/` | Every rule, searchable by shelf; "Use in chat" sends a rule to the chat composer | `api/store/` |

The look comes from a Hallmark custom direction: "every line checked". Archivo for everything people read (stretched wide and heavy for heads), JetBrains Mono only for Baker, one magenta signal for the referee's check, the primary action and focus, on a cool violet-grey ground in light and dark. Tokens live in `site/src/styles/tokens.css`; the stamp at the top of `global.css` records the decisions and waivers. The mark (three trace lines, the last checked) is `site/src/components/Mark.astro` and `site/public/favicon.svg`.

## Updating the site as Holmes moves on

```sh
git submodule update --init                       # once, after cloning
git submodule update --remote sherlock            # pin the latest pushed research commit (or: cd sherlock && git checkout <sha>)
python sync/sync.py              # after moving the pin, a roadmap change or a store edit (re-solves examples on the GPU)
python sync/sync.py --no-model   # same, keeping the saved example solutions (when the GPU is busy training)
cd site && npm run build         # or commit and push: the Pages workflow builds and deploys
```

The pin is the publishing decision: nothing in `~/sherlock` reaches the site until it is pushed and the submodule is moved to it. Code (`holmes/`) for the API and the Docker image comes from the pinned commit too. Checkpoints don't: `runs/` is git-ignored, so they come from `~/sherlock/runs` (`HOLMES_RUNS`). The Pages workflow doesn't check out the submodule; it builds from the committed `site/src/data` and `site/src/content`, so CI never needs access to the private repo.

What sync does automatically: new results sections become experiment pages with a verdict (from the title's PASS/FAIL wording), a date (from git) and a summary (the section's numbered findings). New sections go into the last chapter.

What stays by hand, in `sync/overrides.toml`:
- **Roadmap status** (`[roadmap."4"] status = "active"`), and the cases that decided it.
- **A new chapter** when a new phase starts (`[[chapter]] from = 57 ...`).
- **A verdict or summary** a title gets wrong (`[case."39"] verdict = "mixed"`).
- **Chart numbers** (`[charts.*]`), each with its source.
- **What is public** (`[publish]`): the repo link, full section text, sections to hide.

**Results pages** are picked in `sync/results.toml`: each benchmark, curve, failure table and model card names a results section and the position of a table in it (0 = first), with the start of its caption; sync copies the table from the pinned results.md and stops if the caption no longer matches, so a moved table can't show the wrong numbers. Model card facts are transcribed there, each from the section it cites.

Cases for the chat's casebook and the intro's replay live in `sync/examples.toml` (the intro replays their saved solutions; the casebook runs them live). Every one is shown as Holmes solved it, wrong answers and invalid traces included.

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

Without `PUBLIC_HOLMES_API`, or while the laptop is off, the chat says "Holmes is offline right now" and disables the composer. The API's CORS allows only the Pages origin, so a local dev server shows the chat as offline unless `HOLMES_ORIGINS` includes `http://localhost:4321`.

## Before going public

The site publishes what `[publish]` in `overrides.toml` allows. With the defaults, that is the full text of every results section, but no link to the private repo. Set `case_full_text = false` to publish only titles, verdicts and summaries. `hide_cases` drops sections entirely.
