// Verdict ledger — the agent's memory.
// The persistence interface is deliberately narrow so the store can be
// swapped without touching the scorer, the re-checker, or the dashboard:
// loadLedger / saveLedger / appendVerdict / saveRunReport / listRunReports
// plus the pure functions hitRate / judgeOutcome.
//
// STORE SELECTION: Turso (libSQL, lib/agent/ledger-store.ts) when
// TURSO_DATABASE_URL + TURSO_AUTH_TOKEN are both set; otherwise the JSON
// ledger in the repo (data/ledger.json). Local dev keeps working with zero
// accounts; on Vercel the JSON path is the warm-instance /tmp copy and is
// lost on cold start / redeploy — that is what Turso fixes.
//
// WRITE SAFETY (Vercel): the deployed filesystem outside /tmp is READ-ONLY
// (EROFS). Reads always come from the baked-in data/ledger.json shipped in
// the deployment. Writes go to a writable base dir — os.tmpdir() on Vercel,
// the repo data/ dir locally — and NEVER throw: a failed persist is logged
// and the run continues, so /api/run always returns its report. The Turso
// store keeps the same never-throw contract (a Turso failure logs and
// returns false).

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Ledger, RunReport, VerdictKind, VerdictRecord } from "./types";
import * as turso from "./ledger-store";

/** True when the Turso store is configured (both env vars set). */
export function isTursoEnabled(): boolean {
  return turso.isTursoConfigured();
}

/** Vercel sets VERCEL=1 in every runtime (incl. serverless functions). */
const IS_VERCEL = process.env.VERCEL === "1";

/** Baked-in ledger shipped with the deployment (read-only on Vercel). */
export function ledgerPath(): string {
  return path.join(process.cwd(), "data", "ledger.json");
}

/** Writable base dir: /tmp on Vercel, the repo data/ dir locally. */
function writableBaseDir(): string {
  return IS_VERCEL
    ? path.join(os.tmpdir(), "risk-scout")
    : path.join(process.cwd(), "data");
}

/** Where verdicts are persisted (a warm-instance /tmp copy on Vercel). */
export function writableLedgerPath(): string {
  return path.join(writableBaseDir(), "ledger.json");
}

export function runsDir(): string {
  return path.join(writableBaseDir(), "runs");
}

// ---------------------------------------------------------------------------
// JSON store (local dev + fallback). Kept private; the exported functions
// below select between this and Turso.
// ---------------------------------------------------------------------------

async function loadJsonLedger(): Promise<Ledger> {
  // Prefer the writable copy (it holds verdicts appended since deploy);
  // fall back to the baked-in ledger shipped with the deployment.
  for (const p of [writableLedgerPath(), ledgerPath()]) {
    try {
      const raw = await fs.readFile(p, "utf-8");
      return JSON.parse(raw) as Ledger;
    } catch {
      // try the next location
    }
  }
  return { version: 1, updatedAt: new Date().toISOString(), verdicts: [] };
}

/**
 * Persist the ledger. NEVER throws: on a read-only filesystem (or any
 * other write failure) it logs and returns false so the caller can keep
 * going with the in-memory ledger. Returns true when the write landed.
 */
async function saveJsonLedger(ledger: Ledger): Promise<boolean> {
  ledger.updatedAt = new Date().toISOString();
  try {
    await fs.mkdir(path.dirname(writableLedgerPath()), { recursive: true });
    await fs.writeFile(
      writableLedgerPath(),
      JSON.stringify(ledger, null, 2) + "\n",
      "utf-8",
    );
    return true;
  } catch (err) {
    console.warn(
      `ledger not persisted (writes unavailable): ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}

async function appendJsonVerdict(record: VerdictRecord): Promise<void> {
  const ledger = await loadJsonLedger();
  const idx = ledger.verdicts.findIndex((v) => v.id === record.id);
  if (idx >= 0) ledger.verdicts[idx] = record;
  else ledger.verdicts.push(record);
  await saveJsonLedger(ledger);
}

/** Run reports from the JSON files in runsDir(), oldest first. */
async function listJsonRunReports(): Promise<RunReport[]> {
  try {
    const files = (await fs.readdir(runsDir())).filter(
      (f) => f.startsWith("run-") && f.endsWith(".json"),
    );
    const reports: RunReport[] = [];
    for (const f of files) {
      try {
        const raw = await fs.readFile(path.join(runsDir(), f), "utf-8");
        const parsed = JSON.parse(raw) as Omit<RunReport, "persisted">;
        reports.push({ ...parsed, persisted: true });
      } catch {
        // Skip an unreadable file; one bad file must not hide the rest.
      }
    }
    reports.sort(
      (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
    );
    return reports;
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Selectors — same names and contracts as before, Turso when configured.
// ---------------------------------------------------------------------------

export async function loadLedger(): Promise<Ledger> {
  if (isTursoEnabled()) return turso.loadLedger();
  return loadJsonLedger();
}

/**
 * Persist the ledger. NEVER throws: on failure it logs and returns false
 * so the caller can keep going with the in-memory ledger.
 */
export async function saveLedger(ledger: Ledger): Promise<boolean> {
  if (isTursoEnabled()) return turso.saveLedger(ledger);
  return saveJsonLedger(ledger);
}

export async function appendVerdict(record: VerdictRecord): Promise<void> {
  if (isTursoEnabled()) return turso.appendVerdict(record);
  return appendJsonVerdict(record);
}

/**
 * Persist one run report. Turso mode: upsert into the runs table.
 * JSON mode: the runner already wrote the report file into runsDir(),
 * so this is a no-op that returns true.
 */
export async function saveRunReport(report: RunReport): Promise<boolean> {
  if (isTursoEnabled()) return turso.saveRunReport(report);
  return true;
}

/** All run reports, oldest first. Turso mode reads the runs table. */
export async function listRunReports(): Promise<RunReport[]> {
  if (isTursoEnabled()) return turso.listRunReports();
  return listJsonRunReports();
}

/** Measured hit rate per verdict class, from completed 24h re-checks. */
export function hitRate(
  ledger: Ledger,
  verdict: VerdictKind,
): { correct: number; checked: number; rate: number | null } {
  const done = ledger.verdicts.filter(
    (v) => v.verdict === verdict && v.outcome.correct24h !== null,
  );
  const correct = done.filter((v) => v.outcome.correct24h === true).length;
  return {
    correct,
    checked: done.length,
    rate: done.length > 0 ? correct / done.length : null,
  };
}

/**
 * Was the verdict right? Rule (v1, documented and fixed):
 * - AVOID is correct if the token lost >= 50% or its liquidity fell >= 50%
 *   within 24h of the verdict (it was right to stay away).
 * - SCOUT is correct if the token did NOT lose >= 50% (it survived scrutiny).
 * - WATCH is correct if the token moved less than 50% in either direction
 *   (it stayed in the "wait and see" band) — a WATCH that rugs is wrong.
 * These rules are the calibration target; weights auto-tune from them later.
 */
export function judgeOutcome(
  verdict: VerdictKind,
  priceChange24hPct: number | null,
  liquidityChange24hPct: number | null,
): boolean | null {
  if (priceChange24hPct === null && liquidityChange24hPct === null) {
    return null;
  }
  const price = priceChange24hPct ?? 0;
  const liq = liquidityChange24hPct ?? 0;
  if (verdict === "AVOID") return price <= -50 || liq <= -50;
  if (verdict === "SCOUT") return price > -50 && liq > -50;
  return Math.abs(price) < 50 && Math.abs(liq) < 50;
}
