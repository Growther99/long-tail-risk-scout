// Deterministic v1 scorer: weighted due-diligence checklist -> SCOUT / WATCH / AVOID.
// No LLM involved here — the score is fully reproducible from the checks, so
// any judge can re-derive it. Groq only writes the prose rationale (brief.ts).
// Weights will auto-tune from the verdict ledger later (see memory.ts);
// v1 weights are priors, documented here, not tuned to any outcome.

import type {
  CheckResult,
  Diligence,
  PoolCandidate,
  VerdictKind,
} from "./types";

export interface ScoredVerdict {
  verdict: VerdictKind;
  score: number; // 0-100
  checks: CheckResult[];
  reasons: string[];
}

const W = {
  mintAuthority: 20,
  freezeAuthority: 15,
  top10Holders: 20,
  gtScore: 10,
  sellability: 15,
  tradePattern: 10,
  sizeFloor: 10,
} as const;

function check(
  id: string,
  label: string,
  status: CheckResult["status"],
  detail: string,
  weight: number,
  sourceUrl: string,
): CheckResult {
  const points =
    status === "pass"
      ? weight
      : status === "warn"
        ? weight * 0.5
        : status === "unknown"
          ? weight * 0.25
          : 0;
  return { id, label, status, detail, weight, points, sourceUrl };
}

export function scorePool(
  pool: PoolCandidate,
  dil: Diligence,
): ScoredVerdict {
  const checks: CheckResult[] = [];
  const reasons: string[] = [];

  // 1. Mint authority — a live mint authority lets the creator print more.
  if (dil.mintAuthority === null) {
    checks.push(
      check(
        "mint-authority",
        "Mint authority",
        "pass",
        "Mint authority revoked — supply cannot be inflated.",
        W.mintAuthority,
        pool.sourceUrl,
      ),
    );
    reasons.push("Mint authority is revoked, so the supply cannot be inflated.");
  } else if (dil.mintAuthority === "unknown") {
    checks.push(
      check(
        "mint-authority",
        "Mint authority",
        "unknown",
        "Mint authority could not be read from Solana RPC.",
        W.mintAuthority,
        pool.sourceUrl,
      ),
    );
    reasons.push("Mint authority could not be verified — treat with caution.");
  } else {
    checks.push(
      check(
        "mint-authority",
        "Mint authority",
        "fail",
        `Mint authority still live (${dil.mintAuthority.slice(0, 8)}…).`,
        W.mintAuthority,
        pool.sourceUrl,
      ),
    );
    reasons.push("Mint authority is still live — the creator can mint more tokens.");
  }

  // 2. Freeze authority — a live freeze authority lets the creator lock wallets.
  if (dil.freezeAuthority === null) {
    checks.push(
      check(
        "freeze-authority",
        "Freeze authority",
        "pass",
        "Freeze authority revoked — holders cannot be frozen out.",
        W.freezeAuthority,
        pool.sourceUrl,
      ),
    );
  } else if (dil.freezeAuthority === "unknown") {
    checks.push(
      check(
        "freeze-authority",
        "Freeze authority",
        "unknown",
        "Freeze authority could not be read from Solana RPC.",
        W.freezeAuthority,
        pool.sourceUrl,
      ),
    );
    reasons.push("Freeze authority could not be verified.");
  } else {
    checks.push(
      check(
        "freeze-authority",
        "Freeze authority",
        "fail",
        `Freeze authority still live (${dil.freezeAuthority.slice(0, 8)}…).`,
        W.freezeAuthority,
        pool.sourceUrl,
      ),
    );
    reasons.push("Freeze authority is still live — holders can be frozen.");
  }

  // 3. Holder concentration — top-10 share is the classic rug signal.
  if (dil.top10HolderPct === null) {
    checks.push(
      check(
        "top10-holders",
        "Top-10 holders",
        "unknown",
        "Top-holder data not available on the current API tier.",
        W.top10Holders,
        pool.sourceUrl,
      ),
    );
    reasons.push("Holder concentration is unknown (API tier gap) — unverified risk.");
  } else if (dil.top10HolderPct <= 20) {
    checks.push(
      check(
        "top10-holders",
        "Top-10 holders",
        "pass",
        `Top-10 hold ${dil.top10HolderPct.toFixed(1)}% — well distributed.`,
        W.top10Holders,
        pool.sourceUrl,
      ),
    );
    reasons.push(`Top-10 holders hold only ${dil.top10HolderPct.toFixed(1)}% — distribution looks healthy.`);
  } else if (dil.top10HolderPct <= 40) {
    checks.push(
      check(
        "top10-holders",
        "Top-10 holders",
        "warn",
        `Top-10 hold ${dil.top10HolderPct.toFixed(1)}% — moderately concentrated.`,
        W.top10Holders,
        pool.sourceUrl,
      ),
    );
    reasons.push(`Top-10 holders hold ${dil.top10HolderPct.toFixed(1)}% — moderate concentration.`);
  } else {
    checks.push(
      check(
        "top10-holders",
        "Top-10 holders",
        "fail",
        `Top-10 hold ${dil.top10HolderPct.toFixed(1)}% — heavily concentrated.`,
        W.top10Holders,
        pool.sourceUrl,
      ),
    );
    reasons.push(`Top-10 holders hold ${dil.top10HolderPct.toFixed(1)}% — a few wallets can dump the price.`);
  }

  // 4. GT Score (GeckoTerminal trust score, when the API returns it).
  if (pool.gtScore === null) {
    checks.push(
      check(
        "gt-score",
        "GT Score",
        "unknown",
        "GT Score not returned for this pool.",
        W.gtScore,
        pool.sourceUrl,
      ),
    );
  } else if (pool.gtScore >= 80) {
    checks.push(
      check(
        "gt-score",
        "GT Score",
        "pass",
        `GT Score ${pool.gtScore} — high trust.`,
        W.gtScore,
        pool.sourceUrl,
      ),
    );
  } else if (pool.gtScore >= 50) {
    checks.push(
      check(
        "gt-score",
        "GT Score",
        "warn",
        `GT Score ${pool.gtScore} — middling trust.`,
        W.gtScore,
        pool.sourceUrl,
      ),
    );
  } else {
    checks.push(
      check(
        "gt-score",
        "GT Score",
        "fail",
        `GT Score ${pool.gtScore} — low trust.`,
        W.gtScore,
        pool.sourceUrl,
      ),
    );
    reasons.push(`GT Score is only ${pool.gtScore} — low trust signal.`);
  }

  // 5. Sellability — if nobody has ever sold, it may be a honeypot.
  if (dil.recentSells > 0) {
    checks.push(
      check(
        "sellability",
        "Sellability",
        "pass",
        `${dil.recentSells} sell trades observed — holders can exit.`,
        W.sellability,
        pool.sourceUrl,
      ),
    );
  } else if (dil.recentBuys > 0) {
    checks.push(
      check(
        "sellability",
        "Sellability",
        "fail",
        "Buys observed but zero sells — possible honeypot.",
        W.sellability,
        pool.sourceUrl,
      ),
    );
    reasons.push("Buys exist but no sells were observed — possible honeypot.");
  } else {
    checks.push(
      check(
        "sellability",
        "Sellability",
        "unknown",
        "No recent trades observed at all.",
        W.sellability,
        pool.sourceUrl,
      ),
    );
    reasons.push("No recent trades — the pool may be dead or brand new.");
  }

  // 6. Trade pattern — one-sided flow is a warning sign.
  const totalTrades = dil.recentBuys + dil.recentSells;
  if (totalTrades >= 20) {
    const buyShare = dil.recentBuys / totalTrades;
    if (buyShare >= 0.35 && buyShare <= 0.65) {
      checks.push(
        check(
          "trade-pattern",
          "Trade pattern",
          "pass",
          `${dil.recentBuys} buys / ${dil.recentSells} sells — balanced flow.`,
          W.tradePattern,
          pool.sourceUrl,
        ),
      );
    } else {
      checks.push(
        check(
          "trade-pattern",
          "Trade pattern",
          "warn",
          `${dil.recentBuys} buys / ${dil.recentSells} sells — one-sided flow.`,
          W.tradePattern,
          pool.sourceUrl,
        ),
      );
      reasons.push("Trade flow is one-sided — momentum may be manufactured.");
    }
  } else {
    checks.push(
      check(
        "trade-pattern",
        "Trade pattern",
        "unknown",
        `Only ${totalTrades} recent trades — too few to judge flow.`,
        W.tradePattern,
        pool.sourceUrl,
      ),
    );
  }

  // 7. Size floor — dust pools are easy to abandon.
  if (pool.liquidityUsd >= 10_000 && pool.fdvUsd >= 50_000) {
    checks.push(
      check(
        "size-floor",
        "Size floor",
        "pass",
        `Liquidity $${Math.round(pool.liquidityUsd).toLocaleString("en-US")} / FDV $${Math.round(pool.fdvUsd).toLocaleString("en-US")}.`,
        W.sizeFloor,
        pool.sourceUrl,
      ),
    );
  } else {
    checks.push(
      check(
        "size-floor",
        "Size floor",
        "warn",
        `Liquidity $${Math.round(pool.liquidityUsd).toLocaleString("en-US")} / FDV $${Math.round(pool.fdvUsd).toLocaleString("en-US")} — below the size floor.`,
        W.sizeFloor,
        pool.sourceUrl,
      ),
    );
    reasons.push("Liquidity/FDV is below the size floor — thin pool, easy to abandon.");
  }

  const score = Math.round(checks.reduce((s, c) => s + c.points, 0));
  const verdict: VerdictKind =
    score >= 70 ? "SCOUT" : score >= 40 ? "WATCH" : "AVOID";
  if (reasons.length === 0) {
    reasons.push(
      "All checks passed — no red flags found in the available data.",
    );
  }
  return { verdict, score, checks, reasons };
}
