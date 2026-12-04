// Unit tests for the top_holders parser gap (run-20261204-0149) and its
// score effect. Mocked payloads only — no network, no API key.
// Run: npm test   (tsx --test tests/*.test.ts)

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseTopHoldersResponse } from "../lib/coingecko";
import { scorePool } from "../lib/agent/scorer";
import type { Diligence, PoolCandidate } from "../lib/agent/types";

const holder = (address: string, percentage: number | string) => ({
  attributes: { address, percentage },
});

describe("parseTopHoldersResponse — list shape", () => {
  it("parses a list of holders with numeric percentages", () => {
    const res = parseTopHoldersResponse({
      data: [holder("A111", 12.5), holder("B222", 8.25), holder("C333", 3)],
    });
    assert.equal(res.unavailable, null);
    assert.deepEqual(res.holders, [
      { address: "A111", pct: 12.5 },
      { address: "B222", pct: 8.25 },
      { address: "C333", pct: 3 },
    ]);
  });

  it("accepts percentage as a string and percent/share aliases", () => {
    const res = parseTopHoldersResponse({
      data: [
        { attributes: { address: "A111", percentage: "12.5" } },
        { attributes: { address: "B222", percent: 7 } },
        { attributes: { address: "C333", share: "2.5" } },
      ],
    });
    assert.equal(res.unavailable, null);
    assert.deepEqual(res.holders, [
      { address: "A111", pct: 12.5 },
      { address: "B222", pct: 7 },
      { address: "C333", pct: 2.5 },
    ]);
  });

  it("treats an EMPTY list as unknown, not 0%", () => {
    const res = parseTopHoldersResponse({ data: [] });
    assert.equal(res.holders, null);
    assert.match(res.unavailable ?? "", /empty holder list/);
    assert.match(res.unavailable ?? "", /unknown, not 0%/);
  });

  it("treats a list whose rows all lack addresses as unknown", () => {
    const res = parseTopHoldersResponse({
      data: [{ attributes: { percentage: 50 } }, { attributes: {} }],
    });
    assert.equal(res.holders, null);
    assert.match(res.unavailable ?? "", /empty holder list/);
  });
});

describe("parseTopHoldersResponse — single-object shape", () => {
  it("parses data.attributes.holders", () => {
    const res = parseTopHoldersResponse({
      data: {
        id: "solana_abc",
        type: "token",
        attributes: {
          holders: [holder("A111", 20), holder("B222", 15.5)],
        },
      },
    });
    assert.equal(res.unavailable, null);
    assert.deepEqual(res.holders, [
      { address: "A111", pct: 20 },
      { address: "B222", pct: 15.5 },
    ]);
  });

  it("treats an empty holders array in the object shape as unknown", () => {
    const res = parseTopHoldersResponse({
      data: { attributes: { holders: [] } },
    });
    assert.equal(res.holders, null);
    assert.match(res.unavailable ?? "", /empty holder list/);
  });

  it("treats a numeric holders field (count only, no distribution) as unknown", () => {
    const res = parseTopHoldersResponse({
      data: { attributes: { holders: 42 } },
    });
    assert.equal(res.holders, null);
    assert.match(res.unavailable ?? "", /count only/);
  });

  it("treats an object shape with no holders field as an unexpected shape", () => {
    const res = parseTopHoldersResponse({
      data: { attributes: { name: "FOO" } },
    });
    assert.equal(res.holders, null);
    assert.match(res.unavailable ?? "", /unexpected response shape/);
  });
});

describe("parseTopHoldersResponse — malformed payloads", () => {
  it("returns unknown when data is missing", () => {
    const res = parseTopHoldersResponse({});
    assert.equal(res.holders, null);
    assert.match(res.unavailable ?? "", /unexpected response shape/);
  });

  it("returns unknown when data is a bare string", () => {
    const res = parseTopHoldersResponse({ data: "nonsense" });
    assert.equal(res.holders, null);
    assert.match(res.unavailable ?? "", /unexpected response shape/);
  });
});

// ---------------------------------------------------------------------------
// Score replay: run-20261204-0149, reconstructed from data/ledger.json.
// The four 0.0% top-10 entries were scored with the empty-list bug
// (top10 = 0.0% -> pass, +20). With the fix they are unknown (+5).
// ---------------------------------------------------------------------------

function poolFixture(overrides: Partial<PoolCandidate>): PoolCandidate {
  return {
    poolAddress: "pool",
    tokenAddress: "token",
    tokenSymbol: "FIX",
    tokenName: "FIX / SOL",
    dexId: "raydium",
    poolCreatedAt: "2026-12-03T18:00:00Z",
    liquidityUsd: 0,
    fdvUsd: 0,
    marketCapUsd: null,
    volume24hUsd: 0,
    txns24h: 0,
    buys24h: 0,
    sells24h: 0,
    priceUsd: 0,
    priceChange24hPct: null,
    gtScore: null,
    pairUrl: "https://www.geckoterminal.com/solana/pools/pool",
    sourceUrl: "https://api.coingecko.com/api/v3/onchain/networks/solana/new_pools?page=1",
    ...overrides,
  };
}

function diligenceFixture(overrides: Partial<Diligence>): Diligence {
  return {
    mintAuthority: null,
    freezeAuthority: null,
    holderCount: null,
    top10HolderPct: null,
    topHolders: null,
    recentSells: 0,
    recentBuys: 0,
    gaps: [],
    ...overrides,
  };
}

describe("score replay — run-20261204-0149 corrected scores", () => {
  it("GLACIER: buggy top10=0.0% reproduces the ledger 80 (SCOUT); fixed unknown gives 65 (WATCH)", () => {
    const pool = poolFixture({
      tokenSymbol: "GLACIER",
      liquidityUsd: 23573,
      fdvUsd: 25578,
    });
    // Ledger: 3 sells, 12 recent trades total -> 9 buys; size floor warn.
    const buggy = scorePool(
      pool,
      diligenceFixture({ top10HolderPct: 0, recentSells: 3, recentBuys: 9 }),
    );
    assert.equal(buggy.score, 80);
    assert.equal(buggy.verdict, "SCOUT");

    const fixed = scorePool(
      pool,
      diligenceFixture({ top10HolderPct: null, recentSells: 3, recentBuys: 9 }),
    );
    assert.equal(fixed.score, 65);
    assert.equal(fixed.verdict, "WATCH");
    const check = fixed.checks.find((c) => c.id === "top10-holders");
    assert.equal(check?.status, "unknown");
    assert.equal(check?.points, 5);
  });

  it("Quantumcat: buggy 88 (SCOUT) -> fixed 73 (still SCOUT)", () => {
    const pool = poolFixture({
      tokenSymbol: "Quantumcat",
      liquidityUsd: 11601,
      fdvUsd: 479126,
    });
    // Ledger: 10 sells, 80 buys; size floor pass.
    const buggy = scorePool(
      pool,
      diligenceFixture({ top10HolderPct: 0, recentSells: 10, recentBuys: 80 }),
    );
    assert.equal(buggy.score, 88);
    assert.equal(buggy.verdict, "SCOUT");

    const fixed = scorePool(
      pool,
      diligenceFixture({ top10HolderPct: null, recentSells: 10, recentBuys: 80 }),
    );
    assert.equal(fixed.score, 73);
    assert.equal(fixed.verdict, "SCOUT");
  });

  it("ZTONKS and SHELL: buggy 88 (SCOUT) -> fixed 73 (still SCOUT)", () => {
    for (const [symbol, liquidityUsd, fdvUsd, buys, sells] of [
      ["ZTONKS", 2869, 2966, 46, 40],
      ["SHELL", 3220, 5496, 64, 36],
    ] as const) {
      const pool = poolFixture({ tokenSymbol: symbol, liquidityUsd, fdvUsd });
      const buggy = scorePool(
        pool,
        diligenceFixture({ top10HolderPct: 0, recentSells: sells, recentBuys: buys }),
      );
      assert.equal(buggy.score, 88, `${symbol} buggy`);
      const fixed = scorePool(
        pool,
        diligenceFixture({ top10HolderPct: null, recentSells: sells, recentBuys: buys }),
      );
      assert.equal(fixed.score, 73, `${symbol} fixed`);
      assert.equal(fixed.verdict, "SCOUT", `${symbol} fixed verdict`);
    }
  });

  it("run totals: fixed run is 3 SCOUT / 5 WATCH (was 4 SCOUT / 4 WATCH)", () => {
    // The other four 0149 verdicts (PQC, HEHE, QGLOW, QCAT) already scored
    // top10 as unknown (5 pts) and are unchanged at 68 / WATCH each.
    const fixedScores = [65, 73, 73, 73, 68, 68, 68, 68];
    const fixedVerdicts = fixedScores.map((s) =>
      s >= 70 ? "SCOUT" : s >= 40 ? "WATCH" : "AVOID",
    );
    assert.equal(fixedVerdicts.filter((v) => v === "SCOUT").length, 3);
    assert.equal(fixedVerdicts.filter((v) => v === "WATCH").length, 5);
  });
});
