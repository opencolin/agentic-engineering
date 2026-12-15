# automate.engineering — background-agent fleet (trigger.dev)

Scheduled background agents that keep [automate.engineering](https://automate.engineering) current. The site stays a zero-dependency static artifact served by Vercel; this directory is a **self-contained trigger.dev project** whose tasks clone the repo, make verified updates, and open PRs.

```
cron ──▶ trigger.dev task ──▶ clone repo ──▶ scrape + VERIFY ──▶ edit content/ ──▶ bash build.sh ──▶ bot branch ──▶ draft PR ──▶ human merge ──▶ Vercel deploys
```

## The fleet

| Task | Schedule | Status | LLM | Output |
|---|---|---|---|---|
| `link-rot-check` | Mon 07:23 UTC | **live (Phase 1)** | none | Rolling report issue; never edits content |
| `star-refresh` | 1st of month 08:17 UTC | **live (Phase 1)** | none | Draft PR, `bot:mechanical` label — safe to auto-merge |
| `events-refresh` | Tue 07:41 UTC | **implemented (Phase 2)** | Sonnet | Draft PR updating `events/events.json` |
| `leaderboard-refresh` | weekly | Phase 3 | Sonnet (extraction only) | Draft PR updating `benchmarks.md` tables |
| `research-ingest` | weekly | Phase 3 | Sonnet + verification pass | Draft PR adding Research Notes entries |
| `project-scout` | 2×/week | Phase 4 | Sonnet | Digest **issue** (never direct edits) |
| `top-picks-retier` | quarterly | Phase 4 | Sonnet draft, human judgment | Draft PR; never auto-merged |

## Model policy: Sonnet by default

LLM-powered tasks run on **Claude Sonnet** (`claude-sonnet-4-5` family or current equivalent — pin via the `FLEET_MODEL` env var), not a frontier-tier model. The reasoning, consistent with the site's own [harness-beats-model thesis](../content/harness-engineering.md):

1. **The hard guarantees live in code, not the model.** URL liveness (`lib/verify.ts § assertLiveUrl`), date extraction from fetched pages, dedup, and schema validation are deterministic assertions. The model only makes bounded judgment calls (is this event agent-relevant? which table row changed?) — exactly the shape of task where Sonnet matches frontier models at a fraction of the cost.
2. **Structured output formats do the heavy lifting.** Each task hands the model a rigid template (the events.json schema, the Research Notes entry format) and verifies the output against fetched sources before writing. A weaker drafter behind a strong verifier beats a strong drafter behind no verifier.
3. **Escalation, not default power.** If a task's verification pass rejects the model's output twice, the run fails loudly (alert → human) rather than silently retrying with a bigger model. The quarterly `top-picks-retier` is the one task where editorial quality dominates cost — it stays draft-PR + human regardless of model, and is cheap enough at 4 runs/year to upgrade the model if drafts disappoint.
4. **Cost shape:** scraping and verification are pure TS (free); Sonnet handles only the judgment slice of each weekly run. Check current per-token pricing before setting budgets — model prices move quarterly; don't trust numbers baked into this README's history.

Implementation: every Agent SDK call in Phase 2+ tasks reads `process.env.FLEET_MODEL` so the whole fleet's model is one dashboard variable, and per-task overrides (e.g. a bigger model for `top-picks-retier`) are explicit constants at the top of the task file.

## Editorial safety policy (non-negotiable)

Encoded in code, learned from production incidents on this site:

1. **Verify before add.** Any URL entering site content must pass `assertLiveUrl` — which also sniffs domain-parking pages, because a for-sale lander returns HTTP 200 (see: clawcamp.com, agisummit.com, July 2026).
2. **Draft PRs only; humans merge.** Exception: `bot:mechanical` PRs (star counts) may be auto-merged via repo settings.
3. **Report, don't delete.** Tasks that find problems (link rot, stale pages) report via issues; removal is a human call.
4. **Evidence in the PR body.** Every PR states what was scraped, when, from where, and what was verified.
5. **Fail loudly.** A scraper that can't parse its source fails the run (→ trigger.dev alert); it never silently skips verification.

## Setup (one-time)

1. `cd trigger && npm install`
2. Create a project at [trigger.dev](https://trigger.dev) (Hobby plan is ample: this fleet needs ~8 schedules). Copy the project ref.
3. Set `TRIGGER_PROJECT_REF` in your shell (or replace the placeholder in `trigger.config.ts`).
4. In the trigger.dev dashboard → Environment variables, set:
   - `SITE_GITHUB_TOKEN` — fine-grained PAT, **this repo only**, permissions: Contents RW, Pull requests RW, Issues RW
   - `FLEET_MODEL` — e.g. `claude-sonnet-4-5` (Phase 2+)
   - `AISA_API_KEY` (Phase 2+) — AIsa (aisa.one) key; LLM calls go through AIsa’s Anthropic-compatible gateway at `https://api.aisa.one`
5. `npm run dev` to test locally (triggers run against your machine), `npm run deploy` to ship.
6. Optional: enable auto-merge for `bot:mechanical`-labeled PRs in repo settings; wire trigger.dev Alerts → Slack.

## Local development

```bash
cd trigger
npm install
npm run typecheck     # tsc --noEmit
npm run dev           # trigger.dev dev server; test-fire tasks from the dashboard
```

Tasks are plain TypeScript in `src/tasks/`, shared helpers in `src/lib/`. Each task must stay runnable in isolation: clone-fresh, no state between runs, idempotent PR/issue creation (rolling issue upsert, dated branch names).

## Roadmap

- **Phase 2 — events-refresh.** ✅ Implemented (`src/tasks/events-refresh.ts`). Deterministic scrapers in `lib/sources/` (lu.ma calendar API for tech-europe + nebius, Cerebral Valley JSON-LD, ai.engineer homepage parser); Sonnet (`FLEET_MODEL`) filters for agentic-engineering relevance and extracts prose dates, with every model output re-validated in code (URLs must match scraped candidates, dates must match source-stated dates, coordinates bounded); past candidates pruned before judgment (existing past entries stay as history — the page filters client-side); every added URL passes `assertLiveUrl`; one weekly draft PR with full evidence. Needs `AISA_API_KEY` + `FLEET_MODEL` set in the trigger.dev dashboard before deploy.
- **Phase 3 — leaderboard-refresh + research-ingest.** Terminal Bench / SWE-bench / Arena tables with scrape-date stamps; Anthropic + LangChain blog ingestion in the Research Notes structured format with quote verification against fetched text.
- **Phase 4 — project-scout + top-picks-retier.** Watch-tier candidate digests; the quarterly re-tier draft the Top Picks methodology promises.
- **Later:** webhook triggers (e.g. a source publishing → immediate ingest) via trigger.dev's verified webhooks; `needsApproval` pauses for any destructive step.
