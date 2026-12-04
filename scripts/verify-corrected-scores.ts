// Replays run-20261204-0149 from data/ledger.json through the CURRENT
// scorer, with the top_holders fix applied: any verdict whose recorded
// top10 check reads "Top-10 hold 0.0%" (the empty-list bug) is re-scored
// with top10HolderPct = null (unknown, +5) instead of 0.0% (pass, +20).
// Verdicts already scored as unknown are unchanged.
// Run: npx tsx scripts/verify-corrected-scores.ts
// No network, no API key — it reads only the local ledger file.

import { readFileSync } from "node:fs";
import path from "node:path";
import { scorePool } from "../lib/agent/scorer";
import type {
  Diligence,
  Ledger,
  PoolCandidate,
  VerdictKind,
} from "../lib/agent/types";

const RUN_ID = "run-20261204-0149";

function money(s: string): number {
  return Number(s.replace(/[$,]/g, ""));
}

function main(): void {
  const ledger = JSON.parse(
    readFileSync(path.join(process.cwd(), "data", "ledger.json"), "utf-8"),
  ) as Ledger;
  const verdicts = ledger.verdicts.filter((v) => v.runId === RUN_ID);
  if (verdicts.length === 0) {
    console.error(`No verdicts found for ${RUN_ID} in data/ledger.json`);
    process.exit(1);
  }

  console.log(`Replaying ${RUN_ID} (${verdicts.length} verdicts) with the top_holders fix:\n`);
  const counts: Record<VerdictKind, number> = { SCOUT: 0, WATCH: 0, AVOID: 0 };
  const origCounts: Record<VerdictKind, number> = { SCOUT: 0, WATCH: 0, AVOID: 0 };
  let changed = 0;

  for (const v of verdicts) {
    const byId = new Map(v.checks.map((c) => [c.id, c]));
    const top10 = byId.get("top10-holders");
    const wasBuggy = top10?.detail.startsWith("Top-10 hold 0.0%") ?? false;

    // Reconstruct inputs from the recorded check details.
    const sellsMatch = byId.get("sellability")?.detail.match(/(\d+) sell trades/);
    const flowMatch = byId.get("trade-pattern")?.detail.match(/(\d+) buys \/ (\d+) sells/);
    const onlyMatch = byId.get("trade-pattern")?.detail.match(/Only (\d+) recent trades/);
    const sizeMatch = byId.get("size-floor")?.detail.match(/Liquidity \$([\d,]+) \/ FDV \$([\d,]+)/);
    const sells = sellsMatch ? Number(sellsMatch[1]) : 0;
    let buys = 0;
    if (flowMatch) buys = Number(flowMatch[1]);
    else if (onlyMatch) buys = Number(onlyMatch[1]) - sells;

    const pool: PoolCandidate = {
      poolAddress: v.poolAddress,
      tokenAddress: v.tokenAddress,
      tokenSymbol: v.tokenSymbol,
      tokenName: v.tokenName,
      dexId: v.dexId,
      poolCreatedAt: v.poolCreatedAt,
      liquidityUsd: sizeMatch ? money(sizeMatch[1]) : v.snapshot.liquidityUsd,
      fdvUsd: sizeMatch ? money(sizeMatch[2]) : v.snapshot.fdvUsd,
      marketCapUsd: null,
      volume24hUsd: v.snapshot.volume24hUsd,
      txns24h: buys + sells,
      buys24h: buys,
      sells24h: sells,
      priceUsd: v.snapshot.priceUsd,
      priceChange24hPct: v.snapshot.priceChange24hPct,
      gtScore: null, // all eight 0149 verdicts recorded gt-score unknown
      pairUrl: `https://www.geckoterminal.com/solana/pools/${v.poolAddress}`,
      sourceUrl: "https://api.coingecko.com/api/v3/onchain/networks/solana/new_pools?page=1",
    };
    const dil: Diligence = {
      mintAuthority: null, // all eight recorded mint-authority pass (revoked)
      freezeAuthority: null, // all eight recorded freeze-authority pass (revoked)
      holderCount: null,
      // All eight 0149 verdicts end up unknown here: the four buggy 0.0%
      // entries become unknown, and the other four already were unknown.
      top10HolderPct: null,
      topHolders: null,
      recentSells: sells,
      recentBuys: buys,
      gaps: [],
    };

    const rescored = scorePool(pool, dil);
    origCounts[v.verdict]++;
    counts[rescored.verdict]++;
    const mark = rescored.score !== v.score ? "  <-- CORRECTED" : "";
    if (rescored.score !== v.score) changed++;
    console.log(
      `${v.tokenSymbol.padEnd(11)} recorded ${String(v.score).padStart(3)} ${v.verdict.padEnd(5)} -> corrected ${String(rescored.score).padStart(3)} ${rescored.verdict.padEnd(5)}${mark}`,
    );

    // Sanity: re-scoring with the ORIGINAL (buggy) top10 must reproduce
    // the recorded score exactly, proving the reconstruction is faithful.
    if (wasBuggy) {
      const buggyAgain = scorePool(pool, { ...dil, top10HolderPct: 0 });
      if (buggyAgain.score !== v.score || buggyAgain.verdict !== v.verdict) {
        console.error(
          `  RECONSTRUCTION MISMATCH for ${v.tokenSymbol}: buggy replay gave ${buggyAgain.score} ${buggyAgain.verdict}, ledger says ${v.score} ${v.verdict}`,
        );
        process.exit(1);
      }
    }
  }

  console.log(
    `\nRecorded totals: ${origCounts.SCOUT} SCOUT / ${origCounts.WATCH} WATCH / ${origCounts.AVOID} AVOID`,
  );
  console.log(
    `Corrected totals: ${counts.SCOUT} SCOUT / ${counts.WATCH} WATCH / ${counts.AVOID} AVOID (${changed} score(s) changed)`,
  );

  // Expected outcome of the fix (from the 4 Dec audit).
  const ok =
    counts.SCOUT === 3 && counts.WATCH === 5 && counts.AVOID === 0;
  if (!ok) {
    console.error("UNEXPECTED corrected totals — expected 3 SCOUT / 5 WATCH / 0 AVOID");
    process.exit(1);
  }
  console.log("OK: corrected totals match the expected 3 SCOUT / 5 WATCH.");
}

main();
