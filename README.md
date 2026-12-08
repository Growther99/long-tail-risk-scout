# Long-Tail Risk Scout

Autonomous scheduled scout of **new Solana pools** for the
[Superteam x CoinGecko Long Tail hackathon](https://superteam.fun/earn/hackathon/long-tail)
(AI Agents track). Every run it screens pools created in the last 48h,
runs a due-diligence checklist on each candidate, and publishes a scored
verdict — **SCOUT / WATCH / AVOID** — with a written reason. Every number
links to the CoinGecko API call behind it.

**Live demo:** https://long-tail-risk-scout.vercel.app

**Demo video (2–3 min):** https://www.youtube.com/watch?v=U2GMGlHqbj8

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

## How a run works

1. **Discover** — `GET /onchain/networks/solana/new_pools`, keep pools
   < 48h old with ≥ $500 liquidity, top 8 by liquidity.
2. **Diligence** — per pool: pool detail, token info (GT Score), top-10
   holders, recent trades, mint/freeze authority from Solana RPC.
3. **Score** — deterministic weighted checklist (`lib/agent/scorer.ts`):
   mint authority 20, freeze authority 15, top-10 holders 20, GT Score 10,
   sellability 15, trade pattern 10, size floor 10. ≥ 70 SCOUT, 40–69
   WATCH, < 40 AVOID. No LLM in the score — it is fully reproducible.
4. **Remember** — every verdict is appended to the ledger
   (`data/ledger.json`) and re-checked 24h and 7d later by rule
   (`scripts/recheck.ts`): AVOID is right if the token lost ≥ 50% (price
   or liquidity), SCOUT is right if it did not lose ≥ 50%, WATCH is right
   if it moved < 50% either way.

Runs are triggered every 6h by GitHub Actions
(`.github/workflows/scout.yml`, `POST /api/run` with `x-cron-secret`),
or manually with `npm run scout`.

## Latest run (corrected scores)

Run `run-20261204-0149` (4 Dec 2026, 20 pools considered, 8 scored):

| Token | Recorded | Corrected | Verdict |
|---|---|---|---|
| GLACIER | 80 SCOUT | **65 WATCH** | corrected |
| Quantumcat | 88 SCOUT | **73 SCOUT** | corrected |
| ZTONKS | 88 SCOUT | **73 SCOUT** | corrected |
| SHELL | 88 SCOUT | **73 SCOUT** | corrected |
| PQC / HEHE / QGLOW / QCAT | 68 WATCH | 68 WATCH | unchanged |

Recorded totals were 4 SCOUT / 4 WATCH; **corrected totals are
3 SCOUT / 5 WATCH**.

Why: the top_holders parser only handled the endpoint's list shape. When
the endpoint returned an empty holder list, the scout computed a 0.0%
top-10 share and awarded a full pass (+20) instead of unknown (+5) — and
when it returned the single-object shape
(`{ data: { attributes: { holders: [...] } } }`) the data was discarded as
an unexpected shape. The parser now handles both shapes and treats an
empty holder list as unknown, not 0% (`lib/coingecko.ts`,
`parseTopHoldersResponse`). The correction is verified locally by
`npm test` (14 tests, incl. a score replay of all eight 0149 verdicts)
and `npx tsx scripts/verify-corrected-scores.ts`, which replays the run
from the recorded ledger and asserts the corrected totals.

The recorded verdicts in `data/ledger.json` keep their original scores —
history is not rewritten; the correction is documented here and applies
to every run after the fix.

## Latest clean run after the tier fix

Run `run-20261205-1052` (5 Dec 2026, 8 scored) is the first run with
real, differentiated scores after the fix below — **5 SCOUT @ 73**
(BTCTO, $Richie, TREND, DEAD, LIFE) and **3 WATCH @ 65** (TUPKA,
RACCOON-G, and one emoji-named token). The recheck step also ran for
the first time: 18 older verdicts received 24h outcomes. Ledger totals
after this run: **34 verdicts — 9 SCOUT / 25 WATCH / 0 AVOID**.
Measured hit rates: SCOUT 1/4 correct, WATCH 8/14 correct.

Why the runs before it scored flat: the deployment had
`COINGECKO_API_TIER=PRO` (uppercase) while the client only treats the
exact lowercase value `pro` as the Pro tier, so every call fell back to
the demo host and the Pro key was rejected (HTTP 400) — the scorer then
fell back to discovery rows and every pool scored a flat 54. Fixed
5 Dec 2026 (env corrected to `pro`, redeployed); the 10:52 run above
proves the fix with real scores.

## Verdict ledger & persistence

The ledger is persistent in Turso (libSQL) since 4 Dec 2026 — the
deployed dashboard reads and writes the same ledger across deploys and
cold starts. `data/ledger.json` remains in the repo as the committed
history that seeded it. Migration notes live in
[`docs/turso-migration-plan.md`](docs/turso-migration-plan.md).

## Setup

```bash
cp .env.example .env.local   # fill in COINGECKO_API_KEY (+ GROQ_API_KEY)
npm install
npm run scout                # one live scout pass (writes data/ledger.json)
npm run dev                  # dashboard at http://localhost:3000
```

`COINGECKO_API_TIER=demo` uses `x-cg-demo-api-key` against
`api.coingecko.com`; `pro` uses `x-cg-pro-api-key` against
`pro-api.coingecko.com`. Swap tiers by changing the env var only.

**No API key is in this repo, ever.** Keys live only in environment
variables (locally `.env.local`, on Vercel as project env vars) and are
never committed, never logged, and never sent to the browser. The server
is the only thing that calls CoinGecko with a key.

## Repo layout

```
app/                  # Next.js dashboard + /api/run, /api/brief, /api/recheck
lib/coingecko.ts      # CoinGecko client (Demo + Pro, rate-limit guard, cache)
lib/solana.ts         # Solana RPC: mint/freeze authority reads
lib/agent/
  types.ts            # shared types (every number carries a sourceUrl)
  scorer.ts           # deterministic weighted checklist -> SCOUT/WATCH/AVOID
  memory.ts           # verdict ledger (JSON now; Turso later) + hit-rate + judging rules
  brief.ts            # Groq reasoning -> prose rationale + daily brief
  runner.ts           # one scout run: discover -> diligence -> score -> store
  recheck.ts          # 24h/7d outcome re-checks
scripts/
  scout.ts            # CLI: npm run scout
  recheck.ts          # CLI: npm run recheck (24h/7d outcome re-checks)
  brief.ts            # CLI: npm run brief (daily brief generation)
  verify-corrected-scores.ts  # replay run-20261204-0149 with the top_holders fix
tests/
  top-holders.test.ts # parser shapes + 0149 score replay (npm test)
data/
  ledger.json         # verdict ledger (committed so the demo has history)
  runs/               # per-run reports
docs/
  turso-migration-plan.md  # persistent-ledger migration plan (Turso)
```

## Safety

Read-only by design. No wallet, no signing, no transactions, no funds.
The only outbound calls are CoinGecko, Solana RPC (read), and Groq (LLM).
