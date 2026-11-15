// The one page: a chat with Holmes, and panels (about, roadmap, casebook, store) that slide over it.
import { renderTrace, type Layer, type Player, type Solution } from "./trace";
// A free ngrok tunnel answers browsers with a warning page unless this header is sent (harmless anywhere else).
const TUNNEL = { "ngrok-skip-browser-warning": "1" };

const $ = <T extends HTMLElement = HTMLElement>(s: string, root: ParentNode = document) => root.querySelector<T>(s)!;
const $$ = <T extends HTMLElement = HTMLElement>(s: string, root: ParentNode = document) => [...root.querySelectorAll<T>(s)];
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const BASE = import.meta.env.BASE_URL.replace(/\/?$/, "/");

const examples: (Solution & { title: string; facts: string[]; question: string })[] = JSON.parse($("#examples-data").textContent || "[]");
const caseList: { n: number; title: string }[] = JSON.parse($("#cases-data").textContent || "[]");
const feed = $("#feed");
const input = $<HTMLTextAreaElement>("#input");
const send = $<HTMLButtonElement>("#send");
const uplink = $("#uplink");
const api = uplink.dataset.api || "";
let online = false;
let model = "";

// ---------------------------------------------------------------- uplink
async function ping() {
  const label = $("span", uplink);
  if (!api) { uplink.dataset.state = "out"; label.textContent = "Offline · saved cases"; return; }
  try {
    const r = await fetch(`${api}/api/health`, { headers: TUNNEL, signal: AbortSignal.timeout(5000) });
    const h = await r.json();
    online = !!h.ok;
    model = String(h.model || "").replace("runs/", "");
    uplink.dataset.state = "in";
    label.textContent = `Online · ${model} · ${h.device === "cuda" ? "GPU" : "CPU"}`;
    uplink.title = `${h.store_lines} rules in the store`;
  } catch {
    online = false;
    uplink.dataset.state = "out";
    label.textContent = "Offline · saved cases";
    uplink.title = "The laptop that runs Holmes is asleep or training. Saved cases still play.";
  }
}

// ---------------------------------------------------------------- chat
const nearBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 160;
// instant, not the feed's smooth scroll: a smooth scroll still under way makes nearBottom() false for the next message
const follow = () => { feed.scrollTo({ top: feed.scrollHeight, behavior: "instant" }); };
// Pinned to the bottom unless the reader scrolls up. Decided on scroll, not when content grows: a trace step can add
// more than nearBottom's margin at once, and checking after the growth would wrongly unpin.
let pinned = true;
feed.addEventListener("scroll", () => { pinned = nearBottom(); }, { passive: true });

let quiet = false;     // the opening demo plays without scrolling the introduction away
function addMessage(kind: "you" | "holmes" | "sys", html: string, who?: string): HTMLElement {
  // your own message always comes into view (then Holmes's reply, now near the bottom, follows it)
  const stick = !quiet && (kind === "you" || pinned);
  const el = document.createElement("div");
  el.className = `msg ${kind}`;
  const name = who ?? (kind === "you" ? "You" : kind === "sys" ? "System" : "Holmes");
  const av = kind === "you" ? "Y" : kind === "sys" ? "!" : "H";
  el.innerHTML = `<div class="who">${kind === "you" ? "" : `<span class="av">${av}</span>`}${esc(name)}${kind === "you" ? `<span class="av">${av}</span>` : ""}</div><div class="bubble">${html}</div>`;
  feed.append(el);
  if (stick) follow();
  return el;
}

function caseText(facts: string[], question: string) {
  const q = question.trim().replace(/^is\s+/i, "").replace(/\s*\?$/, "");
  return [...facts.map((f) => f.trim().replace(/\s*\.$/, "")), `is ${q} ?`].join("\n");
}

function holmesReply(sol: Solution, source: "live" | "saved", label = "", track = true): Player {
  const el = addMessage("holmes", `
    <div class="tools">
      <span class="src ${source}">${source === "live" ? `● live · ${esc(model || sol.model)}` : `◇ saved run · ${esc((sol.model || "").replace("runs/", ""))}`}${label ? ` · ${esc(label)}` : ""}</span>
      <div class="layers" role="group" aria-label="What to show">
        <button type="button" data-layer="english" aria-pressed="true" title="Every line said as a plain English sentence">English</button>
        <button type="button" data-layer="words" aria-pressed="false" title="The case as you wrote it">Your words</button>
        <button type="button" data-layer="holmes" aria-pressed="false" title="After the translator: Holmes's own vocabulary">Holmes's words</button>
        <button type="button" data-layer="slots" aria-pressed="false" title="The tokens the model actually reads and writes">Model's view</button>
      </div>
    </div>
    <div class="trace"></div>`);
  const player = renderTrace($(".trace", el), sol, { layer: "english", animate: true });
  $$<HTMLButtonElement>(".layers button", el).forEach((b) => b.addEventListener("click", () => {
    $$(".layers button", el).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    player.setLayer(b.dataset.layer as Layer);
  }));
  // keep the newest lines in view while the trace plays, unless the reader scrolled up
  const obs = new MutationObserver(() => { if (track && pinned) follow(); });
  obs.observe(el, { childList: true, subtree: true });
  player.done.then(() => setTimeout(() => obs.disconnect(), 500));
  return player;
}

function playSaved(i: number, track = true) {
  const ex = examples[i];
  if (!ex) return;
  quiet = !track;
  addMessage("you", esc(caseText(ex.facts, ex.question)), `You · ${ex.title}`);
  holmesReply(ex, "saved", "", track);
  quiet = false;
  if (!track) pinned = false;     // the reader is on the introduction, above the demo
}

function parseCase(text: string): { facts: string[]; question: string } | string {
  const lines = text.split(/\n|;|(?<=\S)\s\.\s/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return "Give me some facts and a question.";
  let qi = lines.findIndex((l) => l.endsWith("?"));
  if (qi < 0) qi = lines.findIndex((l) => /^is\s/i.test(l));
  if (qi < 0) return "End with a question, such as: is rex breathes-air ?";
  const facts = lines.filter((_, i) => i !== qi);
  if (!facts.length) return "I need at least one fact before the question.";
  return { facts, question: lines[qi] };
}

async function solve(text: string) {
  const parsed = parseCase(text);
  if (typeof parsed === "string") { addMessage("sys", esc(parsed)); return; }
  addMessage("you", esc(caseText(parsed.facts, parsed.question)));
  if (!online) {
    addMessage("holmes", `<p>I'm offline right now: the laptop I run on is asleep or training. I can still replay any of the saved cases below, exactly as I solved them.</p>`);
    return;
  }
  send.disabled = true;
  const wait = addMessage("holmes", `<div class="tr"><div class="thinking"><i></i><i></i><i></i></div></div>`);
  try {
    const r = await fetch(`${api}/api/solve`, {
      method: "POST", headers: { "content-type": "application/json", ...TUNNEL },
      body: JSON.stringify(parsed), signal: AbortSignal.timeout(30000),
    });
    const body = await r.json().catch(() => ({}));
    wait.remove();
    if (!r.ok) { addMessage("sys", esc(typeof body.detail === "string" ? body.detail : "I couldn't take that case.")); return; }
    holmesReply(body as Solution, "live");
  } catch (x: any) {
    wait.remove();
    addMessage("sys", x?.name === "TimeoutError" ? "No answer in 30 seconds. I may be busy; try again." : "Lost the uplink mid-case.");
    ping();
  } finally {
    send.disabled = false;
  }
}

$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  const text = input.value;
  if (!text.trim()) return;
  input.value = "";
  solve(text);
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $<HTMLFormElement>("#composer").requestSubmit(); }
});
$$<HTMLButtonElement>("[data-example]").forEach((b) => b.addEventListener("click", () => playSaved(Number(b.dataset.example))));

// ---------------------------------------------------------------- overlays (#about, #roadmap, #casebook, #case-51, #store)
let lastFocus: Element | null = null;
function route() {
  const h = location.hash.slice(1);
  const m = /^case-(\d+)$/.exec(h);
  const id = m ? "casebook" : h;
  $$("[data-ov]").forEach((o) => {
    const open = o.dataset.ov === id;
    if (open && o.hidden) { lastFocus = document.activeElement; o.hidden = false; requestAnimationFrame(() => $<HTMLElement>(".sheet", o).focus()); }
    if (!open && !o.hidden) { o.hidden = true; (lastFocus as HTMLElement | null)?.focus?.(); }
  });
  $$(".menu a").forEach((a) => a.setAttribute("aria-current", String(a.dataset.open === id)));
  document.body.style.overflow = id && document.getElementById(`ov-${id}`) ? "hidden" : "";
  if (id === "casebook") m ? showCase(Number(m[1])) : showList();
}
const open = (id: string) => { if (location.hash !== `#${id}`) location.hash = id; else route(); };
const close = () => { history.pushState("", document.title, location.pathname + location.search); route(); };
window.addEventListener("hashchange", route);
document.addEventListener("click", (e) => {
  const t = e.target as Element;
  if (t.closest("[data-close]")) { e.preventDefault(); close(); return; }
  const cell = t.closest<HTMLElement>("[data-case]");
  if (cell) { e.preventDefault(); open(`case-${cell.dataset.case}`); return; }
  const a = t.closest<HTMLAnchorElement>("a[href]");
  const m = a && /casebook\/(\d+)\/?$/.exec(a.getAttribute("href") || "");
  if (m) { e.preventDefault(); open(`case-${m[1]}`); }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && location.hash) { close(); return; }
  const typing = (e.target as Element).closest("input, textarea, select");
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = { a: "about", r: "roadmap", c: "casebook", s: "store" }[e.key.toLowerCase()];
  if (k) open(k);
});

// ---------------------------------------------------------------- casebook
const list = $(".cb-list"), detail = $(".cb-detail"), doc = $(".cb-detail .doc");
let current = 0;
function showList() { detail.hidden = true; list.hidden = false; }
async function showCase(n: number) {
  current = n;
  list.hidden = true; detail.hidden = false;
  doc.innerHTML = `<p class="muted">Loading case #${n}…</p>`;
  try {
    const html = await (await fetch(`${BASE}casebook/${n}/`)).text();
    const art = new DOMParser().parseFromString(html, "text/html").querySelector(".case-article");
    if (current !== n) return;
    doc.innerHTML = art ? art.innerHTML : `<p>Case #${n} isn't published.</p>`;
    $(".body", $("#ov-casebook")).scrollTop = 0;
  } catch {
    doc.innerHTML = `<p>Couldn't load case #${n}.</p>`;
  }
  const i = caseList.findIndex((c) => c.n === n);
  $<HTMLButtonElement>(".prev", detail).disabled = i <= 0;
  $<HTMLButtonElement>(".next", detail).disabled = i < 0 || i >= caseList.length - 1;
}
$(".back", detail).addEventListener("click", () => open("casebook"));
$(".prev", detail).addEventListener("click", () => { const i = caseList.findIndex((c) => c.n === current); if (i > 0) open(`case-${caseList[i - 1].n}`); });
$(".next", detail).addEventListener("click", () => { const i = caseList.findIndex((c) => c.n === current); if (i < caseList.length - 1) open(`case-${caseList[i + 1].n}`); });
$$<HTMLButtonElement>(".filters button").forEach((b) => b.addEventListener("click", () => {
  const f = b.dataset.f!;
  $$(".filters button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  $$<HTMLElement>(".cb-list .cc").forEach((c) => { c.hidden = f !== "all" && c.dataset.verdict !== f; });
  $$<HTMLElement>(".cb-list .chapter").forEach((s) => { s.hidden = !$$<HTMLElement>(".cc", s).some((c) => !c.hidden); });
}));

// ---------------------------------------------------------------- store
$<HTMLInputElement>("#store-search").addEventListener("input", (e) => {
  const q = (e.target as HTMLInputElement).value.trim().toLowerCase();
  $$<HTMLDetailsElement>(".shelf").forEach((d) => {
    let any = false;
    $$<HTMLLIElement>("li", d).forEach((li) => { const hit = !q || li.dataset.r!.includes(q); li.hidden = !hit; any ||= hit; });
    d.hidden = !any; d.open = !!q && any;
  });
});
$("#shelves").addEventListener("click", (e) => {
  const w = (e.target as Element).closest<HTMLButtonElement>("button.w");
  if (!w) return;
  const rows = input.value.replace(/\s+$/, "").split("\n").filter(Boolean);
  const facts = rows.filter((r) => !r.trim().endsWith("?"));
  const name = (facts[facts.length - 1] || "").split(" ")[0] || "it";
  const q = rows.find((r) => r.trim().endsWith("?"));
  input.value = [...facts, `${name} ${w.textContent}`, ...(q ? [q] : [])].join("\n");
  $("#store-added").textContent = `+ “${name} ${w.textContent}” added to your case`;
});

// ---------------------------------------------------------------- boot
ping();
route();
const demo = Number($("#boot").dataset.demo);
if (demo >= 0 && !location.hash) setTimeout(() => playSaved(demo, false), 700);
