// The showcase page: the console in the hero (saved cases, your own case, a live solve through the tunnel), the store's
// shelves that add words to your case, and the old in-page links (#case-N, #about, #store) kept working.
import { renderTrace, wireMore, type Layer, type Player, type Solution } from "./trace";
// A free ngrok tunnel answers browsers with a warning page unless this header is sent (harmless anywhere else).
const TUNNEL = { "ngrok-skip-browser-warning": "1" };

const $ = <T extends HTMLElement = HTMLElement>(s: string, root: ParentNode = document) => root.querySelector<T>(s);
const $$ = <T extends HTMLElement = HTMLElement>(s: string, root: ParentNode = document) => [...root.querySelectorAll<T>(s)];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const BASE = import.meta.env.BASE_URL.replace(/\/?$/, "/");

// Old links: a case opens its own page; the old tabs land on their sections.
function oldLinks() {
  const m = /^#case-(\d+)$/.exec(location.hash);
  if (m) location.replace(`${BASE}casebook/${m[1]}/`);
  else if (location.hash === "#about") { history.replaceState(null, "", location.pathname); scrollTo({ top: 0 }); }
}
oldLinks();
window.addEventListener("hashchange", oldLinks);

wireMore();

type Example = Solution & { title: string; facts: string[]; question: string };
const examples: Example[] = JSON.parse($("#examples-data")?.textContent || "[]");
const consoleEl = $("#console");
const input = $<HTMLTextAreaElement>("#input");
const send = $<HTMLButtonElement>("#send");
const uplink = $("#uplink");
const out = $("#out");
const traceOut = $("#trace-out");
const source = $("#source");
const api = consoleEl?.dataset.api || "";
let online = false;
let model = "";
let player: Player | null = null;
let layer: Layer = "english";

const caseText = (facts: string[], question: string) => {
  const q = question.trim().replace(/^is\s+/i, "").replace(/\s*\?$/, "");
  return [...facts.map((f) => f.trim().replace(/\s*\.$/, "")), `is ${q} ?`].join("\n");
};
const norm = (t: string) => t.split("\n").map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean).join("\n");

// ---------------------------------------------------------------- the uplink to the laptop
async function ping() {
  if (!uplink) return;
  const offline = (why: string) => { online = false; uplink.dataset.state = "out"; uplink.textContent = "offline: saved cases replay exactly"; uplink.title = why; };
  if (!api) return offline("This build has no backend address. Saved cases still play.");
  try {
    const r = await fetch(`${api}/api/health`, { headers: TUNNEL, signal: AbortSignal.timeout(5000) });
    const h = await r.json();
    online = !!h.ok;
    model = String(h.model || "").replace("runs/", "");
    uplink.dataset.state = "in";
    uplink.textContent = `live: ${model} on ${h.device === "cuda" ? "gpu" : "cpu"}`;
    uplink.title = `${h.store_lines} rules in the store`;
  } catch {
    offline("The laptop that runs Holmes is asleep or training. Saved cases still play.");
  }
}

// ---------------------------------------------------------------- showing a solve
function show(sol: Solution, label: string, animate = true) {
  if (!traceOut) return;
  player?.stop();
  if (source) source.textContent = label;
  player = renderTrace(traceOut, sol, { layer, animate });
  if (out) out.scrollTop = 0;
}
function note(html: string) {
  player?.stop();
  player = null;
  if (traceOut) traceOut.innerHTML = `<p class="note">${html}</p>`;
}
$$<HTMLButtonElement>(".layers button").forEach((b) => b.addEventListener("click", () => {
  layer = b.dataset.layer as Layer;
  $$(".layers button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  player?.setLayer(layer);
}));

function pick(i: number) {
  const e = examples[i];
  if (!e || !input) return;
  input.value = caseText(e.facts, e.question);
  $$<HTMLButtonElement>(".case-pill").forEach((p) => p.setAttribute("aria-pressed", String(Number(p.dataset.example) === i)));
  show(e, `saved solve of ${(e.model || "").replace("runs/", "")}`);
}
$$<HTMLButtonElement>(".case-pill").forEach((b) => b.addEventListener("click", () => pick(Number(b.dataset.example))));

function parseCase(text: string): { facts: string[]; question: string } | string {
  const lines = text.split(/\n|;|(?<=\S)\s\.\s/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "Give Holmes some facts and a question.";
  let qi = lines.findIndex((l) => l.endsWith("?"));
  if (qi < 0) qi = lines.findIndex((l) => /^is\s/i.test(l));
  if (qi < 0) return "End with a question, such as <code>is rex breathes-air ?</code>";
  const facts = lines.filter((_, i) => i !== qi);
  if (!facts.length) return "He needs at least one fact before the question.";
  return { facts, question: lines[qi] };
}

async function solve(text: string) {
  const parsed = parseCase(text);
  if (typeof parsed === "string") { note(parsed); return; }
  $$<HTMLButtonElement>(".case-pill").forEach((p) => p.setAttribute("aria-pressed", "false"));
  if (!online) {
    // offline, a saved case typed back in still replays
    const i = examples.findIndex((e) => norm(caseText(e.facts, e.question)) === norm(caseText(parsed.facts, parsed.question)));
    if (i >= 0) { pick(i); return; }
    note("Holmes is offline: the laptop he runs on is asleep or training. The saved cases above still replay, exactly as he solved them.");
    return;
  }
  if (send) { send.disabled = true; send.setAttribute("aria-busy", "true"); }
  if (source) source.textContent = `asking ${model}`;
  if (traceOut) traceOut.innerHTML = `<div class="tr"><div class="thinking" aria-label="Holmes is working"><i></i><i></i><i></i></div></div>`;
  try {
    const r = await fetch(`${api}/api/solve`, {
      method: "POST", headers: { "content-type": "application/json", ...TUNNEL },
      body: JSON.stringify(parsed), signal: AbortSignal.timeout(30000),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { note(esc(typeof body.detail === "string" ? body.detail : "Holmes couldn’t take that case.")); return; }
    show(body as Solution, `live solve from ${model}`);
  } catch (x: any) {
    note(x?.name === "TimeoutError" ? "No answer in 30 seconds. He may be busy; try again." : "The connection dropped mid-case. Try again.");
    ping();
  } finally {
    if (send) { send.disabled = false; send.removeAttribute("aria-busy"); }
  }
}

$("#composer")?.addEventListener("submit", (e) => {
  e.preventDefault();
  if (input?.value.trim()) solve(input.value);
});
input?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $<HTMLFormElement>("#composer")?.requestSubmit(); }
});

// "write a case": back to the console, the composer cleared and focused
$$<HTMLAnchorElement>("[data-write]").forEach((a) => a.addEventListener("click", (e) => {
  if (!input) return;
  e.preventDefault();
  $("#try")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  input.value = "";
  $$<HTMLButtonElement>(".case-pill").forEach((p) => p.setAttribute("aria-pressed", "false"));
  input.focus({ preventScroll: true });
}));

// ---------------------------------------------------------------- one solve, three views (all shown without script)
$$("[data-views]").forEach((fig) => {
  const sw = $(".views-switch", fig);
  if (!sw) return;
  sw.hidden = false;
  const pick = (v: string) => {
    $$<HTMLButtonElement>("[data-view]", fig).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === v)));
    $$<HTMLElement>("[data-view-panel]", fig).forEach((p) => { p.hidden = p.dataset.viewPanel !== v; });
  };
  $$<HTMLButtonElement>("[data-view]", fig).forEach((b) => b.addEventListener("click", () => pick(b.dataset.view!)));
  pick("english");
});

// ---------------------------------------------------------------- the store's shelves
$<HTMLInputElement>("#store-search")?.addEventListener("input", (e) => {
  const q = (e.target as HTMLInputElement).value.trim().toLowerCase();
  $$<HTMLDetailsElement>(".shelf").forEach((d) => {
    let any = false;
    $$<HTMLLIElement>("li", d).forEach((li) => { const hit = !q || li.dataset.r!.includes(q); li.hidden = !hit; any ||= hit; });
    d.hidden = !any; d.open = !!q && any;
  });
});
$("#shelves")?.addEventListener("click", (e) => {
  const w = (e.target as Element).closest<HTMLButtonElement>("button.w");
  if (!w || !input) return;
  const rows = input.value.replace(/\s+$/, "").split("\n").filter(Boolean);
  const facts = rows.filter((r) => !r.trim().endsWith("?"));
  const name = (facts[facts.length - 1] || "").split(" ")[0] || "it";
  const q = rows.find((r) => r.trim().endsWith("?"));
  input.value = [...facts, `${name} ${w.textContent}`, ...(q ? [q] : [])].join("\n");
  const added = $("#store-added");
  if (added) added.innerHTML = `Added <code>${esc(`${name} ${w.textContent}`)}</code> to your case. <a href="#try">Solve it</a>`;
});

// ---------------------------------------------------------------- boot: the console replays its opening case
ping();
const demo = Number($("#boot")?.dataset.demo ?? -1);
if (demo >= 0 && examples[demo]) setTimeout(() => show(examples[demo], `saved solve of ${(examples[demo].model || "").replace("runs/", "")}`), 600);
