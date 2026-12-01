// Plain English in, Holmes's case grammar out. Nothing here is trained: it reads the visitor's sentences against the
// same English the site writes for every store word (sync.py's phrases.json, from plain_en), backwards.
//   "Pingu is a penguin. Does Pingu fly?"  ->  facts ["pingu is-penguin"], question "is pingu flies"
//   "Every dragon breathes fire."          ->  "if x is-dragon then x breathes-fire"

export type Phrases = Record<string, [string, string, string]>;   // word -> [fact, negated fact, question], "zed" = the thing
export interface Parsed { facts: string[]; question: string }

const ARTICLE = /^(?:the|a|an)\s+/;
const NAME = "([a-z0-9][a-z0-9-]*)";

function tables(ph: Phrases) {
  const fact = new Map<string, string>(), neg = new Map<string, string>(), ask = new Map<string, string>();
  for (const [w, [f, n, q]] of Object.entries(ph)) {
    fact.set(f.replace(/^zed /, ""), w);
    neg.set(n.replace(/^zed /, ""), w);
    ask.set(q, w);
  }
  return { fact, neg, ask };
}

let cache: { ph: Phrases; t: ReturnType<typeof tables> } | null = null;
const T = (ph: Phrases) => (cache?.ph === ph ? cache.t : (cache = { ph, t: tables(ph) }).t);

const slug = (s: string) => s.trim().replace(/\s+/g, "-");
const kindOf = (noun: string, t: ReturnType<typeof tables>) => t.fact.get(`is a ${noun}`) ?? t.fact.get(`is an ${noun}`) ?? `is-${slug(noun)}`;

/** "breathe" -> "breathes", "fly" -> "flies", "wash" -> "washes": a question's verb back to the fact's form. */
function third(verb: string): string {
  if (/[^aeiou]y$/.test(verb)) return verb.slice(0, -1) + "ies";
  if (/(s|sh|ch|x|z|o)$/.test(verb)) return verb + "es";
  return verb + "s";
}

/** A predicate the case's own rules define (not in the store): "breathes fire" -> breathes-fire, "is fierce" -> is-fierce. */
function ownWord(rest: string): [string, boolean] {
  const m = /^(?:does not|doesn't) ([a-z]+)(.*)$/.exec(rest);
  if (m) return [slug(third(m[1]) + m[2]), true];
  const n = /^is not (?:a |an )?(.+)$/.exec(rest);
  if (n) return [`is-${slug(n[1])}`, true];
  const k = /^is (?:a |an )?(.+)$/.exec(rest);
  if (k) return [`is-${slug(k[1])}`, false];
  return [slug(rest), false];
}

/** One predicate after the thing, as a fact ("is a dog", "does not bark"): [word, negated] or null. */
function predicate(rest: string, t: ReturnType<typeof tables>, own: Set<string> = new Set()): [string, boolean] | null {
  rest = rest.trim();
  if (t.fact.has(rest)) return [t.fact.get(rest)!, false];
  if (t.neg.has(rest)) return [t.neg.get(rest)!, true];
  const o = ownWord(rest);
  if (own.has(o[0])) return o;
  // a kind the store doesn't know yet: "is a dragon" -> is-dragon (the case can bring its own rules about it)
  let m = /^is not (?:a|an) ([a-z][a-z -]*)$/.exec(rest);
  if (m) return [`is-${slug(m[1])}`, true];
  m = /^is (?:a|an) ([a-z][a-z -]*)$/.exec(rest);
  if (m) return [`is-${slug(m[1])}`, false];
  return null;
}

function nearest(rest: string, ph: Phrases): string[] {
  const want = new Set(rest.split(/\s+/).filter((w) => w.length > 2 && !["not", "does", "the", "and"].includes(w)));
  return Object.entries(ph)
    .map(([, [f]]) => ({ f: f.replace(/^zed /, ""), n: f.split(" ").filter((w) => want.has(w) || want.has(w.replace(/s$/, ""))).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
    .slice(0, 3)
    .map((x) => `“${x.f}”`);
}

function unknown(sentence: string, rest: string, ph: Phrases): string {
  const near = nearest(rest, ph);
  return `Holmes doesn’t know the words in “${sentence.replace(/[.?!]+$/, "")}”.` + (near.length ? ` Close ones he knows: ${near.join(", ")}.` : " Try the store page for the words he knows, or switch to the case grammar.");
}

/** The visitor's English as a case, or a message saying which sentence didn't read. */
export function readEnglish(text: string, ph: Phrases): Parsed | string {
  const t = T(ph);
  const sentences = text.replace(/[’']/g, "'").split(/(?<=[.?!])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  if (!sentences.length) return "Write a few facts and a question.";
  const facts: string[] = [];
  let question: string | null = null;
  // first pass: words the case's own rules bring ("every dragon breathes fire" makes breathes-fire a word of this case)
  const own = new Set<string>();
  for (const raw of sentences) {
    const r = /^(?:every|each|any|all) ([a-z][a-z-]*?)s? (.+)$/.exec(raw.toLowerCase().replace(/[.?!]+$/, "").replace(/,/g, "").trim());
    if (r && !raw.endsWith("?") && !predicate(r[2], t)) own.add(ownWord(r[2])[0]);
  }
  for (const raw of sentences) {
    const isQ = raw.endsWith("?");
    const s = raw.toLowerCase().replace(/[.?!]+$/, "").replace(/,/g, "").replace(/\s+/g, " ").trim();
    if (isQ) {
      if (question) return "Ask one question per case.";
      // "is rex a dog", "does rex bark", "can rex sting", "is it true that rex does not bark"
      const neg = /^is it true that (?:the )?([a-z0-9-]+) (.+)$/.exec(s);
      if (neg) {
        const p = predicate(neg[2], t, own);
        if (!p) return unknown(raw, neg[2], ph);
        question = `is ${neg[1]} ${p[1] ? "not " : ""}${p[0]}`;
        continue;
      }
      const m = new RegExp(`^(is|does|do|can|has|was|are)\\s+(?:the\\s+)?${NAME}\\s+(.+)$`).exec(s);
      if (!m) return `“${raw}” doesn’t read as a yes-or-no question. Try “Is Rex a dog?” or “Does Rex bark?”`;
      const w = t.ask.get(`${m[1]} zed ${m[3]}`);
      if (w) { question = `is ${m[2]} ${w}`; continue; }
      // a word of the case's own: "does rex breathe fire" -> breathes-fire, "is rex fierce" -> is-fierce
      const mine = m[1] === "is" ? `is-${slug(m[3].replace(/^(?:a|an) /, ""))}` : (() => { const [v, ...more] = m[3].split(" "); return slug([third(v), ...more].join(" ")); })();
      if (own.has(mine)) { question = `is ${m[2]} ${mine}`; continue; }
      // "is rex a dragon" with no store word: a kind the case defines
      const k = /^is (?:a|an) ([a-z][a-z -]*)$/.exec(`${m[1]} ${m[3]}`);
      if (k) { question = `is ${m[2]} is-${slug(k[1])}`; continue; }
      return unknown(raw, m[3], ph);
    }
    // "every dog barks", "every dragon breathes fire": a rule of the case's own
    const r = /^(?:every|each|any|all) ([a-z][a-z-]*?)s? (.+)$/.exec(s);
    if (r) {
      const p = predicate(r[2], t, own) ?? predicate(r[2].replace(/^are /, "is "), t, own);
      if (p) { facts.push(`if x ${kindOf(r[1], t)} then x ${p[1] ? "not " : ""}${p[0]}`); continue; }
    }
    const f = new RegExp(`^(?:the\\s+)?${NAME}\\s+(.+)$`).exec(s.replace(ARTICLE, ""));
    if (!f) return `“${raw}” doesn’t read as a fact. Try “Rex is a dog.”`;
    const p = predicate(f[2], t, own);
    if (!p) return unknown(raw, f[2], ph);
    facts.push(`${f[1]} ${p[1] ? "not " : ""}${p[0]}`);
  }
  if (!question) return "End with a yes-or-no question, such as “Does Pingu fly?”";
  if (!facts.length) return "Give Holmes at least one fact before the question.";
  return { facts, question };
}

/** The case grammar as typed: facts one a line, then `is <thing> <word> ?`. */
export function readGrammar(text: string): Parsed | string {
  const lines = text.split(/\n|;|(?<=\S)\s\.\s/).map((l) => l.trim().replace(/\s*\.$/, "")).filter(Boolean);
  if (!lines.length) return "Give Holmes some facts and a question.";
  let qi = lines.findIndex((l) => l.endsWith("?"));
  if (qi < 0) qi = lines.findIndex((l) => /^is\s/i.test(l));
  if (qi < 0) return "End with a question, such as “is rex breathes-air ?”";
  const facts = lines.filter((_, i) => i !== qi);
  if (!facts.length) return "Give Holmes at least one fact before the question.";
  return { facts, question: lines[qi].replace(/\s*\?$/, "") };
}

/** A parsed case written out in the grammar, for showing what Holmes was actually given. */
export const grammarOf = (p: Parsed) => [...p.facts.map((f) => `${f} .`), `${/^is\s/.test(p.question) ? p.question : `is ${p.question}`} ?`].join("\n");
