// Scout runner — one live pass: discover -> diligence -> score -> ledger.
//
// Discovery + diligence are 100% live CoinGecko API (+ Solana RPC for mint
// authorities). No mock data anywhere. A pool that fails one diligence step
// is still scored with the data available; the failure is recorded in the
// run report's gaps/errors instead of killing the run.

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  getPool,
  getPoolTrades,
  getTier,
  getTokenInfo,
  getTopHolders,
  listNewSolanaPools,
} from "../coingecko";
import { getMintAuthorities } from "../solana";
import { appendVerdict, isTursoEnabled, runsDir, saveRunReport } from "./memory";
import { scorePool } from "./scorer";
import type {
  Diligence,
  PoolCandidate,
  RunReport,
  VerdictKind,
  VerdictRecord,
} from "./types";

export interface RunScoutOptions {
  /** Max pools to score per run (highest liquidity first). Default 8. */
  limit?: number;
}

const MAX_AGE_MS = 48 * 60 * 60 * 1000; // < 48h old
const MIN_LIQUIDITY_USD = 500;

/** run-YYYYMMDD-HHmm in WIB (UTC+7). */
export function runIdFor(now: Date): string {
  const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `run-${wib.getUTCFullYear()}${p(wib.getUTCMonth() + 1)}${p(wib.getUTCDate())}-${p(wib.getUTCHours())}${p(wib.getUTCMinutes())}`;
}

export async function runScout(
  opts: RunScoutOptions = {},
): Promise<RunReport> {
  const limit = opts.limit ?? 8;
  const startedAt = new Date().toISOString();
  const runId = runIdFor(new Date(startedAt));
  const gaps = new Set<string>();
  const errors: string[] = [];
  const verdictCounts: Record<VerdictKind, number> = {
    SCOUT: 0,
    WATCH: 0,
    AVOID: 0,
  };
  const verdictIds: string[] = [];
  let poolsConsidered = 0;
  let poolsScored = 0;

  let candidates: PoolCandidate[] = [];
  try {
    candidates = await listNewSolanaPools(1);
  } catch (err) {
    errors.push(
      `discovery listNewSolanaPools failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  poolsConsidered = candidates.length;

  const nowMs = Date.now();
  const selected = candidates
    .filter((p) => {
      const age = nowMs - Date.parse(p.poolCreatedAt);
      return (
        Number.isFinite(age) && age >= 0 && age < MAX_AGE_MS
        && p.liquidityUsd >= MIN_LIQUIDITY_USD
      );
    })
    .sort((a, b) => b.liquidityUsd - a.liquidityUsd)
    .slice(0, limit);

  for (const candidate of selected) {
    const poolGaps: string[] = [];
    try {
      // Fresh pool detail (falls back to the discovery row on failure).
      let pool = candidate;
      try {
        pool = await getPool(candidate.poolAddress);
      } catch (err) {
        errors.push(
          `${candidate.tokenSymbol} getPool failed (${candidate.poolAddress}): ${err instanceof Error ? err.message : String(err)} — using discovery row`,
        );
      }

      // Token info (GT score / holder count when present).
      let holderCount: number | null = null;
      try {
        const info = await getTokenInfo(candidate.tokenAddress);
        holderCount = info.holderCount;
        if (pool.gtScore === null && info.gtScore !== null) {
          pool = { ...pool, gtScore: info.gtScore };
        }
      } catch (err) {
        errors.push(
          `${candidate.tokenSymbol} getTokenInfo failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      // Top holders — tier-gated on Demo; null is expected, not fatal.
      let top10HolderPct: number | null = null;
      let topHolders: Diligence["topHolders"] = null;
      const holdersRes = await getTopHolders(candidate.tokenAddress);
      if (holdersRes.holders !== null) {
        topHolders = holdersRes.holders;
        top10HolderPct = holdersRes.holders
          .slice(0, 10)
          .reduce((sum, h) => sum + h.pct, 0);
      } else {
        const gap = holdersRes.unavailable ?? "top_holders unavailable";
        gaps.add(`top_holders: ${gap}`);
        poolGaps.push(gap);
      }

      // Recent trades — sellability evidence.
      let recentBuys = 0;
      let recentSells = 0;
      try {
        const { trades } = await getPoolTrades(candidate.poolAddress, 100);
        for (const t of trades) {
          if (t.kind === "sell") recentSells++;
          else recentBuys++;
        }
      } catch (err) {
        errors.push(
          `${candidate.tokenSymbol} getPoolTrades failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      // Mint / freeze authority from Solana RPC (never throws).
      const auth = await getMintAuthorities(candidate.tokenAddress);
      if (auth.mintAuthority === "unknown") {
        poolGaps.push("mint authority unreadable from Solana RPC");
      }

      const diligence: Diligence = {
        mintAuthority: auth.mintAuthority,
        freezeAuthority: auth.freezeAuthority,
        holderCount,
        top10HolderPct,
        topHolders,
        recentSells,
        recentBuys,
        gaps: poolGaps,
      };

      const scored = scorePool(pool, diligence);
      const record: VerdictRecord = {
        id: `${runId}:${pool.poolAddress}`,
        runId,
        createdAt: new Date().toISOString(),
        poolAddress: pool.poolAddress,
        tokenAddress: pool.tokenAddress,
        tokenSymbol: pool.tokenSymbol,
        tokenName: pool.tokenName,
        dexId: pool.dexId,
        poolCreatedAt: pool.poolCreatedAt,
        verdict: scored.verdict,
        score: scored.score,
        checks: scored.checks,
        reasons: scored.reasons,
        snapshot: {
          liquidityUsd: pool.liquidityUsd,
          fdvUsd: pool.fdvUsd,
          volume24hUsd: pool.volume24hUsd,
          priceUsd: pool.priceUsd,
          priceChange24hPct: pool.priceChange24hPct,
        },
        outcome: {
          checked24hAt: null,
          priceChange24hPct: null,
          liquidityChange24hPct: null,
          correct24h: null,
          checked7dAt: null,
          priceChange7dPct: null,
          correct7d: null,
        },
      };
      await appendVerdict(record);
      verdictCounts[scored.verdict]++;
      verdictIds.push(record.id);
      poolsScored++;
    } catch (err) {
      errors.push(
        `${candidate.tokenSymbol} (${candidate.poolAddress}) scoring failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const finishedAt = new Date().toISOString();

  // Persist the run report. On Vercel the repo filesystem is read-only
  // (EROFS), so runsDir() already points at /tmp there — but a persist
  // failure must NEVER crash the run: the report is returned either way.
  const reportBody = JSON.stringify(
    {
      runId,
      startedAt,
      finishedAt,
      tier: getTier(),
      poolsConsidered,
      poolsScored,
      verdicts: verdictCounts,
      verdictIds,
      gaps: [...gaps],
      errors,
    } satisfies Omit<RunReport, "persisted">,
    null,
    2,
  ) + "\n";
  let persisted = false;
  try {
    await fs.mkdir(runsDir(), { recursive: true });
    await fs.writeFile(path.join(runsDir(), `${runId}.json`), reportBody, "utf-8");
    persisted = true;
  } catch (err) {
    // Last resort: plain /tmp (covers a read-only runsDir on any host).
    try {
      const fallback = path.join(os.tmpdir(), "risk-scout", "runs");
      await fs.mkdir(fallback, { recursive: true });
      await fs.writeFile(path.join(fallback, `${runId}.json`), reportBody, "utf-8");
      persisted = true;
    } catch {
      console.warn(
        `run report not persisted (read-only FS): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const report: RunReport = {
    runId,
    startedAt,
    finishedAt,
    tier: getTier(),
    poolsConsidered,
    poolsScored,
    verdicts: verdictCounts,
    verdictIds,
    gaps: [...gaps],
    errors,
    persisted,
  };

  // Durable record: when Turso is configured, the run report also lands in
  // the runs table (the JSON file above stays the local/warm-instance
  // record). The row is written with persisted=true — its presence in
  // Turso IS the durable persist. `persisted` on the returned report means
  // the report reached at least one store.
  if (isTursoEnabled()) {
    const tursoOk = await saveRunReport({ ...report, persisted: true });
    if (tursoOk) report.persisted = true;
    else console.warn(`run report not persisted to Turso (${runId})`);
  }

  return report;
}
