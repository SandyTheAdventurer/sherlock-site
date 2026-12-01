import site from "./data/site.json";

/** A path under the site's base (GitHub Pages serves a project site under /<repo>/). */
export const u = (p = "") => `${import.meta.env.BASE_URL.replace(/\/$/, "")}/${p.replace(/^\//, "")}`;

/** The backend's address, from PUBLIC_HOLMES_API at build time ("" = offline: saved cases only). */
export const API = (import.meta.env.PUBLIC_HOLMES_API || "").replace(/\/$/, "");

export const VERDICT = {
  pass: { label: "Pass", icon: "✓" },
  fail: { label: "Fail", icon: "✗" },
  mixed: { label: "Mixed", icon: "◐" },
  finding: { label: "Finding", icon: "•" },
} as const;
export type Verdict = keyof typeof VERDICT;

export const STATUS: Record<string, { label: string; icon: string }> = {
  done: { label: "Done", icon: "✓" },
  passed: { label: "Passed", icon: "✓" },
  rerouted: { label: "Rerouted", icon: "↪" },
  active: { label: "In progress", icon: "◐" },
  next: { label: "Next", icon: "→" },
  planned: { label: "Planned", icon: "○" },
};

export const params = site.model?.params ?? 7408896;
export const paramsShort = `${(params / 1e6).toFixed(1)}M`;
export { site };

/** Holmes's answers in plain words: true / false / unknown are what the referee and the model write. */
export const SAY: Record<string, string> = { true: "Yes", false: "No", unknown: "Can’t tell" };

/** Statuses as the roadmap says them. */
export const STATE: Record<string, string> = { done: "Done", passed: "Passed", rerouted: "Rerouted", active: "In progress", next: "Next", planned: "Planned" };
