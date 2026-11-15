# syntax=docker/dockerfile:1.7
# Holmes's backend in one self-contained image: the API, the site's store, sherlock's `holmes` package and one checkpoint.
#
# Code from the sherlock submodule (its pinned commit); the checkpoint from a checkout with runs/ (git ignores runs/):
#   git submodule update --init
#   docker compose up -d --build                       # runs/ from ../sherlock (SHERLOCK_RUNS_DIR)
#   docker build --build-context runs=../sherlock -t holmes-api .
#   docker build --build-context runs=../sherlock --build-arg TORCH_INDEX=https://download.pytorch.org/whl/cpu -t holmes-api:cpu .
#
# The image needs nothing from the host at run time, so the same image runs on this laptop, a rented GPU box or a
# CPU-only server. It defaults to the GPU and refuses to start without one; pass HOLMES_DEVICE=cpu (and the CPU
# torch index) to run on CPU on purpose, where a case takes a few seconds instead of under one.

ARG PYTHON=3.14
FROM python:${PYTHON}-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1

# torch first, in its own layer: it is most of the image and changes least.
ARG TORCH_INDEX=https://download.pytorch.org/whl/cu130
ARG TORCH_VERSION=2.12.1
RUN pip install --index-url ${TORCH_INDEX} torch==${TORCH_VERSION}

WORKDIR /app
COPY api/requirements.txt api/requirements.txt
RUN pip install -r api/requirements.txt

# From sherlock: only the code the demo imports (the submodule) and the run it serves (attention-only: no mamba-ssm).
# HOLMES_TOKENIZER: the run's own tokenizer.json, or its training data's when the run folder has none.
ARG HOLMES_RUN=runs/s2c-s0
ARG HOLMES_CKPT=scored
ARG HOLMES_TOKENIZER=runs/g1-all-s0/tokenizer.json
COPY sherlock/holmes /sherlock/holmes
COPY --from=runs ${HOLMES_RUN}/${HOLMES_CKPT}.pt /sherlock/${HOLMES_RUN}/
COPY --from=runs ${HOLMES_TOKENIZER} /sherlock/${HOLMES_RUN}/tokenizer.json

COPY api/ /app/api/

RUN useradd --system --uid 10001 holmes && mkdir -p /var/log/holmes && chown holmes /var/log/holmes
USER holmes
WORKDIR /app/api
ENV HOLMES_REPO=/sherlock HOLMES_RUNS=/sherlock HOLMES_RUN=${HOLMES_RUN} HOLMES_CKPT=${HOLMES_CKPT} HOLMES_STORE=/app/api/store HOLMES_TRUST_PROXY=1 HOLMES_DEVICE=cuda
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health').status==200 else 1)"
# One worker per GPU: the model is loaded per process and solves are serialised inside it.
CMD ["uvicorn", "holmes_api.app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--proxy-headers", "--forwarded-allow-ips", "*"]
