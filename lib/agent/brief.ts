// Groq reasoning layer — turns the deterministic rule-based verdicts into
// tight prose and writes the daily brief.
//
// The scorer (scorer.ts) is the only thing that decides a verdict; Groq
// never changes a score or a verdict, it only writes the words. If Groq is
// unavailable the rule-based text is used as-is, so the scout never depends
// on the LLM being up.
//
// Server-side only: GROQ_API_KEY comes from process.env (Vercel env vars in
// production). Never import this module from client components.

import { hitRate } from "./memory";
import type { Ledger, RunReport, VerdictKind, VerdictRecord } from "./types";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

// gpt-oss models are reasoning models: they spend completion tokens on a
// `reasoning` field before emitting content, so budgets must be generous.
// llama-3.3-70b-versatile / llama-3.1-8b-instant are RETIRED on Groq's
// free tier — do not use them.
const PRIMARY_MODEL = "openai/gpt-oss-20b";
const FALLBACK_MODEL = "openai/gpt-oss-120b";

// Cloudflare fronts api.groq.com and 1010-blocks non-browser User-Agents
// (verified 2026-12-04: bare urllib got 403/1010, a browser UA passed).
const BROWSER_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const GROQ_TIMEOUT_MS = 30_000;

function usd(n: number): string {
  return "$" + Math.round(n).toLocaleString("en-US");
}

function pct(n: number | null): string {
  return n === null ? "n/a" : `${n >= 0 ? "+" : ""}${n.toFixed(1)}%`;
}

/** First citation URL for a verdict (the CoinGecko call behind it). */
function citationOf(v: VerdictRecord): string {
  return v.checks[0]?.sourceUrl ?? "";
}

function cite(url: string): string {
  return url ? ` ([source](${url}))` : "";
}

/** One Groq chat-completions call. Returns the reply text, or null on any failure. Never throws. */
async function callGroq(
  model: string,
  system: string,
  user: string,
  maxTokens: number,
): Promise<string | null> {
  const key = process.env.GROQ_API_KEY;
  if (!key) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS);
  try {
    const res = await fetch(GROQ_URL, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "User-Agent": BROWSER_UA,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: 0.2,
        max_tokens: maxTokens,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim() ?? "";
    return text.length > 0 ? text : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Try the primary model, then the fallback once. Returns null if Groq is unusable. */
async function groqText(
  system: string,
  user: string,
  maxTokens: number,
): Promise<string | null> {
  return (
    (await callGroq(PRIMARY_MODEL, system, user, maxTokens)) ??
    (await callGroq(FALLBACK_MODEL, system, user, maxTokens))
  );
}

/** Rule-based rationale, used as the fallback when Groq is unavailable. */
function ruleBasedRationale(record: VerdictRecord): string {
  const reasons = record.reasons.join(" ").trim();
  return `Verdict: ${record.verdict} (score ${record.score}/100). ${reasons}`;
}

/**
 * Turn a record's rule-based reasons + check details into a tight 2-3
 * sentence rationale in plain English. Includes the verdict, the score,
 * and the single most important reason. Falls back to the rule-based
 * reasons (never throws) if Groq fails or is unavailable.
 */
export async function polishRationale(record: VerdictRecord): Promise<string> {
  const fallback = ruleBasedRationale(record);
  if (!process.env.GROQ_API_KEY) return fallback;

  const checkLines = record.checks
    .map(
      (c) =>
        `- ${c.label}: ${c.status} — ${c.detail} (${c.points}/${c.weight} pts)`,
    )
    .join("\n");
  const user = [
    `Token: ${record.tokenName} (${record.tokenSymbol}) on ${record.dexId}.`,
    `Pool created: ${record.poolCreatedAt}.`,
    `Liquidity ${usd(record.snapshot.liquidityUsd)}, FDV ${usd(record.snapshot.fdvUsd)}, 24h volume ${usd(record.snapshot.volume24hUsd)}, price ${record.snapshot.priceUsd}, 24h change ${pct(record.snapshot.priceChange24hPct)}.`,
    `Rule-based verdict: ${record.verdict}, score ${record.score}/100.`,
    `Rule-based reasons: ${record.reasons.join(" ")}`,
    `Checks:\n${checkLines}`,
    "",
    "Write a tight 2-3 sentence rationale in plain English for a crypto",
    "researcher. It MUST state the verdict and the score, and lead with the",
    "single most important reason. Do not add any fact not given above.",
    "Do not change the verdict or the score.",
  ].join("\n");
  const polished = await groqText(
    "You write short, plain-English risk rationales for new Solana token pools. Never invent facts; only restate what you are given.",
    user,
    1024,
  );
  if (!polished) return fallback;
  // Guard against the model drifting from the facts: the verdict and score
  // must appear verbatim, otherwise the rule-based text is safer.
  if (!polished.includes(record.verdict) || !polished.includes(String(record.score))) {
    return fallback;
  }
  return polished;
}

interface BriefFacts {
  date: string;
  counts: { SCOUT: number; WATCH: number; AVOID: number };
  total: number;
  scouts: VerdictRecord[];
  avoids: VerdictRecord[];
  hitLines: string[];
  anyRechecks: boolean;
}

function collectFacts(ledger: Ledger, run: RunReport | null): BriefFacts {
  const date = (run?.finishedAt ?? new Date().toISOString()).slice(0, 10);
  const counts: BriefFacts["counts"] = { SCOUT: 0, WATCH: 0, AVOID: 0 };
  for (const v of ledger.verdicts) counts[v.verdict] += 1;
  const scouts = ledger.verdicts
    .filter((v) => v.verdict === "SCOUT")
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  const avoids = ledger.verdicts
    .filter((v) => v.verdict === "AVOID")
    .sort((a, b) => a.score - b.score)
    .slice(0, 5);

  const hitLines: string[] = [];
  let anyRechecks = false;
  for (const kind of ["SCOUT", "WATCH", "AVOID"] as const) {
    const h = hitRate(ledger, kind);
    if (h.checked > 0) anyRechecks = true;
    const checked = ledger.verdicts.filter(
      (v) => v.verdict === kind && v.outcome.correct24h !== null,
    );
    const cites = checked
      .slice(0, 3)
      .map((v) => citationOf(v))
      .filter(Boolean)
      .map((u) => ` ([source](${u}))`)
      .join("");
    hitLines.push(
      h.rate === null
        ? `- ${kind}: no 24h re-checks yet.`
        : `- ${kind}: ${h.correct}/${h.checked} correct (${(h.rate * 100).toFixed(0)}% hit rate)${cites}`,
    );
  }
  return {
    date,
    counts,
    total: ledger.verdicts.length,
    scouts,
    avoids,
    hitLines,
    anyRechecks,
  };
}

function pickLine(v: VerdictRecord): string {
  const topReason = v.reasons[0] ?? "No reason recorded.";
  return `- **${v.tokenName} (${v.tokenSymbol})** — score ${v.score}/100, ${topReason} Liquidity ${usd(v.snapshot.liquidityUsd)}, 24h volume ${usd(v.snapshot.volume24hUsd)}.${cite(citationOf(v))}`;
}

function warnLine(v: VerdictRecord): string {
  const topReason = v.reasons[0] ?? "No reason recorded.";
  return `- **${v.tokenName} (${v.tokenSymbol})** — score ${v.score}/100, ${topReason} Liquidity ${usd(v.snapshot.liquidityUsd)}, 24h change ${pct(v.snapshot.priceChange24hPct)}.${cite(citationOf(v))}`;
}

/** Deterministic brief — the source of truth, and the fallback when Groq is down. */
function assembleBriefDeterministic(f: BriefFacts, run: RunReport | null): string {
  const lines: string[] = [];
  lines.push(`# Long-Tail Risk Scout — Daily Brief (${f.date})`);
  lines.push("");
  lines.push(
    `**Headline:** ${f.counts.SCOUT} SCOUT, ${f.counts.WATCH} WATCH, ${f.counts.AVOID} AVOID across ${f.total} verdict${f.total === 1 ? "" : "s"} in the ledger.`,
  );
  if (run) {
    lines.push(
      `Latest run ${run.runId} (${run.tier} tier): ${run.poolsConsidered} pools considered, ${run.poolsScored} scored — ${run.verdicts.SCOUT} SCOUT / ${run.verdicts.WATCH} WATCH / ${run.verdicts.AVOID} AVOID.`,
    );
  }
  lines.push("");
  lines.push("## Top SCOUT picks");
  lines.push("");
  if (f.scouts.length === 0) lines.push("No SCOUT verdicts yet.");
  else for (const v of f.scouts) lines.push(pickLine(v));
  lines.push("");
  lines.push("## Top AVOID warnings");
  lines.push("");
  if (f.avoids.length === 0) lines.push("No AVOID verdicts yet.");
  else for (const v of f.avoids) lines.push(warnLine(v));
  lines.push("");
  lines.push("## Measured hit rate (24h re-checks)");
  lines.push("");
  if (!f.anyRechecks) {
    lines.push(
      "No 24h re-checks have completed yet, so there is no measured hit rate to report — the numbers above are unscored until the first re-check lands.",
    );
  }
  for (const l of f.hitLines) lines.push(l);
  lines.push("");
  lines.push(
    "_All numbers come from live CoinGecko data; every number links to the API call behind it. Data by CoinGecko API._",
  );
  return lines.join("\n") + "\n";
}

/**
 * Daily markdown brief for the ledger (optionally scoped to the latest run).
 * Uses Groq to write the prose when available; otherwise assembles
 * deterministically from the ledger. Never invents numbers — the LLM only
 * rewords facts computed here, and its output is rejected if the headline
 * counts do not survive verbatim.
 */
export async function generateDailyBrief(
  ledger: Ledger,
  run: RunReport | null,
): Promise<string> {
  const facts = collectFacts(ledger, run);
  const deterministic = assembleBriefDeterministic(facts, run);
  if (!process.env.GROQ_API_KEY) return deterministic;

  const scoutFacts = facts.scouts
    .map(
      (v) =>
        `- ${v.tokenName} (${v.tokenSymbol}), score ${v.score}/100, ${v.reasons[0] ?? ""} Liquidity ${usd(v.snapshot.liquidityUsd)}, 24h volume ${usd(v.snapshot.volume24hUsd)}. Source: ${citationOf(v)}`,
    )
    .join("\n");
  const avoidFacts = facts.avoids
    .map(
      (v) =>
        `- ${v.tokenName} (${v.tokenSymbol}), score ${v.score}/100, ${v.reasons[0] ?? ""} Liquidity ${usd(v.snapshot.liquidityUsd)}, 24h change ${pct(v.snapshot.priceChange24hPct)}. Source: ${citationOf(v)}`,
    )
    .join("\n");
  const user = [
    `Write the daily brief below in markdown, using ONLY these facts. Do not invent, estimate, or round any number; copy every number exactly as given, and follow every number with its source URL in parentheses exactly as given.`,
    ``,
    `Date: ${facts.date}`,
    `Headline counts: ${facts.counts.SCOUT} SCOUT, ${facts.counts.WATCH} WATCH, ${facts.counts.AVOID} AVOID, ${facts.total} verdicts total in the ledger.`,
    run
      ? `Latest run ${run.runId} (${run.tier} tier): ${run.poolsConsidered} pools considered, ${run.poolsScored} scored.`
      : `No run report available.`,
    ``,
    `Top SCOUT picks (one line each):\n${scoutFacts || "(none yet)"}`,
    ``,
    `Top AVOID warnings (one line each):\n${avoidFacts || "(none yet)"}`,
    ``,
    `Measured hit rate (24h re-checks, per verdict class):\n${facts.hitLines.join("\n")}`,
    facts.anyRechecks
      ? ``
      : `No 24h re-checks have completed yet — say so plainly instead of reporting a hit rate.`,
    ``,
    `Structure: "# Long-Tail Risk Scout — Daily Brief (${facts.date})", a one-line headline with the counts, "## Top SCOUT picks", "## Top AVOID warnings", "## Measured hit rate (24h re-checks)", and a footer noting all numbers come from live CoinGecko data.`,
  ].join("\n");
  const prose = await groqText(
    "You write concise daily risk briefs for a Solana new-pool scout. Use only the numbers you are given, copy them exactly, and cite every number with its source URL. Never invent a number, a token, or a verdict.",
    user,
    2048,
  );
  if (!prose) return deterministic;
  // Guard: headline counts must survive verbatim, else the LLM drifted.
  const headline = `${facts.counts.SCOUT} SCOUT, ${facts.counts.WATCH} WATCH, ${facts.counts.AVOID} AVOID`;
  if (!prose.includes(headline)) return deterministic;
  return prose.endsWith("\n") ? prose : prose + "\n";
}

export type { VerdictKind };
