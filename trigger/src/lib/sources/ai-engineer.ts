/**
 * ai.engineer scraper — the homepage links each conference edition
 * (/worldsfair/2027, /nyc/2026, …) with a free-text blurb that carries the date
 * ("June 29 - July 1, 2027", "February 17–19, 2027") but no structured markup
 * (verified Dec 2026: no JSON-LD, client-rendered edition pages).
 *
 * The scraper is deterministic about WHAT exists (edition links + nearby text);
 * extracting a date from the prose is the bounded judgment the task's LLM pass
 * performs, re-validated in code (date format, future, year matches the URL).
 */
import { type CandidateEvent, fetchText } from "./types.js";

const HOME = "https://www.ai.engineer";

const EDITION_NAMES: Record<string, string> = {
  worldsfair: "AI Engineer World's Fair",
  code: "AI Engineer Code Summit",
  europe: "AI Engineer Europe",
  summit: "AI Engineer Summit",
  nyc: "AI Engineer NYC",
  paris: "AI Engineer Paris",
  miami: "AI Engineer Miami",
  singapore: "AI Engineer Singapore",
  shanghai: "AI Engineer Shanghai",
  india: "AI Engineer India",
};

export async function fetchAiEngineer(): Promise<CandidateEvent[]> {
  const label = "ai.engineer";
  const html = await fetchText(`${HOME}/`, label);
  const thisYear = new Date().getUTCFullYear();

  const seen = new Set<string>();
  const out: CandidateEvent[] = [];
  for (const m of html.matchAll(/href="(\/([a-z]+)\/(\d{4}))"/g)) {
    const [, path, slug, yearStr] = m;
    const year = parseInt(yearStr, 10);
    if (year < thisYear || year > thisYear + 2 || seen.has(path)) continue;
    seen.add(path);

    // Strip tags from the surrounding markup so the blurb (which carries the
    // date and venue) survives as plain text for the LLM extraction pass.
    const ctx = html
      .slice(Math.max(0, m.index - 700), m.index + 700)
      .replace(/<[^>]+>/g, " ")
      .replace(/&#x27;|&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim();

    const name = EDITION_NAMES[slug] ?? `AI Engineer ${slug[0].toUpperCase()}${slug.slice(1)}`;
    out.push({
      source: label,
      title: `${name} ${year}`,
      url: `${HOME}${path}`,
      rawContext: ctx.slice(0, 600),
    });
  }
  if (out.length === 0) throw new Error(`${label}: found no edition links on the homepage — site structure changed?`);
  return out;
}
