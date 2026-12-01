// Renders one of Holmes's solutions (from the API, or saved by sync.py) as a case file, in any of the four layers.

export type Layer = "english" | "words" | "holmes" | "slots";
export interface Line { kind: string; words: string; holmes: string; slots: string; english?: string }
export interface Solution {
  case: string; answer: string | null; truth: string; valid: boolean; errors: string[];
  lines: Line[]; case_lines: Line[]; gold: string[]; ms: number; model: string;
  title?: string; blurb?: string;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Baker as it reads best per layer: the slots layer stays raw; the others drop the full stop and the got/ask prefix. */
function show(line: Line, layer: Layer, strip: "got" | "ask" | null = null): string {
  if (layer === "english") return esc(line.english || line.words);    // saved solutions from before plain_en lack it
  const text = line[layer];
  if (layer === "slots") return esc(text);
  let t = text.replace(/\s[.?]$/, "");
  if (strip === "got") t = t.replace(/^got\s/, "");
  if (strip === "ask") t = t.replace(/^ask rules\s/, "");
  // Structure words recede, so the content words carry the line.
  return esc(t).replace(/(?<![\w-])(if|then|and|so|not|is)(?![\w-])/g, '<span class="sw">$1</span>');
}

type Block =
  | { type: "ask"; ask: Line; got: Line[] }
  | { type: "step"; line: Line }
  | { type: "answer"; line: Line }
  | { type: "other"; line: Line };

function blocks(lines: Line[]): Block[] {
  const out: Block[] = [];
  for (const l of lines) {
    if (l.kind === "ask") out.push({ type: "ask", ask: l, got: [] });
    else if (l.kind === "got" && out.length && out[out.length - 1].type === "ask") (out[out.length - 1] as any).got.push(l);
    else if (l.kind === "step") out.push({ type: "step", line: l });
    else if (l.kind === "answer") out.push({ type: "answer", line: l });
    else out.push({ type: "other", line: l });
  }
  return out;
}

const SHOWN = 3;

function blockHtml(b: Block, layer: Layer, stepNo: number, checked = false, right = true): string {
  if (b.type === "ask") {
    const more = b.got.length - SHOWN;
    const gots = b.got.map((g, i) =>
      `<li${i >= SHOWN ? ' class="extra"' : ""}>${show(g, layer, "got")}</li>`).join("");
    const none = b.got.length === 0 ? '<li class="none">nothing on this</li>' : "";
    return `<div class="b ask">
      <div class="who">Holmes asks</div>
      <div class="q">${layer === "english" || layer === "slots" ? "" : '<span class="verb-ask">ask rules</span> '}<b>${show(b.ask, layer, layer === "slots" ? null : "ask")}</b></div>
      <div class="store"><div class="who s">The store returns ${b.got.length || "no"} rule${b.got.length === 1 ? "" : "s"}</div>
        <ul>${gots}${none}</ul>
        ${more > 0 ? `<button type="button" class="more" aria-expanded="false">Show ${more} more</button>` : ""}
      </div></div>`;
  }
  if (b.type === "step")
    return `<div class="b step"><span class="no">${stepNo}</span><span class="t">${show(b.line, layer)}</span>${checked ? '<span class="ck">checks</span>' : ""}</div>`;
  if (b.type === "answer") {
    const a = b.line.words.replace(/^answer\s*:?\s*/, "").replace(/\s\.$/, "");
    const said = layer === "english" && b.line.english ? `<span class="said">${esc(b.line.english)}</span>` : "";
    return `<div class="b answer ${esc(a)} ${right ? "right" : "wrong"}"><span class="who">Answer</span><span class="stamp ${esc(a)}">${esc(a)}</span>${said}</div>`;
  }
  return `<div class="b other">${show(b.line, layer)}</div>`;
}

export function verdictHtml(sol: Solution): string {
  const right = sol.answer === sol.truth;
  const said = sol.answer ?? "nothing";
  return `<div class="verdict">
    <div class="checks">
      <span class="${right ? "ok" : "bad"}">${right ? "right answer" : "wrong answer"}</span>
      <span class="${sol.valid ? "ok" : "bad"}">${sol.valid ? "every line checks" : "a line fails the check"}</span>
    </div>
    <span class="v-text">Holmes said <b>${esc(said)}</b>; the referee derives <b>${esc(sol.truth)}</b>${sol.ms ? `, in ${sol.ms} ms` : ""}.</span>
    ${!sol.valid && sol.errors.length ? `<details><summary>What the checker flagged</summary><ul>${sol.errors.map((e) => `<li><code>${esc(e)}</code></li>`).join("")}</ul></details>` : ""}
  </div>`;
}

/** The whole trace (or its first `visible` blocks) as HTML: used live, and at build time for the page's captures. */
export function traceHtml(sol: Solution, layer: Layer = "english", visible = Infinity, excerpt = false): string {
  const bl = blocks(sol.lines);
  let step = 0;
  const caseHtml = sol.case_lines.map((c) =>
    `<li class="${c.kind}">${show(c, layer)}${c.kind === "question" && layer !== "slots" && layer !== "english" ? " ?" : ""}</li>`).join("");
  const body = bl.slice(0, visible).map((b) => blockHtml(b, layer, b.type === "step" ? ++step : step, sol.valid, sol.answer === sol.truth)).join("");
  return `<div class="tr" data-layer="${layer}">
      <div class="case"><div class="who">The case</div><ol>${caseHtml}</ol></div>
      <div class="lines">${body}</div>
      ${visible >= bl.length ? verdictHtml(sol) : excerpt ? `<p class="cut">the first ${visible} of ${bl.length} moves</p>` : '<div class="thinking" aria-hidden="true"><i></i><i></i><i></i></div>'}
    </div>`;
}

/** "Show N more" on a lookup's rules, anywhere on the page (live traces and the build-time captures). */
export function wireMore(doc: Document = document) {
  doc.addEventListener("click", (e) => {
    const btn = (e.target as Element).closest<HTMLButtonElement>(".tr .more");
    if (!btn) return;
    const store = btn.closest(".store")!;
    const open = store.classList.toggle("open");
    btn.setAttribute("aria-expanded", String(open));
    btn.textContent = open ? "Show fewer" : `Show ${store.querySelectorAll(".extra").length} more`;
  });
}

export interface Player { setLayer(l: Layer): void; stop(): void; done: Promise<void> }

export function renderTrace(root: HTMLElement, sol: Solution, opts: { layer?: Layer; animate?: boolean } = {}): Player {
  let layer: Layer = opts.layer ?? "english";
  let stopped = false;
  const bl = blocks(sol.lines);
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const animate = (opts.animate ?? true) && !reduce;

  const draw = (visible: number) => {
    root.innerHTML = traceHtml(sol, layer, visible);
    const last = root.querySelector(".lines")?.lastElementChild;
    if (animate && last) last.classList.add("fresh");
  };

  let shown = animate ? 0 : bl.length;
  const done = (async () => {
    draw(shown);
    while (animate && shown < bl.length && !stopped) {
      const b = bl[shown];
      await new Promise((r) => setTimeout(r, b.type === "ask" ? 420 : b.type === "step" ? 600 : 400));
      if (stopped) return;
      shown++;
      draw(shown);
    }
  })();

  return {
    setLayer(l) { layer = l; draw(shown); },
    stop() { stopped = true; shown = bl.length; draw(shown); },
    done,
  };
}
