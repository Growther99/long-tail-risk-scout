// Verdict re-checks — judge due verdicts (24h / 7d) against live prices.
// Shared by the CLI (scripts/recheck.ts) and POST /api/recheck.
// Persistence never throws: on a read-only filesystem (Vercel) the ledger
// save is skipped with persisted=false and the report is still returned.

import { getPoolPriceNow } from "../coingecko";
import { judgeOutcome, loadLedger, saveLedger } from "./memory";
import type { RecheckReport, RecheckResult } from "./types";

const HOUR_MS = 60 * 60 * 1000;

function pctChange(now: number, then: number): number | null {
  if (!Number.isFinite(now) || !Number.isFinite(then) || then === 0) {
    return null;
  }
  return ((now - then) / then) * 100;
}

export async function runRecheck(): Promise<RecheckReport> {
  const ledger = await loadLedger();
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const due24 = ledger.verdicts.filter(
    (v) =>
      v.outcome.checked24hAt === null
      && nowMs - Date.parse(v.createdAt) >= 24 * HOUR_MS,
  );
  const due7 = ledger.verdicts.filter(
    (v) =>
      v.outcome.checked7dAt === null
      && nowMs - Date.parse(v.createdAt) >= 7 * 24 * HOUR_MS,
  );
  const dueIds = new Set([...due24.map((v) => v.id), ...due7.map((v) => v.id)]);
  const due = ledger.verdicts.filter((v) => dueIds.has(v.id));

  const results: RecheckResult[] = [];
  const errors: string[] = [];
  let checked24 = 0;
  let checked7 = 0;

  for (const v of due) {
    const is24 = due24.some((d) => d.id === v.id);
    const is7 = due7.some((d) => d.id === v.id);
    try {
      const now = await getPoolPriceNow(v.poolAddress);
      const priceChg = pctChange(now.priceUsd, v.snapshot.priceUsd);
      const liqChg = pctChange(now.liquidityUsd, v.snapshot.liquidityUsd);
      if (is24) {
        v.outcome.checked24hAt = nowIso;
        v.outcome.priceChange24hPct = priceChg;
        v.outcome.liquidityChange24hPct = liqChg;
        v.outcome.correct24h = judgeOutcome(v.verdict, priceChg, liqChg);
        checked24++;
      }
      if (is7) {
        v.outcome.checked7dAt = nowIso;
        v.outcome.priceChange7dPct = priceChg;
        v.outcome.correct7d = judgeOutcome(v.verdict, priceChg, liqChg);
        checked7++;
      }
      results.push({
        id: v.id,
        tokenSymbol: v.tokenSymbol,
        verdict: v.verdict,
        priceChange24hPct: priceChg,
        liquidityChange24hPct: liqChg,
        correct24h: v.outcome.correct24h,
        correct7d: v.outcome.correct7d,
      });
    } catch (err) {
      errors.push(
        `${v.tokenSymbol} re-check failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Persist only when something changed; saveLedger never throws.
  const persisted = due.length === 0 ? true : await saveLedger(ledger);

  return {
    checkedAt: nowIso,
    due: due.length,
    checked24h: checked24,
    checked7d: checked7,
    results,
    errors,
    persisted,
  };
}
