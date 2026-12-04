// CoinGecko Onchain client — Demo tier first, Pro swappable via env only.
//
// Tier selection (env only, never committed):
//   COINGECKO_API_TIER=demo -> https://api.coingecko.com/api/v3 + x-cg-demo-api-key
//   COINGECKO_API_TIER=pro  -> https://pro-api.coingecko.com/api/v3 + x-cg-pro-api-key
//   COINGECKO_API_KEY       -> the key (may be empty: public Demo access works
//                              for the onchain discovery endpoints, with lower limits).
//
// Every function returns its data WITH the sourceUrl of the exact API call,
// so any verdict can be re-verified against CoinGecko.

import type { PoolCandidate } from "./agent/types";

export type ApiTier = "demo" | "pro";

export function getTier(): ApiTier {
  return process.env.COINGECKO_API_TIER === "pro" ? "pro" : "demo";
}

export function getBaseUrl(): string {
  return getTier() === "pro"
    ? "https://pro-api.coingecko.com/api/v3"
    : "https://api.coingecko.com/api/v3";
}

function getApiKey(): string {
  return (process.env.COINGECKO_API_KEY ?? "").trim();
}

function getHeaderName(): string {
  return getTier() === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key";
}

// ---------------------------------------------------------------------------
// Rate-limit guard + in-memory cache
// Demo tier allows 30 calls/min; we keep >=1.5s between calls and cache
// identical URLs for 60s within a run so re-reads are free.
// ---------------------------------------------------------------------------

const MIN_INTERVAL_MS = 1500;
const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 20_000;

let lastCallAt = 0;
let throttleChain: Promise<void> = Promise.resolve();

async function throttle(): Promise<void> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const previous = throttleChain;
  throttleChain = throttleChain.then(() => gate);
  await previous;
  try {
    const wait = MIN_INTERVAL_MS - (Date.now() - lastCallAt);
    if (wait > 0) await sleep(wait);
    lastCallAt = Date.now();
  } finally {
    release();
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const cache = new Map<string, { at: number; body: unknown }>();

interface FetchResult {
  body: unknown;
  sourceUrl: string;
}

async function fetchJson(path: string): Promise<FetchResult> {
  const sourceUrl = `${getBaseUrl()}${path}`;
  const cached = cache.get(sourceUrl);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return { body: cached.body, sourceUrl };
  }
  await throttle();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    const key = getApiKey();
    if (key) headers[getHeaderName()] = key;
    const res = await fetch(sourceUrl, { headers, signal: controller.signal });
    if (!res.ok) {
      const snippet = (await res.text().catch(() => "")).slice(0, 200);
      throw new Error(
        `CoinGecko ${path} -> HTTP ${res.status}${snippet ? `: ${snippet}` : ""}`,
      );
    }
    const body: unknown = await res.json();
    cache.set(sourceUrl, { at: Date.now(), body });
    return { body, sourceUrl };
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Loose response shapes (CoinGecko returns numbers as strings in places).
// ---------------------------------------------------------------------------

type Num = string | number | null | undefined;

function num(v: Num): number {
  const n = typeof v === "string" ? Number(v) : (v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function numOrNull(v: Num): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "string" ? Number(v) : v;
  return Number.isFinite(n) ? n : null;
}

interface PoolItem {
  id?: string;
  attributes?: {
    address?: string;
    name?: string;
    pool_created_at?: string;
    fdv_usd?: Num;
    market_cap_usd?: Num;
    base_token_price_usd?: Num;
    price_change_percentage?: { h24?: Num };
    transactions?: { h24?: { buys?: number; sells?: number } };
    volume_usd?: { h24?: Num };
    reserve_in_usd?: Num;
    gt_score?: number | null;
  };
  relationships?: {
    base_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}

function stripNetworkPrefix(id: string | undefined): string {
  if (!id) return "";
  return id.replace(/^solana_/, "");
}

function mapPool(item: PoolItem, sourceUrl: string): PoolCandidate {
  const a = item.attributes ?? {};
  const poolAddress =
    a.address ?? stripNetworkPrefix(item.id) ?? "";
  const tokenAddress = stripNetworkPrefix(
    item.relationships?.base_token?.data?.id,
  );
  const h24 = a.transactions?.h24 ?? {};
  // name is "SYMBOL / SOL" — symbol is the part before " / ".
  const name = a.name ?? "";
  const symbol = name.split(" / ")[0]?.trim() || tokenAddress.slice(0, 8);
  return {
    poolAddress,
    tokenAddress,
    tokenSymbol: symbol,
    tokenName: name,
    dexId: item.relationships?.dex?.data?.id ?? "unknown",
    poolCreatedAt: a.pool_created_at ?? "",
    liquidityUsd: num(a.reserve_in_usd),
    fdvUsd: num(a.fdv_usd),
    marketCapUsd: numOrNull(a.market_cap_usd),
    volume24hUsd: num(a.volume_usd?.h24),
    txns24h: (h24.buys ?? 0) + (h24.sells ?? 0),
    buys24h: h24.buys ?? 0,
    sells24h: h24.sells ?? 0,
    priceUsd: num(a.base_token_price_usd),
    priceChange24hPct: numOrNull(a.price_change_percentage?.h24),
    gtScore: a.gt_score ?? null,
    pairUrl: `https://www.geckoterminal.com/solana/pools/${poolAddress}`,
    sourceUrl,
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** GET /onchain/networks/solana/new_pools — newest Solana pools, page 1 = freshest. */
export async function listNewSolanaPools(
  page = 1,
): Promise<PoolCandidate[]> {
  const { body, sourceUrl } = await fetchJson(
    `/onchain/networks/solana/new_pools?page=${page}`,
  );
  const data = (body as { data?: PoolItem[] })?.data;
  if (!Array.isArray(data)) {
    throw new Error(`CoinGecko new_pools: unexpected response shape`);
  }
  return data.map((item) => mapPool(item, sourceUrl));
}

/** GET /onchain/networks/solana/pools/{address} — full detail for one pool. */
export async function getPool(poolAddress: string): Promise<PoolCandidate> {
  const { body, sourceUrl } = await fetchJson(
    `/onchain/networks/solana/pools/${poolAddress}`,
  );
  const raw = (body as { data?: PoolItem | PoolItem[] })?.data;
  const item = Array.isArray(raw) ? raw[0] : raw;
  if (!item) {
    throw new Error(`CoinGecko pool ${poolAddress}: no data returned`);
  }
  return mapPool(item, sourceUrl);
}

export interface TokenInfo {
  tokenAddress: string;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  totalSupply: string | null;
  priceUsd: number | null;
  fdvUsd: number | null;
  marketCapUsd: number | null;
  gtScore: number | null;
  /** Holder count when the API returns it (may be absent on Demo). */
  holderCount: number | null;
  sourceUrl: string;
}

/** GET /onchain/networks/solana/tokens/{address} — token info, holders fields if present. */
export async function getTokenInfo(tokenAddress: string): Promise<TokenInfo> {
  const { body, sourceUrl } = await fetchJson(
    `/onchain/networks/solana/tokens/${tokenAddress}`,
  );
  const raw = (body as { data?: unknown })?.data;
  const item = (Array.isArray(raw) ? raw[0] : raw) as
    | { attributes?: Record<string, unknown> }
    | undefined;
  const a = item?.attributes ?? {};
  const pickNum = (keys: string[]): number | null => {
    for (const k of keys) {
      const v = numOrNull(a[k] as Num);
      if (v !== null) return v;
    }
    return null;
  };
  return {
    tokenAddress,
    name: typeof a.name === "string" ? a.name : null,
    symbol: typeof a.symbol === "string" ? a.symbol : null,
    decimals: typeof a.decimals === "number" ? a.decimals : null,
    totalSupply:
      typeof a.total_supply === "string" ? a.total_supply : null,
    priceUsd: numOrNull(a.price_usd as Num),
    fdvUsd: numOrNull(a.fdv_usd as Num),
    marketCapUsd: numOrNull(a.market_cap_usd as Num),
    gtScore: typeof a.gt_score === "number" ? a.gt_score : null,
    holderCount: pickNum(["holders", "holder_count", "holders_count"]),
    sourceUrl,
  };
}

export interface TopHoldersResult {
  holders: Array<{ address: string; pct: number }> | null;
  sourceUrl: string;
  /** Reason when holders === null (tier-gated / unavailable / unexpected shape). */
  unavailable: string | null;
}

/** Result of the pure top_holders parser (no network, unit-testable). */
export interface ParsedTopHolders {
  holders: Array<{ address: string; pct: number }> | null;
  /** Reason when holders === null (unexpected shape / empty list). */
  unavailable: string | null;
}

/**
 * Pure parser for GET /onchain/networks/solana/tokens/{address}/top_holders.
 *
 * The endpoint returns TWO shapes:
 *  - list:   { data: [ { attributes: { address, percentage } }, ... ] }
 *  - single: { data: { attributes: { holders: [ { address, percentage }, ... ] } } }
 *
 * An EMPTY holder list means "no data", not "perfectly distributed": it
 * returns holders === null (unknown) instead of a 0.0% top-10 share,
 * which the scorer would otherwise reward as a full pass (+20 instead of
 * the +5 an unknown earns). That gap inflated four run-20261204-0149
 * scores (GLACIER 80, Quantumcat/ZTONKS/SHELL 88) — corrected to 65/73.
 */
export function parseTopHoldersResponse(body: unknown): ParsedTopHolders {
  const data = (body as { data?: unknown })?.data;
  let rows: unknown[] | null = null;
  if (Array.isArray(data)) {
    rows = data;
  } else if (data !== null && typeof data === "object") {
    const holders = (data as { attributes?: { holders?: unknown } })
      .attributes?.holders;
    if (Array.isArray(holders)) {
      rows = holders;
    } else if (typeof holders === "number") {
      return {
        holders: null,
        unavailable:
          "top_holders: holder count only, no distribution (unknown)",
      };
    } else {
      return {
        holders: null,
        unavailable:
          "top_holders: unexpected response shape (no holders array)",
      };
    }
  } else {
    return {
      holders: null,
      unavailable: "top_holders: unexpected response shape (no data)",
    };
  }
  const holders = rows
    .map((row) => {
      const a = (row as { attributes?: Record<string, unknown> })
        ?.attributes ?? {};
      const address =
        typeof a.address === "string" ? a.address : "";
      const pct = numOrNull(a.percentage as Num)
        ?? numOrNull(a.percent as Num)
        ?? numOrNull(a.share as Num)
        ?? 0;
      return { address, pct };
    })
    .filter((h) => h.address.length > 0);
  if (holders.length === 0) {
    return {
      holders: null,
      unavailable:
        "top_holders: empty holder list — treated as unknown, not 0%",
    };
  }
  return { holders, unavailable: null };
}

/**
 * GET /onchain/networks/solana/tokens/{address}/top_holders.
 * Returns holders === null (never throws) when the endpoint is tier-gated
 * or otherwise unavailable on the current tier — the gap is recorded in
 * `unavailable` so the runner can report it.
 */
export async function getTopHolders(
  tokenAddress: string,
): Promise<TopHoldersResult> {
  const sourceUrl = `${getBaseUrl()}/onchain/networks/solana/tokens/${tokenAddress}/top_holders`;
  try {
    const { body } = await fetchJson(
      `/onchain/networks/solana/tokens/${tokenAddress}/top_holders`,
    );
    const parsed = parseTopHoldersResponse(body);
    return {
      holders: parsed.holders,
      sourceUrl,
      unavailable: parsed.unavailable,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { holders: null, sourceUrl, unavailable: `top_holders: ${msg}` };
  }
}

export interface PoolTrade {
  txHash: string;
  kind: "buy" | "sell";
  priceUsd: number | null;
  volumeUsd: number | null;
  timestamp: string | null;
}

export interface PoolTradesResult {
  trades: PoolTrade[];
  sourceUrl: string;
}

/**
 * GET /onchain/networks/solana/pools/{address}/trades — recent trades.
 * `limit` is applied client-side (the endpoint takes no limit param).
 */
export async function getPoolTrades(
  poolAddress: string,
  limit = 100,
): Promise<PoolTradesResult> {
  const { body, sourceUrl } = await fetchJson(
    `/onchain/networks/solana/pools/${poolAddress}/trades`,
  );
  const data = (body as { data?: unknown })?.data;
  if (!Array.isArray(data)) {
    throw new Error(`CoinGecko trades ${poolAddress}: unexpected response shape`);
  }
  const trades: PoolTrade[] = data.slice(0, limit).map((row) => {
    const a = (row as { attributes?: Record<string, unknown> })
      ?.attributes ?? {};
    return {
      txHash: typeof a.tx_hash === "string" ? a.tx_hash : "",
      kind: a.kind === "sell" ? "sell" : "buy",
      priceUsd:
        numOrNull(a.price_from_in_usd as Num)
        ?? numOrNull(a.price_to_in_usd as Num),
      volumeUsd: numOrNull(a.volume_in_usd as Num),
      timestamp:
        typeof a.block_timestamp === "string" ? a.block_timestamp : null,
    };
  });
  return { trades, sourceUrl };
}

/** Live price + liquidity for re-checks (reuses getPool). */
export async function getPoolPriceNow(
  poolAddress: string,
): Promise<{ priceUsd: number; liquidityUsd: number; sourceUrl: string }> {
  const pool = await getPool(poolAddress);
  return {
    priceUsd: pool.priceUsd,
    liquidityUsd: pool.liquidityUsd,
    sourceUrl: pool.sourceUrl,
  };
}
