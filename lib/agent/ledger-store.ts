// Turso (libSQL) verdict ledger — the durable store for the Risk Scout.
//
// TRANSPORT (confirmed against @libsql/client 0.18.0): this module imports
// `createClient` from `@libsql/client/http`, whose createClient calls
// expandConfig(config, preferHttp=true). A `libsql://` database URL is
// therefore mapped to `https` and every statement goes over Hrana-over-HTTP
// (HttpClient, protocol "http") — no WebSocket is ever opened. That is the
// right shape for short-lived Vercel functions: one HTTPS request per
// statement/batch, no persistent connection to keep alive.
//
// The database does NOT have to exist for the app to run: every function
// here returns a safe fallback (empty ledger / false) when the env vars are
// absent or Turso is unreachable, and nothing in this module ever throws.
// `memory.ts` selects this store only when TURSO_DATABASE_URL +
// TURSO_AUTH_TOKEN are both set; otherwise the JSON ledger is used.
//
// SECURITY: the auth token is read from process.env and is never logged.
// Error messages below intentionally carry no URL, token, or row content.

import { createClient, type Client, type InArgs } from "@libsql/client/http";
import type { Ledger, RunReport, VerdictRecord } from "./types";

/**
 * Schema (draft from docs/turso-migration-plan.md, confirmed at
 * implementation). One deviation: the plan's `runs` table has no
 * `persisted` column, but RunReport carries `persisted: boolean`, so the
 * table keeps it (INTEGER 0/1, DEFAULT 1) for exact round-trips. A row's
 * presence in this table already means it is durably stored; backfilled
 * rows default to 1.
 */
const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS verdicts (
  id            TEXT PRIMARY KEY,
  run_id        TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  pool_address  TEXT NOT NULL,
  token_address TEXT NOT NULL,
  token_symbol  TEXT NOT NULL,
  token_name    TEXT NOT NULL,
  dex_id        TEXT NOT NULL,
  pool_created_at TEXT NOT NULL,
  verdict       TEXT NOT NULL,
  score         INTEGER NOT NULL,
  checks        TEXT NOT NULL,
  reasons       TEXT NOT NULL,
  snapshot      TEXT NOT NULL,
  outcome       TEXT NOT NULL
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
  verdicts      TEXT NOT NULL,
  verdict_ids   TEXT NOT NULL,
  gaps          TEXT NOT NULL,
  errors        TEXT NOT NULL,
  persisted     INTEGER NOT NULL DEFAULT 1
);
`;

const UPSERT_VERDICT_SQL = `
INSERT INTO verdicts (id, run_id, created_at, pool_address, token_address, token_symbol, token_name, dex_id, pool_created_at, verdict, score, checks, reasons, snapshot, outcome)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(id) DO UPDATE SET
  run_id=excluded.run_id,
  created_at=excluded.created_at,
  pool_address=excluded.pool_address,
  token_address=excluded.token_address,
  token_symbol=excluded.token_symbol,
  token_name=excluded.token_name,
  dex_id=excluded.dex_id,
  pool_created_at=excluded.pool_created_at,
  verdict=excluded.verdict,
  score=excluded.score,
  checks=excluded.checks,
  reasons=excluded.reasons,
  snapshot=excluded.snapshot,
  outcome=excluded.outcome`;

const UPSERT_RUN_SQL = `
INSERT INTO runs (run_id, started_at, finished_at, tier, pools_considered, pools_scored, verdicts, verdict_ids, gaps, errors, persisted)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(run_id) DO UPDATE SET
  started_at=excluded.started_at,
  finished_at=excluded.finished_at,
  tier=excluded.tier,
  pools_considered=excluded.pools_considered,
  pools_scored=excluded.pools_scored,
  verdicts=excluded.verdicts,
  verdict_ids=excluded.verdict_ids,
  gaps=excluded.gaps,
  errors=excluded.errors,
  persisted=excluded.persisted`;

/** Max statements per HTTP batch (keeps one request small). */
const BATCH_SIZE = 50;

/** True when both Turso env vars are set (the only gate memory.ts uses). */
export function isTursoConfigured(): boolean {
  return Boolean(
    process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN,
  );
}

/** Module-level client: the HTTP client is stateless per request, so one
 *  instance is safe to reuse across warm invocations. */
let client: Client | null = null;
let schemaReady: Promise<void> | null = null;

function getClient(): Client | null {
  const url = process.env.TURSO_DATABASE_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN;
  if (!url || !authToken) return null;
  if (!client) {
    client = createClient({ url, authToken });
  }
  return client;
}

/** Create the tables if they do not exist yet. Runs once per process;
 *  a failure returns false (callers fall back) and retries next call. */
async function ensureSchema(): Promise<boolean> {
  const c = getClient();
  if (!c) return false;
  try {
    if (!schemaReady) {
      schemaReady = c.executeMultiple(SCHEMA_SQL);
    }
    await schemaReady;
    return true;
  } catch (err) {
    schemaReady = null;
    console.warn(
      `turso schema not ready: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}

function verdictArgs(v: VerdictRecord): InArgs {
  return [
    v.id,
    v.runId,
    v.createdAt,
    v.poolAddress,
    v.tokenAddress,
    v.tokenSymbol,
    v.tokenName,
    v.dexId,
    v.poolCreatedAt,
    v.verdict,
    v.score,
    JSON.stringify(v.checks),
    JSON.stringify(v.reasons),
    JSON.stringify(v.snapshot),
    JSON.stringify(v.outcome),
  ];
}

function rowToVerdict(row: Record<string, unknown>): VerdictRecord {
  return {
    id: String(row.id),
    runId: String(row.run_id),
    createdAt: String(row.created_at),
    poolAddress: String(row.pool_address),
    tokenAddress: String(row.token_address),
    tokenSymbol: String(row.token_symbol),
    tokenName: String(row.token_name),
    dexId: String(row.dex_id),
    poolCreatedAt: String(row.pool_created_at),
    verdict: row.verdict as VerdictRecord["verdict"],
    score: Number(row.score),
    checks: JSON.parse(String(row.checks)) as VerdictRecord["checks"],
    reasons: JSON.parse(String(row.reasons)) as string[],
    snapshot: JSON.parse(String(row.snapshot)) as VerdictRecord["snapshot"],
    outcome: JSON.parse(String(row.outcome)) as VerdictRecord["outcome"],
  };
}

function rowToRunReport(row: Record<string, unknown>): RunReport {
  return {
    runId: String(row.run_id),
    startedAt: String(row.started_at),
    finishedAt: String(row.finished_at),
    tier: row.tier as RunReport["tier"],
    poolsConsidered: Number(row.pools_considered),
    poolsScored: Number(row.pools_scored),
    verdicts: JSON.parse(String(row.verdicts)) as RunReport["verdicts"],
    verdictIds: JSON.parse(String(row.verdict_ids)) as string[],
    gaps: JSON.parse(String(row.gaps)) as string[],
    errors: JSON.parse(String(row.errors)) as string[],
    persisted: Number(row.persisted) === 1,
  };
}

/** Load the whole ledger, oldest verdict first. Never throws: on any
 *  failure it returns an empty ledger (same shape as the JSON fallback). */
export async function loadLedger(): Promise<Ledger> {
  const empty: Ledger = {
    version: 1,
    updatedAt: new Date().toISOString(),
    verdicts: [],
  };
  const c = getClient();
  if (!c || !(await ensureSchema())) return empty;
  try {
    const res = await c.execute(
      "SELECT * FROM verdicts ORDER BY created_at ASC, id ASC",
    );
    const verdicts = res.rows.map((r) =>
      rowToVerdict(r as unknown as Record<string, unknown>),
    );
    return {
      version: 1,
      // No ledger-level timestamp is stored; the newest verdict is the
      // closest equivalent to the JSON ledger's updatedAt.
      updatedAt:
        verdicts.length > 0
          ? verdicts[verdicts.length - 1].createdAt
          : new Date().toISOString(),
      verdicts,
    };
  } catch (err) {
    console.warn(
      `turso loadLedger failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return empty;
  }
}

/**
 * Persist the whole ledger (upsert every verdict; never deletes).
 * NEVER throws: on failure it logs and returns false, same contract as
 * the JSON saveLedger — the run continues with the in-memory ledger.
 */
export async function saveLedger(ledger: Ledger): Promise<boolean> {
  ledger.updatedAt = new Date().toISOString();
  const c = getClient();
  if (!c || !(await ensureSchema())) return false;
  try {
    const stmts = ledger.verdicts.map((v) => ({
      sql: UPSERT_VERDICT_SQL,
      args: verdictArgs(v),
    }));
    for (let i = 0; i < stmts.length; i += BATCH_SIZE) {
      await c.batch(stmts.slice(i, i + BATCH_SIZE));
    }
    return true;
  } catch (err) {
    console.warn(
      `turso saveLedger failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}

/** Upsert one verdict by id. Never throws (a failure is logged only). */
export async function appendVerdict(record: VerdictRecord): Promise<void> {
  const c = getClient();
  if (!c || !(await ensureSchema())) return;
  try {
    await c.execute({ sql: UPSERT_VERDICT_SQL, args: verdictArgs(record) });
  } catch (err) {
    console.warn(
      `turso appendVerdict failed for ${record.id}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** Upsert one run report by run_id. Never throws; returns false on failure. */
export async function saveRunReport(report: RunReport): Promise<boolean> {
  const c = getClient();
  if (!c || !(await ensureSchema())) return false;
  try {
    await c.execute({
      sql: UPSERT_RUN_SQL,
      args: [
        report.runId,
        report.startedAt,
        report.finishedAt,
        report.tier,
        report.poolsConsidered,
        report.poolsScored,
        JSON.stringify(report.verdicts),
        JSON.stringify(report.verdictIds),
        JSON.stringify(report.gaps),
        JSON.stringify(report.errors),
        report.persisted ? 1 : 0,
      ],
    });
    return true;
  } catch (err) {
    console.warn(
      `turso saveRunReport failed for ${report.runId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}

/** All run reports, oldest first. Never throws: returns [] on failure. */
export async function listRunReports(): Promise<RunReport[]> {
  const c = getClient();
  if (!c || !(await ensureSchema())) return [];
  try {
    const res = await c.execute(
      "SELECT * FROM runs ORDER BY started_at ASC, run_id ASC",
    );
    return res.rows.map((r) =>
      rowToRunReport(r as unknown as Record<string, unknown>),
    );
  } catch (err) {
    console.warn(
      `turso listRunReports failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return [];
  }
}
