// The chat page: a health check on the laptop behind the tunnel, the composer (English or the case grammar), one
// running thread, and the side panel that shows an answer's full trace in any of its four layers.
import { traceHtml, wireMore, type Layer, type Solution } from "./trace";
import { readEnglish, readGrammar, grammarOf, type Parsed, type Phrases } from "./english";
import phrases from "../data/phrases.json";

// A free ngrok tunnel answers browsers with a warning page unless this header is sent (harmless anywhere else).
const TUNNEL = { "ngrok-skip-browser-warning": "1" };
const SAY: Record<string, string> = { true: "Yes.", false: "No.", unknown: "Can’t tell." };
const NOTE: Record<Layer, string> = {
  english: "The trace said as sentences.",
  words: "Your own words, in the case grammar.",
  holmes: "Holmes’s fixed vocabulary: the translator renames your words onto his.",
  slots: "The tokens the model actually reads and writes.",
};

const $ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => r.querySelector<T>(s);
const $$ = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = document) => [...r.querySelectorAll<T>(s)];
const plural = (k: number, w: string) => `${k} ${w}${k === 1 ? "" : "s"}`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const main = $("#main")!;
const api = main.dataset.api || "";
const status = $("#status")!;
const thread = $("#thread")!;
const empty = $("#empty");
const form = $<HTMLFormElement>("#composer")!;
const input = $<HTMLTextAreaElement>("#input")!;
const send = $<HTMLButtonElement>("#send")!;
const hint = $("#hint")!;
const panel = $("#panel")!;
const panelBody = $("#panel-body")!;
const layerNote = $("#layer-note")!;

let online = false;
let busy = false;
let mode: "english" | "grammar" = "english";
let layer: Layer = "english";
const solved: Solution[] = [];
let openAt = -1;

wireMore();

// ------------------------------------------------------------ is Holmes awake?
function setOnline(on: boolean, label = "") {
  online = on;
  status.dataset.state = on ? "on" : "off";
  status.textContent = on ? `Holmes is online${label ? `: ${label}` : ""}.` : "Holmes is offline right now.";
  input.disabled = !on;
  send.disabled = !on || busy;
  $$<HTMLButtonElement>(".cb-case").forEach((b) => { b.disabled = !on || busy; });
  if (on && document.activeElement === document.body) input.focus({ preventScroll: true });
}
async function ping() {
  if (!api) return setOnline(false);
  try {
    const r = await fetch(`${api}/api/health`, { headers: TUNNEL, signal: AbortSignal.timeout(6000) });
    const h = await r.json();
    setOnline(!!h.ok, `${String(h.model || "").replace("runs/", "")} on the ${h.device === "cuda" ? "GPU" : "CPU"}`);
  } catch {
    setOnline(false);
  }
}
ping();
setInterval(ping, 60000);

// ------------------------------------------------------------ the composer
const PLACE = { english: "Pingu is a penguin. Does Pingu fly?", grammar: "pingu is-penguin\nis pingu flies ?" };
const HINT = { english: "Facts as sentences, then one question.", grammar: "Facts one a line, then is <thing> <word> ?" };
function setMode(m: typeof mode) {
  mode = m;
  $$<HTMLButtonElement>("[data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === m)));
  input.placeholder = PLACE[m];
  hint.textContent = HINT[m];
  hint.classList.remove("err");
}
$$<HTMLButtonElement>("[data-mode]").forEach((b) => b.addEventListener("click", () => { setMode(b.dataset.mode as typeof mode); input.focus(); }));

// A rule sent over from the store page arrives as a draft in the grammar.
try {
  const draft = sessionStorage.getItem("holmes-draft");
  if (draft) { setMode("grammar"); input.value = draft; sessionStorage.removeItem("holmes-draft"); }
} catch {}

input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); form.requestSubmit(); }
});
input.addEventListener("input", () => { if (hint.classList.contains("err")) { hint.classList.remove("err"); hint.textContent = HINT[mode]; } });

form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (!online || busy) return;
  const text = input.value.trim();
  const parsed = mode === "english" ? readEnglish(text, phrases as Phrases) : readGrammar(text);
  if (typeof parsed === "string") {
    hint.textContent = parsed;
    hint.classList.add("err");
    hint.setAttribute("role", "alert");
    return;
  }
  hint.removeAttribute("role");
  ask(text, parsed);
});

// ------------------------------------------------------------ the thread
function add(html: string, cls: string): HTMLLIElement {
  empty?.remove();
  const li = document.createElement("li");
  li.className = cls;
  li.innerHTML = html;
  thread.append(li);
  li.scrollIntoView({ block: "end", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  return li;
}

async function ask(text: string, parsed: Parsed, from = "") {
  const english = from ? true : mode === "english";
  const shown = english ? esc(text) : `<code class="baker">${esc(text)}</code>`;
  const read = english ? `<p class="read-as"><span>Read as</span><code class="baker">${esc(grammarOf(parsed))}</code></p>` : "";
  add(`${from ? `<p class="from-cb">From the casebook: ${esc(from)}</p>` : ""}<div class="msg">${shown}</div>${read}`, "you");
  if (!from) input.value = "";
  busy = true;
  send.disabled = true;
  $$<HTMLButtonElement>(".cb-case").forEach((b) => { b.disabled = true; });
  send.setAttribute("aria-busy", "true");
  const reply = add(`<div class="msg"><span class="thinking" aria-label="Holmes is working"><i></i><i></i><i></i></span></div>`, "holmes");
  try {
    const r = await fetch(`${api}/api/solve`, {
      method: "POST", headers: { "content-type": "application/json", ...TUNNEL },
      body: JSON.stringify(parsed), signal: AbortSignal.timeout(30000),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      reply.innerHTML = `<div class="msg note">${esc(typeof body.detail === "string" ? body.detail : "Holmes couldn’t take that case.")}</div>`;
      return;
    }
    answer(reply, body as Solution);
  } catch (x: any) {
    reply.innerHTML = `<div class="msg note">${x?.name === "TimeoutError" ? "No answer in 30 seconds. He may be busy; try again." : "The connection dropped mid-case. Try again."}</div>`;
    ping();
  } finally {
    busy = false;
    send.removeAttribute("aria-busy");
    send.disabled = !online;
    $$<HTMLButtonElement>(".cb-case").forEach((b) => { b.disabled = !online; });
  }
}

function answer(li: HTMLLIElement, sol: Solution) {
  const i = solved.push(sol) - 1;
  const right = sol.answer === sol.truth;
  const said = SAY[sol.answer ?? ""] ?? "No answer.";
  const line = sol.lines.find((l) => l.kind === "answer");
  const n = (k: string) => sol.lines.filter((l) => l.kind === k).length;
  li.innerHTML = `<div class="msg">
      <p class="said">${esc(said)}</p>
      ${line?.english ? `<p class="said-why">${esc(line.english)}</p>` : ""}
      <ul class="checks">
        <li class="${right ? "ok" : "bad"}">${right ? "Right answer" : `Wrong: the referee derives ${esc(SAY[sol.truth] ?? sol.truth)}`}</li>
        <li class="${sol.valid ? "ok" : "bad"}">${sol.valid ? "Every line checks" : "A line fails the check"}</li>
      </ul>
      <p class="facts">${plural(n("step"), "step")}, ${plural(n("ask"), "lookup")}${sol.ms ? `, ${sol.ms} ms` : ""}</p>
      <button type="button" class="btn btn--secondary btn--sm" data-open="${i}" aria-controls="panel" aria-expanded="false">Show his reasoning</button>
    </div>`;
  li.dataset.sol = String(i);
  open(i);
  li.scrollIntoView({ block: "end", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

// ------------------------------------------------------------ the casebook: ready-made cases, sent to Holmes live
type Ready = { title: string; facts: string[]; question: string; english: string };
const cases: Ready[] = JSON.parse($("#cases-data")?.textContent || "[]");
const casebook = $("#casebook")!;
const cbToggle = $<HTMLButtonElement>("#cb-toggle")!;
function run(i: number) {
  const c = cases[i];
  if (!c || !online || busy) return;
  $$<HTMLButtonElement>(".cb-case").forEach((b) => b.setAttribute("aria-current", String(Number(b.dataset.case) === i)));
  setDrawer(false);
  ask(c.english, { facts: c.facts, question: c.question }, c.title);
}
function setDrawer(on: boolean) {
  casebook.classList.toggle("open", on);
  cbToggle.setAttribute("aria-expanded", String(on));
}
casebook.addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>(".cb-case");
  if (b) run(Number(b.dataset.case));
});
cbToggle.addEventListener("click", () => setDrawer(!casebook.classList.contains("open")));

// ------------------------------------------------------------ the side panel
function draw() {
  if (openAt < 0) return;
  panelBody.innerHTML = traceHtml(solved[openAt], layer);
  layerNote.textContent = NOTE[layer];
}
function open(i: number) {
  openAt = i;
  panel.hidden = false;
  main.classList.add("has-panel");
  $$<HTMLButtonElement>("[data-open]").forEach((b) => {
    const on = Number(b.dataset.open) === i;
    b.setAttribute("aria-expanded", String(on));
    b.closest("li")?.classList.toggle("open", on);
  });
  draw();
  panelBody.scrollTop = 0;
}
function close() {
  panel.hidden = true;
  main.classList.remove("has-panel");
  const btn = $<HTMLButtonElement>(`[data-open="${openAt}"]`);
  $$<HTMLButtonElement>("[data-open]").forEach((b) => { b.setAttribute("aria-expanded", "false"); b.closest("li")?.classList.remove("open"); });
  openAt = -1;
  btn?.focus();
}
thread.addEventListener("click", (e) => {
  const b = (e.target as Element).closest<HTMLButtonElement>("[data-open]");
  if (!b) return;
  const i = Number(b.dataset.open);
  if (i === openAt && !panel.hidden) close(); else { open(i); $("#panel-close")?.focus(); }
});
$("#panel-close")?.addEventListener("click", close);
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (casebook.classList.contains("open")) { setDrawer(false); cbToggle.focus(); }
  else if (!panel.hidden) close();
});
$$<HTMLButtonElement>("[data-layer]").forEach((b) => b.addEventListener("click", () => {
  layer = b.dataset.layer as Layer;
  $$<HTMLButtonElement>("[data-layer]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  draw();
}));
