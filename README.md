# Long-Tail Risk Scout

Autonomous scheduled scout of **new Solana pools** for the
[Superteam x CoinGecko Long Tail hackathon](https://superteam.fun/earn/hackathon/long-tail)
(AI Agents track). Every run it screens pools created in the last 48h,
runs a due-diligence checklist on each candidate, and publishes a scored
verdict — **SCOUT / WATCH / AVOID** — with a written reason. Every number
links to the CoinGecko API call behind it.

**Memory is the differentiator.** Every verdict goes into a ledger and is
re-checked after 24h and 7d. The dashboard shows a live, *measured* hit
rate per verdict class ("AVOID was right 11/13 times") — not a claimed
one. Checklist weights auto-tune from the ledger over time.

## How this differs from the Builder Kit recipe

The kit's "24/7 market agent" is a **reactive Q&A brief generator**: one
wallet + one question → one brief. No memory across runs, no autonomy (it
only runs when a human asks), no decisions, no follow-up.

This entry is different in kind, not in styling:

- **Autonomous** — runs on a schedule (every 6h via GitHub Actions cron),
  with no human in the loop.
- **Memory** — a persistent verdict ledger that changes future behaviour
  (weights auto-tune from measured outcomes).
- **Decisions with verifiable outcomes** — each verdict is judged right or
  wrong 24h/7d later, by rule, on live data.
- **Different job** — screening/judging the long tail, not answering
  portfolio questions.

What we reuse from the recipe (legitimately): the citation pattern (every
number links to the API call behind it) and the proxy principle (the
CoinGecko key is server-side only, never in the browser).

## How CoinGecko API is used

All market/onchain data comes live from the CoinGecko API — no mock data
anywhere. Discovery uses the onchain new-pools feed; diligence uses pool
detail, token info, top holders, and recent trades; re-checks use pool
detail + price history. With the hackathon Analyst key the scout also uses
`/onchain/pools/megafilter` (Analyst-exclusive) plus wallet PnL and
news/insights. Credit: **Data by CoinGecko API**.

## How Solana is used

Solana is the chain being screened: new pools on Solana, mint/freeze
authority read from Solana RPC (`getAccountInfo` on the token mint), and
all verdicts concern Solana tokens. The agent is read-only — it never
holds funds, never signs, never trades.

## Setup

```bash
cp .env.example .env.local   # fill in COINGECKO_API_KEY (+ GROQ_API_KEY)
npm install
npm run scout                # one live scout pass (writes data/ledger.json)
npm run dev                  # dashboard at http://localhost:3000
```

`COINGECKO_API_TIER=demo` uses `x-cg-demo-api-key` against
`api.coingecko.com`; `pro` uses `x-cg-pro-api-key` against
`pro-api.coingecko.com`. Swap tiers by changing the env var only — the
key is never committed.

## Repo layout

```
app/                  # Next.js dashboard + /api/run, /api/brief
lib/coingecko.ts      # CoinGecko client (Demo + Pro, rate-limit guard, cache)
lib/solana.ts         # Solana RPC: mint/freeze authority reads
lib/agent/
  types.ts            # shared types (every number carries a sourceUrl)
  scorer.ts           # deterministic weighted checklist -> SCOUT/WATCH/AVOID
  memory.ts           # verdict ledger (JSON now; Turso later) + hit-rate + judging rules
  brief.ts            # Groq reasoning -> prose rationale + daily brief
  runner.ts           # one scout run: discover -> diligence -> score -> store
scripts/
  scout.ts            # CLI: npm run scout
  recheck.ts          # CLI: npm run recheck (24h/7d outcome re-checks)
  brief.ts            # CLI: npm run brief (daily brief generation)
data/
  ledger.json         # verdict ledger (committed so the demo has history)
  runs/               # per-run reports
```

## Safety

Read-only by design. No wallet, no signing, no transactions, no funds.
The only outbound calls are CoinGecko, Solana RPC (read), and Groq (LLM).
