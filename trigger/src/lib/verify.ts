/**
 * URL verification — the editorial-safety primitive for every task in this fleet.
 *
 * Policy (learned the hard way; see trigger/README.md § Editorial safety):
 *  - Every URL a task wants to ADD to the site must pass assertLiveUrl first.
 *  - Every URL already ON the site is re-checked by the link-rot task weekly.
 *  - A URL that resolves but serves a domain-parking page counts as DEAD
 *    (clawcamp.com and agisummit.com both "worked" by HTTP status while being
 *    for-sale landers).
 */

export type UrlCheck = {
  url: string;
  status: number | null;
  ok: boolean;
  classification:
    | "ok"
    | "redirect-offsite"
    | "client-error"
    | "server-error"
    | "network-error"
    | "timeout"
    | "parked-suspect"
    | "bot-blocked";
  finalUrl?: string;
  note?: string;
};

const PARKED_MARKERS = [
  "domain is for sale",
  "is for sale |",
  "buy this domain",
  "hugedomains",
  "sedoparking",
  "parkingcrew",
  "godaddy.com/forsale",
  "window.location.href=\"/lander\"",
  "domain has expired",
];

/** Hosts that bot-block automated fetches but are known-good; don't flag these as dead. */
const BOT_BLOCK_ALLOWLIST = [
  "openai.com",
  "ai4.io",
  "opencompute.org",
  "reddit.com",
  "linkedin.com",
  "x.com",
  "twitter.com",
  "youtube.com",
];

const UA =
  "Mozilla/5.0 (X11; Linux x86_64) automate.engineering-link-check/1.0 (+https://automate.engineering)";

export async function checkUrl(url: string, timeoutMs = 15_000): Promise<UrlCheck> {
  const host = safeHost(url);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // GET, not HEAD: too many sites 405 or lie on HEAD. Read only a slice.
    const res = await fetch(url, {
      method: "GET",
      redirect: "follow",
      headers: { "user-agent": UA, accept: "text/html,*/*" },
      signal: controller.signal,
    });
    const finalUrl = res.url || url;
    let bodySlice = "";
    try {
      const reader = res.body?.getReader();
      if (reader) {
        const { value } = await reader.read();
        if (value) bodySlice = new TextDecoder("utf-8", { fatal: false }).decode(value.slice(0, 16_384));
        await reader.cancel().catch(() => {});
      }
    } catch {
      /* body read is best-effort */
    }

    const lower = bodySlice.toLowerCase();
    if (PARKED_MARKERS.some((m) => lower.includes(m))) {
      return { url, status: res.status, ok: false, classification: "parked-suspect", finalUrl, note: "parking-page markers in body" };
    }
    if (res.status === 403 || res.status === 429) {
      const allowlisted = BOT_BLOCK_ALLOWLIST.some((h) => host.endsWith(h));
      return {
        url,
        status: res.status,
        ok: allowlisted,
        classification: "bot-blocked",
        finalUrl,
        note: allowlisted ? "known bot-blocker; treated as alive" : "bot-blocked; verify manually",
      };
    }
    if (res.status >= 500) return { url, status: res.status, ok: false, classification: "server-error", finalUrl };
    if (res.status >= 400) return { url, status: res.status, ok: false, classification: "client-error", finalUrl };
    const offsite = safeHost(finalUrl) !== host && !safeHost(finalUrl).endsWith(host.replace(/^www\./, ""));
    if (offsite) {
      return { url, status: res.status, ok: true, classification: "redirect-offsite", finalUrl, note: "resolves, but lands on a different host — review" };
    }
    return { url, status: res.status, ok: true, classification: "ok", finalUrl };
  } catch (err: unknown) {
    const aborted = err instanceof Error && err.name === "AbortError";
    return {
      url,
      status: null,
      ok: false,
      classification: aborted ? "timeout" : "network-error",
      note: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** For tasks that ADD content: throws unless the URL is verifiably alive. */
export async function assertLiveUrl(url: string): Promise<UrlCheck> {
  const result = await checkUrl(url);
  if (!result.ok) {
    throw new Error(
      `assertLiveUrl failed for ${url}: ${result.classification} (status ${result.status ?? "n/a"}). ` +
        `Policy: content referencing an unverifiable URL must not be added to the site.`
    );
  }
  return result;
}

export async function checkUrls(urls: string[], concurrency = 8): Promise<UrlCheck[]> {
  const queue = [...new Set(urls)];
  const results: UrlCheck[] = [];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const url = queue.shift();
      if (!url) break;
      results.push(await checkUrl(url));
    }
  });
  await Promise.all(workers);
  return results;
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}
