/**
 * events-refresh — weekly scan of the proven event sources for new
 * agentic-engineering events, delivered as one draft PR updating
 * events/events.json. Phase 2 of the fleet (trigger/README.md § Roadmap).
 *
 * Pipeline (hard guarantees in code, judgment in Sonnet):
 *   1. Scrape sources deterministically (lib/sources/): lu.ma calendars
 *      (tech-europe, nebius), Cerebral Valley, ai.engineer. A scraper that
 *      can't parse its source throws — the run fails loudly, never skips.
 *   2. Prune past candidates and dedupe against events.json (by URL and by
 *      normalized title+date). Existing past entries are retained as history —
 *      the events page filters client-side (events/events.js).
 *   3. Sonnet (FLEET_MODEL) makes the bounded judgment calls: is this event
 *      agentic-engineering-relevant? what's the date stated in a prose blurb?
 *      city-center coordinates for the map dot.
 *   4. Code re-validates everything the model returned: URLs must match input
 *      candidates (no hallucinated events), dates must match source-stated
 *      dates, coordinates must be near source-stated ones, schema is enforced.
 *      Two rejected validation rounds → the run fails loudly (no bigger-model
 *      retry; see README § Model policy).
 *   5. Every URL entering the site passes assertLiveUrl (parked-domain
 *      sniffing included).
 *   6. Draft PR with full evidence; a human merges.
 */
import { schedules, logger } from "@trigger.dev/sdk";
import { cloneRepo, readRepoFile, writeRepoFile, runBuild, commitAndPush, openDraftPR } from "../lib/repo.js";
import { assertLiveUrl } from "../lib/verify.js";
import { sonnetJson, fleetModel } from "../lib/llm.js";
import { fetchLumaCalendar } from "../lib/sources/luma.js";
import { fetchCerebralValley } from "../lib/sources/cerebral-valley.js";
import { fetchAiEngineer } from "../lib/sources/ai-engineer.js";
import type { CandidateEvent } from "../lib/sources/types.js";

const EVENTS_PATH = "events/events.json";
const LUMA_CALENDARS = ["tech-europe", "nebius"];
const MAX_CANDIDATES = 80; // keep the judgment prompt bounded
const MAX_NEW_PER_RUN = 15; // a weekly refresh should be a reviewable diff

type SiteEvent = {
  slug: string;
  title: string;
  city: string;
  location: string;
  lat: number;
  lng: number;
  date: string;
  endDate?: string;
  url: string;
  description: string;
  sponsor?: string;
  flagship?: boolean;
};

type EventsFile = { $schema: string; events: SiteEvent[] };

export const eventsRefresh = schedules.task({
  id: "events-refresh",
  // Tuesdays 07:41 UTC (off the :00 stampede, offset from link-rot's Monday run)
  cron: "41 7 * * 2",
  maxDuration: 1800,
  run: async () => {
    const today = new Date().toISOString().slice(0, 10);

    // ── 1. Scrape all sources. Any scraper failure fails the whole run. ──
    const [lumaBatches, cv, aie] = await Promise.all([
      (async () => {
        const batches: CandidateEvent[][] = [];
        for (const cal of LUMA_CALENDARS) batches.push(await fetchLumaCalendar(cal)); // sequential: lu.ma rate-limits
        return batches;
      })(),
      fetchCerebralValley(),
      fetchAiEngineer(),
    ]);
    const scraped = [...lumaBatches.flat(), ...cv, ...aie];
    const perSource = countBy(scraped, (c) => c.source);
    logger.info(`Scraped ${scraped.length} candidates`, perSource);

    // ── 2. Load current events; prune past candidates; dedupe. ──
    const co = await cloneRepo();
    const file = JSON.parse(await readRepoFile(co, EVENTS_PATH)) as EventsFile;
    const existingUrls = new Set(file.events.map((e) => normUrl(e.url)));
    const existingSlugs = new Set(file.events.map((e) => e.slug));
    const existingTitleDates = new Set(file.events.map((e) => `${normTitle(e.title)}|${e.date}`));

    const candidates = scraped
      .filter((c) => !c.date || c.date >= today) // prune already-past events from the scrape
      .filter((c) => !existingUrls.has(normUrl(c.url)))
      .filter((c) => !c.date || !existingTitleDates.has(`${normTitle(c.title)}|${c.date}`))
      .slice(0, MAX_CANDIDATES);

    if (candidates.length === 0) {
      logger.info("No new candidates after dedup — nothing to do.");
      return { scraped: scraped.length, added: 0 };
    }
    logger.info(`${candidates.length} candidates after prune+dedup`);

    // ── 3+4. Bounded Sonnet judgment, re-validated in code (two strikes). ──
    const { accepted, rejectedByFilter } = await judgeAndValidate(candidates, existingSlugs, existingTitleDates, today);
    if (accepted.length === 0) {
      logger.info(`Model accepted no candidates as relevant (${rejectedByFilter} filtered out).`);
      return { scraped: scraped.length, candidates: candidates.length, added: 0 };
    }

    // ── 5. Verify every URL that would enter the site. ──
    const verifications: string[] = [];
    for (const ev of accepted) {
      const check = await assertLiveUrl(ev.url); // throws on dead/parked — fail loudly
      verifications.push(`- ${ev.url} → ${check.classification} (HTTP ${check.status})${check.note ? ` — ${check.note}` : ""}`);
    }

    // ── 6. Write, build, PR. ──
    const toAdd = accepted.slice(0, MAX_NEW_PER_RUN);
    for (const ev of toAdd) insertByDate(file.events, ev);
    file.$schema =
      `Curated list of agentic-engineering events. Upcoming entries re-verified against source calendars ` +
      `(lu.ma/tech-europe, lu.ma/nebius, cerebralvalley.ai, ai.engineer) on ${today} by the events-refresh task. ` +
      `Past events retained as history.`;
    await writeRepoFile(co, EVENTS_PATH, JSON.stringify(file, null, 2) + "\n");
    await runBuild(co);

    const branch = `bot/events-refresh-${today}`;
    const pushed = await commitAndPush(
      co,
      branch,
      `Add ${toAdd.length} new event${toAdd.length === 1 ? "" : "s"} to events/events.json\n\n` +
        `Weekly events-refresh run: scraped ${scraped.length} candidates, Sonnet relevance filter, ` +
        `every added URL verified live.\n\n` +
        `Co-Authored-By: automate-engineering-bot <bot@automate.engineering>`
    );
    if (!pushed) {
      logger.info("Nothing changed on disk after edits — skipping PR.");
      return { scraped: scraped.length, added: 0 };
    }

    const pr = await openDraftPR({
      branch,
      title: `Events refresh — ${toAdd.length} new event${toAdd.length === 1 ? "" : "s"} (${today})`,
      body: [
        `Weekly \`events-refresh\` run on ${today} (model: \`${fleetModel()}\`). Draft PR by policy — a human merges.`,
        ``,
        `## Scraped`,
        ...Object.entries(perSource).map(([s, n]) => `- ${s}: ${n} future events`),
        `- ${candidates.length} new after pruning past events and deduping against \`events/events.json\``,
        `- ${rejectedByFilter} judged not agentic-engineering-relevant by the model filter`,
        ``,
        `## Added (${toAdd.length})`,
        ...toAdd.map((e) => `- **${e.title}** — ${e.location}, ${e.date}${e.endDate ? `–${e.endDate}` : ""} · [${e.url}](${e.url})`),
        ``,
        `## URL verification (assertLiveUrl, parked-domain sniffing on)`,
        ...verifications,
        ``,
        `Coordinates are city-center approximations for the map dot unless the source provided exact ones (lu.ma does).`,
        `Past events already in the file are retained as history; the events page filters client-side.`,
        ``,
        `---`,
        `*Generated by \`events-refresh\` (trigger/src/tasks/events-refresh.ts). See trigger/README.md § Editorial safety.*`,
      ].join("\n"),
      labels: ["bot:events"],
    });
    logger.info(`Opened ${pr.html_url}`);
    return { scraped: scraped.length, candidates: candidates.length, added: toAdd.length, pr: pr.html_url };
  },
});

// ──────────────────────────── judgment + validation ────────────────────────────

const SYSTEM = `You curate the events page of automate.engineering, a reference site for agentic engineering:
autonomous coding agents, agent harnesses, LLM/agent evals, agent infrastructure, and AI-native software teams.

From the candidate events provided, select ONLY those clearly relevant to that audience: agent/LLM engineering
conferences, hackathons and meetups about building AI agents or with coding agents, agent-infra launch events.
EXCLUDE: generic AI business networking, investor pitch nights, broad data/ML academic events with no agent angle,
and anything whose date you cannot determine from the candidate's own fields or rawContext (e.g. "dates TBA").

Return ONLY a JSON array (no prose, no code fence). Each element:
{
  "slug": "kebab-case-unique-id",
  "title": "short display title",
  "city": "City",
  "location": "Venue or 'City, Country/State'",
  "lat": 0.0, "lng": 0.0,
  "date": "YYYY-MM-DD", "endDate": "YYYY-MM-DD (omit if single-day)",
  "url": "EXACTLY the candidate's url field, unchanged",
  "description": "one sentence, <=180 chars, why it matters to agent builders"
}
Rules: never invent an event — every element must correspond to one input candidate via its exact url.
Keep the candidate's stated date; for prose dates in rawContext, extract the stated start/end dates.
If the candidate provides lat/lng, copy them; otherwise use the city's well-known center coordinates.
When unsure about relevance or the date, leave the candidate out. An empty array [] is a valid answer.`;

async function judgeAndValidate(
  candidates: CandidateEvent[],
  existingSlugs: Set<string>,
  existingTitleDates: Set<string>,
  today: string
): Promise<{ accepted: SiteEvent[]; rejectedByFilter: number }> {
  const byUrl = new Map(candidates.map((c) => [c.url, c]));
  let feedback = "";

  for (let attempt = 1; attempt <= 2; attempt++) {
    const output = await sonnetJson<unknown>({
      system: SYSTEM,
      prompt:
        `Today is ${today}.\n\nCandidate events (JSON):\n${JSON.stringify(candidates, null, 1)}\n` +
        (feedback ? `\nYour previous answer was rejected by the validator. Fix these problems and answer again:\n${feedback}` : ""),
    });

    const errors: string[] = [];
    const accepted: SiteEvent[] = [];
    const usedUrls = new Set<string>();
    const usedSlugs = new Set<string>();

    if (!Array.isArray(output)) {
      errors.push("Output must be a JSON array.");
    } else {
      for (const [i, raw] of output.entries()) {
        const e = raw as Partial<SiteEvent>;
        const where = `item ${i} (${e.url ?? "no url"})`;
        const cand = typeof e.url === "string" ? byUrl.get(e.url) : undefined;
        if (!cand) { errors.push(`${where}: url does not match any candidate — events must not be invented or urls rewritten.`); continue; }
        if (usedUrls.has(e.url!)) { errors.push(`${where}: duplicate url in output.`); continue; }
        if (typeof e.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(e.date)) { errors.push(`${where}: date must be YYYY-MM-DD.`); continue; }
        if (cand.date && e.date !== cand.date) { errors.push(`${where}: date ${e.date} contradicts the source-stated date ${cand.date}.`); continue; }
        if (!cand.date && !(cand.rawContext ?? "").includes(e.date.slice(0, 4))) { errors.push(`${where}: date year not present in the candidate's rawContext.`); continue; }
        if (e.date < today) { errors.push(`${where}: event is in the past.`); continue; }
        if (e.endDate !== undefined && (typeof e.endDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(e.endDate) || e.endDate <= e.date || daysBetween(e.date, e.endDate) > 30)) { errors.push(`${where}: invalid endDate.`); continue; }
        if (cand.endDate && e.endDate !== cand.endDate) { errors.push(`${where}: endDate contradicts source-stated ${cand.endDate}.`); continue; }
        if (typeof e.slug !== "string" || !/^[a-z0-9][a-z0-9-]{2,59}$/.test(e.slug)) { errors.push(`${where}: slug must be kebab-case, 3-60 chars.`); continue; }
        if (existingSlugs.has(e.slug) || usedSlugs.has(e.slug)) { errors.push(`${where}: slug "${e.slug}" already taken.`); continue; }
        if (typeof e.title !== "string" || e.title.length === 0 || e.title.length > 120) { errors.push(`${where}: bad title.`); continue; }
        if (existingTitleDates.has(`${normTitle(e.title)}|${e.date}`)) { continue; /* already on the site under another url — silently skip */ }
        if (typeof e.lat !== "number" || typeof e.lng !== "number" || !isFinite(e.lat) || !isFinite(e.lng) || Math.abs(e.lat) > 90 || Math.abs(e.lng) > 180) { errors.push(`${where}: lat/lng out of range.`); continue; }
        if (cand.lat !== undefined && cand.lng !== undefined && (Math.abs(e.lat - cand.lat) > 1.5 || Math.abs(e.lng - cand.lng) > 1.5)) { errors.push(`${where}: coordinates stray >1.5° from the source-stated ones.`); continue; }
        if (typeof e.city !== "string" || !e.city || typeof e.location !== "string" || !e.location) { errors.push(`${where}: city and location are required.`); continue; }
        if (typeof e.description !== "string" || !e.description || e.description.length > 200) { errors.push(`${where}: description required, <=200 chars.`); continue; }

        usedUrls.add(e.url!);
        usedSlugs.add(e.slug);
        accepted.push({
          slug: e.slug, title: e.title, city: e.city, location: e.location,
          lat: round4(e.lat), lng: round4(e.lng), date: e.date,
          ...(e.endDate ? { endDate: e.endDate } : {}),
          url: e.url!, description: e.description,
        });
      }
    }

    if (errors.length === 0) {
      return { accepted, rejectedByFilter: candidates.length - accepted.length };
    }
    logger.warn(`Validation attempt ${attempt} rejected ${errors.length} problem(s)`, { errors: errors.slice(0, 20) });
    feedback = errors.slice(0, 20).map((e) => `- ${e}`).join("\n");
  }

  // Escalation policy: two strikes → fail loudly; never silently retry bigger.
  throw new Error(`events-refresh: model output failed code validation twice. Last errors:\n${feedback}`);
}

// ──────────────────────────────── helpers ────────────────────────────────

function insertByDate(events: SiteEvent[], ev: SiteEvent): void {
  let i = events.length;
  while (i > 0 && events[i - 1].date > ev.date) i--;
  events.splice(i, 0, ev);
}

function normUrl(u: string): string {
  return u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/+$/, "").toLowerCase();
}

function normTitle(t: string): string {
  return t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function daysBetween(a: string, b: string): number {
  return Math.abs(Date.parse(b) - Date.parse(a)) / 86_400_000;
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function countBy<T>(arr: T[], key: (t: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const t of arr) out[key(t)] = (out[key(t)] ?? 0) + 1;
  return out;
}
