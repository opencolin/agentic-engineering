/**
 * Repo operations for tasks running in trigger.dev's cloud containers.
 *
 * Tasks don't run inside the repo — they clone it fresh each run (shallow),
 * edit files, run `bash build.sh` so index.html stays in sync with content/,
 * and push a bot branch. The deploy image is Debian-based and ships git+bash.
 *
 * Auth: SITE_GITHUB_TOKEN — a fine-grained PAT scoped to opencolin/agentic-engineering
 * with Contents: RW, Pull requests: RW, Issues: RW. Set it in the trigger.dev
 * dashboard (Environment variables), never in code.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const exec = promisify(execFile);

export const OWNER = "opencolin";
export const REPO = "agentic-engineering";

function token(): string {
  const t = process.env.SITE_GITHUB_TOKEN;
  if (!t) throw new Error("SITE_GITHUB_TOKEN is not set (trigger.dev → Environment variables)");
  return t;
}

export type Checkout = { dir: string };

export async function cloneRepo(): Promise<Checkout> {
  const dir = await mkdtemp(join(tmpdir(), "site-"));
  const url = `https://x-access-token:${token()}@github.com/${OWNER}/${REPO}.git`;
  await exec("git", ["clone", "--depth", "1", url, dir], { maxBuffer: 64 * 1024 * 1024 });
  await exec("git", ["-C", dir, "config", "user.name", "automate-engineering-bot"]);
  await exec("git", ["-C", dir, "config", "user.email", "bot@automate.engineering"]);
  return { dir };
}

export async function readRepoFile(co: Checkout, path: string): Promise<string> {
  return readFile(join(co.dir, path), "utf8");
}

export async function writeRepoFile(co: Checkout, path: string, content: string): Promise<void> {
  await writeFile(join(co.dir, path), content, "utf8");
}

export async function runBuild(co: Checkout): Promise<void> {
  await exec("bash", ["build.sh"], { cwd: co.dir, maxBuffer: 64 * 1024 * 1024 });
}

/** Commit all changes to a new branch and push. Returns false if nothing changed. */
export async function commitAndPush(co: Checkout, branch: string, message: string): Promise<boolean> {
  const { stdout: status } = await exec("git", ["-C", co.dir, "status", "--porcelain"]);
  if (status.trim() === "") return false;
  await exec("git", ["-C", co.dir, "checkout", "-b", branch]);
  await exec("git", ["-C", co.dir, "add", "-A"]);
  await exec("git", ["-C", co.dir, "commit", "-m", message]);
  await exec("git", ["-C", co.dir, "push", "-u", "origin", branch, "--force-with-lease"], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return true;
}

// ---------- GitHub REST (no CLI dependency) ----------

async function gh<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token()}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "automate-engineering-trigger-fleet",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`GitHub ${method} ${path} → ${res.status}: ${text.slice(0, 500)}`);
  }
  return (await res.json()) as T;
}

export async function openDraftPR(opts: {
  branch: string;
  title: string;
  body: string;
  labels?: string[];
}): Promise<{ number: number; html_url: string }> {
  const pr = await gh<{ number: number; html_url: string }>("POST", `/repos/${OWNER}/${REPO}/pulls`, {
    title: opts.title,
    head: opts.branch,
    base: "main",
    body: opts.body,
    draft: true,
  });
  if (opts.labels?.length) {
    await gh("POST", `/repos/${OWNER}/${REPO}/issues/${pr.number}/labels`, { labels: opts.labels }).catch(() => {});
  }
  return pr;
}

/**
 * Create or update a single rolling report issue (search by exact title prefix).
 * Report-only tasks (link-rot) use this instead of opening PRs.
 */
export async function upsertReportIssue(titlePrefix: string, title: string, body: string): Promise<string> {
  const open = await gh<Array<{ number: number; title: string }>>(
    "GET",
    `/repos/${OWNER}/${REPO}/issues?state=open&per_page=100&creator=app%2F&labels=`
  ).catch(() => [] as Array<{ number: number; title: string }>);
  // Fallback: plain list (creator filter above may not match PAT user)
  const all =
    open.length > 0
      ? open
      : await gh<Array<{ number: number; title: string }>>("GET", `/repos/${OWNER}/${REPO}/issues?state=open&per_page=100`);
  const existing = all.find((i) => i.title.startsWith(titlePrefix));
  if (existing) {
    await gh("PATCH", `/repos/${OWNER}/${REPO}/issues/${existing.number}`, { title, body });
    return `updated #${existing.number}`;
  }
  const created = await gh<{ number: number; html_url: string }>("POST", `/repos/${OWNER}/${REPO}/issues`, {
    title,
    body,
  });
  return `opened #${created.number} (${created.html_url})`;
}
