// The one page: the project (About, Roadmap, Casebook, Store as tabs in a side panel that folds to a spine and resizes
// from its edge) beside the chat with Holmes.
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
  if (!api) { uplink.dataset.state = "out"; label.textContent = "Offline, playing saved cases"; return; }
  try {
    const r = await fetch(`${api}/api/health`, { headers: TUNNEL, signal: AbortSignal.timeout(5000) });
    const h = await r.json();
    online = !!h.ok;
    model = String(h.model || "").replace("runs/", "");
    uplink.dataset.state = "in";
    label.textContent = `Online: ${model} on ${h.device === "cuda" ? "GPU" : "CPU"}`;
    uplink.title = `${h.store_lines} rules in the store`;
  } catch {
    online = false;
    uplink.dataset.state = "out";
    label.textContent = "Offline, playing saved cases";
    uplink.title = "The laptop that runs Holmes is asleep or training. Saved cases still play.";
  }
}

// ---------------------------------------------------------------- chat
const nearBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 160;
// Pinned to the bottom unless the reader scrolls up. Decided on scroll, not when content grows: a trace step can add
// more than nearBottom's margin at once, and checking after the growth would wrongly unpin.
let pinned = true;
// Instant, not the feed's smooth scroll (one still under way reads as "scrolled up"); and it sets pinned itself,
// because the scroll event that would say so arrives only after the next message is already added.
const follow = () => { feed.scrollTo({ top: feed.scrollHeight, behavior: "instant" }); pinned = true; };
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
      <span class="src ${source}">${source === "live" ? `● Live from ${esc((model || sol.model || "").replace("runs/", ""))}` : `◇ Saved run of ${esc((sol.model || "").replace("runs/", ""))}`}${label ? `, ${esc(label)}` : ""}</span>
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
  // the first frame is drawn before the observer below exists, so follow it here
  if (track && pinned) follow();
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
  addMessage("you", esc(caseText(ex.facts, ex.question)), `You, replaying “${ex.title}”`);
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

// ---------------------------------------------------------------- tabs (#about, #roadmap, #casebook, #case-51, #store)
const PAGES = ["about", "roadmap", "casebook", "store"];
const panes = $("#panes");
let tab = "";
function selectTab(id: string) {
  if (id === tab) return;
  tab = id;
  $$(".tab").forEach((t) => t.setAttribute("aria-selected", String(t.dataset.open === id)));
  $$<HTMLElement>(".pane").forEach((p) => { p.hidden = p.dataset.pane !== id; });
  panes.scrollTop = 0;
  saved.set("holmes.tab", id);
}
// A link to a page selects its tab and shows the panel: unfolded on a wide screen, the drawer on a phone.
function route() {
  const h = location.hash.slice(1);
  const m = /^case-(\d+)$/.exec(h);
  const id = m ? "casebook" : h;
  if (!PAGES.includes(id)) return;
  selectTab(id);
  if (mobile.matches) setDrawer(true); else if (folded) setFold(false);
  if (id === "casebook") m ? showCase(Number(m[1])) : showList();
}
const open = (id: string) => { if (location.hash !== `#${id}`) location.hash = id; else route(); };
window.addEventListener("hashchange", route);
document.addEventListener("click", (e) => {
  const t = e.target as Element;
  const page = t.closest<HTMLElement>("[data-open]");
  if (page) { e.preventDefault(); open(page.dataset.open!); return; }
  const cell = t.closest<HTMLElement>("[data-case]");
  if (cell) { e.preventDefault(); open(`case-${cell.dataset.case}`); return; }
  const a = t.closest<HTMLAnchorElement>("a[href]");
  const m = a && /casebook\/(\d+)\/?$/.exec(a.getAttribute("href") || "");
  if (m) { e.preventDefault(); open(`case-${m[1]}`); }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && appEl.classList.contains("drawer")) { setDrawer(false); return; }
  const typing = (e.target as Element).closest("input, textarea, select");
  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === "[") { e.preventDefault(); toggleSide(); return; }
  const k = ({ a: "about", r: "roadmap", c: "casebook", s: "store" } as Record<string, string>)[e.key.toLowerCase()];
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
    panes.scrollTop = 0;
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
  $("#store-added").textContent = `Added “${name} ${w.textContent}” to your case`;
});

// ---------------------------------------------------------------- the case file (side panel)
const appEl = $(".app"), side = $("#side"), grip = $("#grip"), foldBtn = $<HTMLButtonElement>("#fold");
const scrim = $("#side-scrim"), openBtn = $<HTMLButtonElement>("#open-side");
const MIN = 300, SPINE = 56;
const maxWidth = () => Math.max(MIN, Math.min(900, window.innerWidth - 420));     // the chat keeps at least 420px
const mobile = matchMedia("(max-width: 820px)");
const saved = {     // a per-visitor convenience only: storage may be missing or blocked
  get(k: string) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* fine without it */ } },
};
const clamp = (w: number) => Math.min(maxWidth(), Math.max(MIN, Math.round(w)));
let width = clamp(Number(saved.get("holmes.side")) || 460);
let folded = saved.get("holmes.fold") === "1";

function paintSide() {
  appEl.style.setProperty("--side", `${width}px`);
  appEl.dataset.fold = folded ? "1" : "0";
  grip.setAttribute("aria-valuenow", String(folded ? SPINE : width));
  grip.setAttribute("aria-valuemax", String(maxWidth()));
  foldBtn.setAttribute("aria-expanded", String(!folded));
  foldBtn.title = folded ? "Unfold the panel  [" : "Fold the panel  [";
  $(".sr", foldBtn).textContent = folded ? "Unfold the panel" : "Fold the panel";
}
function setFold(f: boolean) { folded = f; saved.set("holmes.fold", f ? "1" : "0"); paintSide(); }
function setDrawer(o: boolean) {
  appEl.classList.toggle("drawer", o);
  scrim.hidden = !o;
  openBtn.setAttribute("aria-expanded", String(o));
  if (o) $<HTMLElement>(".tab[aria-selected=true]").focus(); else if (side.contains(document.activeElement)) openBtn.focus();
}
function toggleSide() { if (mobile.matches) setDrawer(!appEl.classList.contains("drawer")); else setFold(!folded); }
foldBtn.addEventListener("click", () => (mobile.matches ? setDrawer(false) : setFold(!folded)));
openBtn.addEventListener("click", () => setDrawer(true));
scrim.addEventListener("click", () => setDrawer(false));
mobile.addEventListener("change", () => setDrawer(false));
// The edge: a drag resizes (and unfolds a folded panel), a click without movement folds or unfolds.
let drag: { x: number; w: number; moved: boolean } | null = null;
grip.addEventListener("pointerdown", (e) => {
  drag = { x: e.clientX, w: folded ? SPINE : width, moved: false };
  grip.setPointerCapture(e.pointerId);
});
grip.addEventListener("pointermove", (e) => {
  if (!drag) return;
  const dx = e.clientX - drag.x;
  if (!drag.moved && Math.abs(dx) < 4) return;
  if (!drag.moved) { drag.moved = true; appEl.classList.add("resizing"); }
  const w = drag.w + dx;
  if (folded && w > MIN * 0.75) folded = false;          // pulled open far enough
  if (!folded && w < MIN * 0.6) folded = true;           // pushed shut
  width = clamp(w);
  paintSide();
});
const endDrag = () => {
  if (!drag) return;
  if (drag.moved) { saved.set("holmes.side", String(width)); saved.set("holmes.fold", folded ? "1" : "0"); }
  else setFold(!folded);
  appEl.classList.remove("resizing");
  drag = null;
};
grip.addEventListener("pointerup", endDrag);
grip.addEventListener("pointercancel", endDrag);
grip.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setFold(!folded); return; }
  const step = e.key === "ArrowRight" ? 16 : e.key === "ArrowLeft" ? -16 : 0;
  if (!step) return;
  e.preventDefault();
  if (folded) { if (step > 0) setFold(false); return; }
  width = clamp(width + step);
  saved.set("holmes.side", String(width));
  paintSide();
});
window.addEventListener("resize", () => { const w = clamp(width); if (w !== width) { width = w; paintSide(); } });
paintSide();

// New case: back to the introduction with an empty composer
$("#new-case").addEventListener("click", () => {
  $$(".msg:not(.intro)", feed).forEach((m) => m.remove());
  feed.scrollTo({ top: 0, behavior: "instant" });
  pinned = true;
  input.value = "";
  input.focus();
});

// ---------------------------------------------------------------- boot
ping();
if (PAGES.includes(location.hash.slice(1)) || /^#case-\d+$/.test(location.hash)) route();
else selectTab(PAGES.includes(saved.get("holmes.tab") || "") ? saved.get("holmes.tab")! : "about");
const demo = Number($("#boot").dataset.demo);
if (demo >= 0) setTimeout(() => playSaved(demo, false), 700);
