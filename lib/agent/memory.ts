// Verdict ledger — the agent's memory.
// v1 store is JSON-in-repo (data/ledger.json) so the build works with zero
// external accounts. The interface is deliberately narrow so it can be
// swapped for Turso (libSQL) later without touching the scorer or the
// dashboard: loadLedger / saveLedger / appendVerdict / hitRate / recheck.
//
// WRITE SAFETY (Vercel): the deployed filesystem outside /tmp is READ-ONLY
// (EROFS). Reads always come from the baked-in data/ledger.json shipped in
// the deployment. Writes go to a writable base dir — os.tmpdir() on Vercel,
// the repo data/ dir locally — and NEVER throw: a failed persist is logged
// and the run continues, so /api/run always returns its report.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Ledger, VerdictKind, VerdictRecord } from "./types";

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

export async function loadLedger(): Promise<Ledger> {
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
export async function saveLedger(ledger: Ledger): Promise<boolean> {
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

export async function appendVerdict(record: VerdictRecord): Promise<void> {
  const ledger = await loadLedger();
  const idx = ledger.verdicts.findIndex((v) => v.id === record.id);
  if (idx >= 0) ledger.verdicts[idx] = record;
  else ledger.verdicts.push(record);
  await saveLedger(ledger);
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
