/**
 * Shared shape for raw event candidates produced by scrapers in lib/sources/.
 *
 * Scrapers are deterministic: they fetch, parse, and normalize what the source
 * states — they never guess. Fields a source doesn't provide stay undefined and
 * are filled (or the candidate rejected) by the bounded LLM judgment pass in
 * the events-refresh task, whose output is then re-validated in code.
 */
export type CandidateEvent = {
  /** Where this came from, e.g. "lu.ma/tech-europe" — shown as evidence in the PR body. */
  source: string;
  title: string;
  url: string;
  /** YYYY-MM-DD if the source states it machine-readably; otherwise undefined. */
  date?: string;
  endDate?: string;
  city?: string;
  location?: string;
  lat?: number;
  lng?: number;
  description?: string;
  /**
   * Free text scraped near the event (ai.engineer homepage blurbs). The LLM may
   * extract date/city from it; code then validates format and plausibility.
   */
  rawContext?: string;
};

export const SCRAPE_UA =
  "Mozilla/5.0 (X11; Linux x86_64) automate.engineering-events-refresh/1.0 (+https://automate.engineering)";

/** Fetch JSON with a loud failure — per the fleet's "fail loudly" policy. */
export async function fetchJson<T>(url: string, label: string): Promise<T> {
  const res = await fetch(url, {
    headers: { accept: "application/json", "user-agent": SCRAPE_UA },
  });
  if (!res.ok) throw new Error(`${label}: GET ${url} → ${res.status}`);
  return (await res.json()) as T;
}

export async function fetchText(url: string, label: string): Promise<string> {
  const res = await fetch(url, {
    headers: { accept: "text/html,*/*", "user-agent": SCRAPE_UA },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`${label}: GET ${url} → ${res.status}`);
  return res.text();
}

/** "2026-12-16T17:00:00.000Z" → "2026-12-16". Throws on garbage (fail loudly). */
export function isoDay(ts: string, label: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(ts);
  if (!m) throw new Error(`${label}: unparseable timestamp "${ts}"`);
  return m[1];
}
