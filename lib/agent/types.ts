// Shared types for the Long-Tail Risk Scout.
// Every number the agent publishes must carry a `sourceUrl`: the exact
// CoinGecko (or Solana RPC) call behind it, so any verdict can be verified.

export type VerdictKind = "SCOUT" | "WATCH" | "AVOID";

export type CheckStatus = "pass" | "warn" | "fail" | "unknown";

export interface CheckResult {
  /** Stable id, e.g. "mint-authority", "top10-holders", "gt-score". */
  id: string;
  label: string;
  status: CheckStatus;
  /** Human-readable detail, e.g. "Mint authority revoked" or "Top-10 hold 62%". */
  detail: string;
  /** Weight of this check in the 0-100 score. */
  weight: number;
  /** Points actually awarded (0..weight). */
  points: number;
  /** Exact API call behind this check, for citations. */
  sourceUrl: string;
}

export interface PoolCandidate {
  poolAddress: string;
  tokenAddress: string;
  tokenSymbol: string;
  tokenName: string;
  dexId: string;
  poolCreatedAt: string; // ISO timestamp from CoinGecko
  liquidityUsd: number;
  fdvUsd: number;
  marketCapUsd: number | null;
  volume24hUsd: number;
  txns24h: number;
  buys24h: number;
  sells24h: number;
  priceUsd: number;
  priceChange24hPct: number | null;
  gtScore: number | null;
  pairUrl: string; // GeckoTerminal page for the pool
  sourceUrl: string; // CoinGecko API call this candidate came from
}

export interface Diligence {
  mintAuthority: string | null; // null = revoked
  freezeAuthority: string | null; // null = revoked
  holderCount: number | null;
  top10HolderPct: number | null;
  topHolders: Array<{ address: string; pct: number }> | null;
  /** Sell trades observed in the recent-trades window (sellability evidence). */
  recentSells: number;
  recentBuys: number;
  /** Raw notes for anything the API could not answer (tier gaps etc.). */
  gaps: string[];
}

export interface VerdictRecord {
  id: string; // `${runId}:${poolAddress}`
  runId: string;
  createdAt: string; // ISO
  poolAddress: string;
  tokenAddress: string;
  tokenSymbol: string;
  tokenName: string;
  dexId: string;
  poolCreatedAt: string;
  verdict: VerdictKind;
  score: number; // 0-100
  checks: CheckResult[];
  /** Written rationale (rule-based v1; Groq-polished from v2 on). */
  reasons: string[];
  /** Snapshot of the numbers the verdict rests on. */
  snapshot: {
    liquidityUsd: number;
    fdvUsd: number;
    volume24hUsd: number;
    priceUsd: number;
    priceChange24hPct: number | null;
  };
  /** Outcome tracking — filled by the re-check job. */
  outcome: {
    checked24hAt: string | null;
    priceChange24hPct: number | null;
    liquidityChange24hPct: number | null;
    /** Was the verdict right? Decided by rule, see memory.ts. */
    correct24h: boolean | null;
    checked7dAt: string | null;
    priceChange7dPct: number | null;
    correct7d: boolean | null;
  };
}

export interface Ledger {
  version: 1;
  updatedAt: string;
  verdicts: VerdictRecord[];
}

export interface RunReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  tier: "demo" | "pro";
  poolsConsidered: number;
  poolsScored: number;
  verdicts: { SCOUT: number; WATCH: number; AVOID: number };
  verdictIds: string[];
  /** Any endpoint that failed or returned tier-gated data. */
  gaps: string[];
  errors: string[];
  /** False when the run report could not be persisted (e.g. read-only FS). */
  persisted: boolean;
}

export interface RecheckResult {
  id: string;
  tokenSymbol: string;
  verdict: VerdictKind;
  priceChange24hPct: number | null;
  liquidityChange24hPct: number | null;
  correct24h: boolean | null;
  correct7d: boolean | null;
}

export interface RecheckReport {
  checkedAt: string;
  due: number;
  checked24h: number;
  checked7d: number;
  results: RecheckResult[];
  errors: string[];
  /** False when the updated ledger could not be persisted (read-only FS). */
  persisted: boolean;
}
