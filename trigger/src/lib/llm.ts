/**
 * Minimal Messages API client for the fleet's bounded judgment calls, routed
 * through AIsa (aisa.one) — an Anthropic-compatible gateway. Base URL
 * https://api.aisa.one, endpoint POST /v1/messages, auth via
 * `Authorization: Bearer $AISA_API_KEY` (the API also accepts x-api-key).
 *
 * Fleet model policy (trigger/README.md § Model policy): tasks run on the model
 * named by the FLEET_MODEL env var — Sonnet by default (AIsa model ids follow
 * Anthropic's, e.g. claude-sonnet-4-5-20250929; GET /v1/models lists them).
 * No SDK dependency; the calls here are single-turn JSON-in/JSON-out, and
 * fetch keeps the trigger project zero-dep beyond @trigger.dev/sdk.
 *
 * Escalation policy is implemented by the CALLER: if code-level validation of
 * the model's output fails twice, the run fails loudly (alert → human). This
 * module never retries with a bigger model.
 */

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set (trigger.dev → Environment variables)`);
  return v;
}

export function fleetModel(): string {
  return env("FLEET_MODEL");
}

export async function sonnetText(opts: {
  system: string;
  prompt: string;
  maxTokens?: number;
  model?: string; // per-task override; defaults to FLEET_MODEL
}): Promise<string> {
  const res = await fetch("https://api.aisa.one/v1/messages", {
    method: "POST",
    headers: {
      authorization: `Bearer ${env("AISA_API_KEY")}`,
      "anthropic-version": "2023-06-01",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: opts.model ?? fleetModel(),
      max_tokens: opts.maxTokens ?? 8192,
      system: opts.system,
      messages: [{ role: "user", content: opts.prompt }],
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`AIsa messages API → ${res.status}: ${text.slice(0, 500)}`);
  }
  const data = (await res.json()) as { content?: Array<{ type: string; text?: string }> };
  const text = data.content?.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("AIsa messages API returned no text block");
  return text;
}

/** Ask for JSON, tolerate a markdown code fence, parse strictly. */
export async function sonnetJson<T>(opts: {
  system: string;
  prompt: string;
  maxTokens?: number;
  model?: string;
}): Promise<T> {
  const raw = await sonnetText(opts);
  const stripped = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(stripped) as T;
  } catch {
    throw new Error(`Model output is not valid JSON (first 300 chars): ${stripped.slice(0, 300)}`);
  }
}
