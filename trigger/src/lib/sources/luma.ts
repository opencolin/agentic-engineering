/**
 * lu.ma calendar scraper — the highest-quality source in the set: a public JSON
 * API with exact dates, coordinates, and per-event URLs.
 *
 * Two-step, verified against the live API (Dec 2026):
 *   1. GET https://api.lu.ma/url?url=<slug>            → calendar api_id ("cal-…")
 *   2. GET https://api.lu.ma/calendar/get-items?calendar_api_id=…&period=future
 *      → { entries: [{ event: { name, start_at, end_at, url, geo_address_info, coordinate } }], has_more }
 *
 * The API rate-limits aggressively (429), so calls are spaced and retried once.
 */
import { type CandidateEvent, fetchJson, isoDay } from "./types.js";

type LumaEvent = {
  api_id?: string;
  name?: string;
  start_at?: string;
  end_at?: string;
  url?: string; // event slug, e.g. "znwgzsgr" → https://lu.ma/znwgzsgr
  geo_address_info?: {
    city?: string;
    city_state?: string;
    full_address?: string;
    address?: string;
  } | null;
  coordinate?: { latitude?: number; longitude?: number } | null;
};

type GetItems = { entries?: Array<{ event?: LumaEvent }>; has_more?: boolean };

const API = "https://api.lu.ma";

async function fetchJsonWithRetry<T>(url: string, label: string): Promise<T> {
  try {
    return await fetchJson<T>(url, label);
  } catch {
    // One retry after a pause — lu.ma 429s burst traffic.
    await sleep(20_000);
    return fetchJson<T>(url, label);
  }
}

export async function fetchLumaCalendar(slug: string): Promise<CandidateEvent[]> {
  const label = `lu.ma/${slug}`;

  const resolved = await fetchJsonWithRetry<unknown>(`${API}/url?url=${encodeURIComponent(slug)}`, label);
  // Shape-tolerant: find the first calendar api_id anywhere in the response.
  const calId = /"api_id":"(cal-[A-Za-z0-9]+)"/.exec(JSON.stringify(resolved))?.[1];
  if (!calId) throw new Error(`${label}: could not resolve a calendar api_id — API shape changed?`);

  await sleep(3_000);
  const items = await fetchJsonWithRetry<GetItems>(
    `${API}/calendar/get-items?calendar_api_id=${calId}&period=future&pagination_limit=50`,
    label
  );
  if (!Array.isArray(items.entries)) {
    throw new Error(`${label}: get-items returned no entries array — API shape changed?`);
  }

  const out: CandidateEvent[] = [];
  for (const entry of items.entries) {
    const ev = entry.event;
    if (!ev?.name || !ev.start_at || !ev.url) continue; // entry without the basics is not addable
    const geo = ev.geo_address_info ?? undefined;
    out.push({
      source: label,
      title: ev.name,
      url: `https://lu.ma/${ev.url}`,
      date: isoDay(ev.start_at, label),
      endDate: ev.end_at ? maybeEndDate(isoDay(ev.start_at, label), isoDay(ev.end_at, label)) : undefined,
      city: geo?.city,
      location: geo?.full_address ?? geo?.address ?? geo?.city_state ?? geo?.city,
      lat: ev.coordinate?.latitude,
      lng: ev.coordinate?.longitude,
    });
  }
  return out;
}

/** Multi-day events keep endDate; same-day events drop it (site convention). */
function maybeEndDate(start: string, end: string): string | undefined {
  return end > start ? end : undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
