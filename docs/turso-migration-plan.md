# Turso migration plan — persistent verdict ledger

**Status: PLAN ONLY. No Turso database or account has been created.**
Creating one needs the user's authorization (account + credentials are
user-held). This document is the complete plan so the migration can run
in one session once that decision lands.

## Why

Today the ledger is JSON (`data/ledger.json`, 18 verdicts as of 4 Dec
2026). On Vercel, writes land in the warm instance's `/tmp`
(`lib/agent/memory.ts`: `writableBaseDir()` → `os.tmpdir()/risk-scout`)
and are **lost on cold start / redeploy**. Consequences, all live now:

- The deployed dashboard shows the baked-in ledger plus only what the
  warm instance appended since deploy — the verdict count resets.
- 24h/7d re-check outcomes written after a deploy can vanish before
  they are ever baked into a new deployment.
- The "measured hit rate" differentiator is only as durable as the
  warm instance.

Turso (libSQL, serverless SQLite) fixes this with the smallest possible
change: one hosted database, the same narrow ledger interface, no new
runtime services.

## Current state (grounded in the code)

`lib/agent/memory.ts` already isolates persistence behind a narrow
interface, deliberately designed for this swap:

- `loadLedger()` — reads the writable copy first, falls back to the
  baked-in `data/ledger.json`.
- `saveLedger(ledger)` — writes the whole ledger, never throws.
- `appendVerdict(record)` — load + upsert by `record.id` + save.
- `runsDir()` — run reports (`data/runs/*.json`) live in the same
  writable base dir; `runner.ts` falls back to plain `/tmp` if the
  write fails.
- `hitRate(ledger, verdict)` and `judgeOutcome(...)` are pure functions
  over the loaded ledger — they need no changes.

Consumers of the interface (unchanged by this migration): `runner.ts`
(appends one verdict per scored pool), `recheck.ts` (updates
`outcome.*` fields), the dashboard API routes (read the ledger and
compute hit rates). The CoinGecko key, the cron secret, the scorer and
the judging rules are untouched.

Data to migrate: `data/ledger.json` (18 verdicts, 3 runs: 0141, 0143,
0149) + `data/runs/` (3 run reports + the daily brief). The ledger is
tiny and grows ~8 verdicts per run × 4 runs/day.

## Target design

- One Turso database, e.g. `risk-scout-ledger`.
- Two tables. `verdicts` mirrors `VerdictRecord`; `runs` mirrors
  `RunReport`. JSON-typed columns (`checks`, `reasons`, `snapshot`,
  `outcome`) stay JSON — libSQL stores them as TEXT and the client
  parses them, so the TypeScript types do not change.
- A new module, `lib/agent/ledger-store.ts`, implements the same
  functions (`loadLedger`, `saveLedger`, `appendVerdict`, `runsDir`
  equivalent) against Turso. `memory.ts` becomes a thin selector:
  **Turso when `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` are set,
  JSON otherwise** (local dev keeps working with zero accounts).
- Run reports move to the `runs` table; the JSON files in `data/runs/`
  stay as the local-dev record and the backfill source.

### Schema (draft — confirm against `@libsql/client` at implementation)

```sql
CREATE TABLE IF NOT EXISTS verdicts (
  id            TEXT PRIMARY KEY,          -- `${runId}:${poolAddress}`
  run_id        TEXT NOT NULL,
  created_at    TEXT NOT NULL,             -- ISO timestamp
  pool_address  TEXT NOT NULL,
  token_address TEXT NOT NULL,
  token_symbol  TEXT NOT NULL,
  token_name    TEXT NOT NULL,
  dex_id        TEXT NOT NULL,
  pool_created_at TEXT NOT NULL,
  verdict       TEXT NOT NULL,             -- SCOUT | WATCH | AVOID
  score         INTEGER NOT NULL,
  checks        TEXT NOT NULL,             -- JSON: CheckResult[]
  reasons       TEXT NOT NULL,             -- JSON: string[]
  snapshot      TEXT NOT NULL,             -- JSON
  outcome       TEXT NOT NULL              -- JSON
);
CREATE INDEX IF NOT EXISTS idx_verdicts_run_id ON verdicts (run_id);
CREATE INDEX IF NOT EXISTS idx_verdicts_symbol_created ON verdicts (token_symbol, created_at);

CREATE TABLE IF NOT EXISTS runs (
  run_id        TEXT PRIMARY KEY,
  started_at    TEXT NOT NULL,
  finished_at   TEXT NOT NULL,
  tier          TEXT NOT NULL,
  pools_considered INTEGER NOT NULL,
  pools_scored  INTEGER NOT NULL,
  verdicts      TEXT NOT NULL,             -- JSON: { SCOUT, WATCH, AVOID }
  verdict_ids   TEXT NOT NULL,             -- JSON: string[]
  gaps          TEXT NOT NULL,             -- JSON: string[]
  errors        TEXT NOT NULL              -- JSON: string[]
);
```

## Steps (in order)

1. **[NEEDS USER] Create the Turso database.** In the Turso dashboard
   (or `turso` CLI): create database `risk-scout-ledger`, then create an
   auth token for it. The database URL and token are user-held secrets —
   the agent never sees them in chat; they go straight into env vars.
2. **Wire env vars (user-held, never committed).** Add
   `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` to the Vercel project
   (Production + Preview) and to local `.env.local` for testing.
   Confirm the free-tier limits (storage / rows read) at creation time;
   the ledger is tiny (18 verdicts, ~32/day), so it should sit far
   inside the free tier.
3. **Install the client.** `npm install @libsql/client`. No other new
   dependency. Confirm the client's serverless transport at
   implementation time (HTTP mode is preferred for short-lived Vercel
   functions over a persistent WebSocket).
4. **Implement the store.** `lib/agent/ledger-store.ts` with the same
   function names as `memory.ts`; `memory.ts` selects Turso when both
   env vars are present, JSON otherwise. Keep `saveLedger`'s never-throw
   contract: a Turso failure logs and returns `false`, the run continues
   (same behaviour as today's read-only-FS fallback).
5. **Backfill (idempotent).** One-off script `scripts/backfill-turso.ts`:
   reads `data/ledger.json` + `data/runs/*.json`, upserts every verdict
   (`INSERT ... ON CONFLICT(id) DO UPDATE`) and every run report.
   Re-running it must be a no-op — safe to run twice.
6. **Verify locally.** With `.env.local` set: `npm test`, then
   `npm run scout` against a Turso dev copy (or the real DB — one run
   appends ≤ 8 verdicts, visible in the dashboard). Confirm the new
   verdicts read back from Turso, not from JSON.
7. **Deploy + verify live.** Deploy to Vercel, trigger one scout run
   (GitHub Actions dispatch), then **redeploy and confirm the verdict
   count does not reset** — this is the test that proves the migration.
   Then confirm a 24h re-check writes its outcome to Turso.
8. **Cut over + document.** Remove the `/tmp` ledger path from the
   Vercel runtime (JSON remains the local-dev fallback only). Update
   `README.md` (ledger section) and this plan's status to DONE with the
   date and the post-migration verdict count.

## Timing note

The first 24h re-checks land **5 Dec ~01:49 WIB**. If the Turso
cutover happens after that, outcomes written to `/tmp` before cutover
may already be gone — the backfill can only copy what still exists in
the baked-in ledger / a warm instance. Prefer creating the database
**before 5 Dec 01:49 WIB**; otherwise accept that pre-cutover outcomes
live only in the baked-in ledger after the next deploy.

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| Auth token leaks (it is a credential) | Env vars only, never in the repo, chat, or logs; rotate in the Turso dashboard if ever exposed. |
| Turso unreachable at run time | `saveLedger` keeps its never-throw contract; the run continues and the gap is logged (same as today's read-only-FS fallback). |
| Backfill duplicates | Upsert by `id` (verdicts) / `run_id` (runs); re-runs are no-ops. |
| Schema drift vs `VerdictRecord` | The store is the single place that maps types ↔ rows; `npm test` + `tsc --noEmit` guard it. |
| Free-tier limits | Tiny data volume; confirm limits at creation; the JSON fallback stays available. |
| Rollback | Unset the two env vars (or redeploy without them) — the app falls back to the JSON ledger; nothing is deleted from Turso. |

## Out of scope

Scorer weights, judging rules, the GitHub Actions cron, the CoinGecko
key, and the demo video. This migration changes **where verdicts are
stored**, nothing about how they are decided.

## Decision needed from the user

1. Create the Turso database + auth token (dashboard or CLI), and put
   `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` into Vercel env vars
   (and `.env.local` for the local test). Estimated effort once the
   database exists: ~1–2 h implementation + verification.
