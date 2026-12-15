/**
 * Cerebral Valley events scraper — cerebralvalley.ai/events embeds a
 * schema.org ItemList of Event objects as JSON-LD (verified Dec 2026):
 *
 *   <script type="application/ld+json">
 *     { "@type": "ItemList", "itemListElement": [{ "item": { "@type": "Event",
 *       "name", "description", "url", "startDate", "endDate",
 *       "location": { "address": { "addressLocality" } } } }] }
 *   </script>
 *
 * Deterministic parse; fails loudly if the ItemList disappears. Known data
 * quirk: their endDate is sometimes a year off (e.g. start 2026, end 2027) —
 * an endDate that isn't within 14 days after startDate is dropped.
 */
import { type CandidateEvent, fetchText, isoDay } from "./types.js";

type LdEvent = {
  "@type"?: string;
  name?: string;
  description?: string;
  url?: string;
  startDate?: string;
  endDate?: string;
  location?: { name?: string; address?: { addressLocality?: string } };
};

const EVENTS_URL = "https://cerebralvalley.ai/events";

export async function fetchCerebralValley(): Promise<CandidateEvent[]> {
  const label = "cerebralvalley.ai/events";
  const html = await fetchText(EVENTS_URL, label);

  const scripts = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)];
  let items: LdEvent[] | null = null;
  for (const [, body] of scripts) {
    try {
      const doc = JSON.parse(body) as { "@type"?: string; itemListElement?: Array<{ item?: LdEvent }> };
      if (doc["@type"] === "ItemList" && Array.isArray(doc.itemListElement)) {
        items = doc.itemListElement.map((e) => e.item).filter((i): i is LdEvent => !!i);
        break;
      }
    } catch {
      /* try the next script block */
    }
  }
  if (!items) throw new Error(`${label}: no JSON-LD ItemList found — page structure changed?`);

  const out: CandidateEvent[] = [];
  for (const ev of items) {
    if (ev["@type"] !== "Event" || !ev.name || !ev.url || !ev.startDate) continue;
    const date = isoDay(ev.startDate, label);
    let endDate: string | undefined;
    if (ev.endDate) {
      const end = isoDay(ev.endDate, label);
      if (end > date && daysBetween(date, end) <= 14) endDate = end;
    }
    const city = ev.location?.address?.addressLocality;
    out.push({
      source: label,
      title: ev.name,
      url: ev.url,
      date,
      endDate,
      city: city && city !== "Other" ? city : undefined,
      location: ev.location?.name && ev.location.name !== "Other" ? ev.location.name : undefined,
      description: ev.description?.slice(0, 400),
    });
  }
  if (out.length === 0) throw new Error(`${label}: ItemList present but yielded zero parseable events`);
  return out;
}

function daysBetween(a: string, b: string): number {
  return Math.abs(Date.parse(b) - Date.parse(a)) / 86_400_000;
}
