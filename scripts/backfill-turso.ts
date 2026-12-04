// One-off backfill: copy the JSON ledger + run reports into Turso.
// Idempotent by construction — every write is an upsert by id / run_id
// (INSERT ... ON CONFLICT DO UPDATE), so re-running it is a no-op.
//
// Requires TURSO_DATABASE_URL + TURSO_AUTH_TOKEN in the environment
// (read from .env.local by tsx? No — export them first, or run with
// `npx tsx` after sourcing them; the values are never printed).
// Run: npm run backfill-turso
//
// This script targets Turso explicitly (it imports ledger-store, not the
// memory selector): if the env vars are missing it fails loudly instead
// of silently writing JSON.

import { promises as fs } from "node:fs";
import path from "node:path";
import { ledgerPath } from "../lib/agent/memory";
import {
  isTursoConfigured,
  listRunReports,
  loadLedger,
  saveLedger,
  saveRunReport,
} from "../lib/agent/ledger-store";
import type { Ledger, RunReport } from "../lib/agent/types";

async function main(): Promise<void> {
  if (!isTursoConfigured()) {
    console.error(
      "backfill-turso: TURSO_DATABASE_URL and TURSO_AUTH_TOKEN must both " +
        "be set in the environment. The database does not exist yet — " +
        "create it first (docs/turso-migration-plan.md step 1).",
    );
    process.exit(1);
  }

  // 1. Verdicts — the baked-in ledger is the source of truth.
  const ledgerRaw = await fs.readFile(ledgerPath(), "utf-8");
  const ledger = JSON.parse(ledgerRaw) as Ledger;
  console.log(`Source ledger: ${ledger.verdicts.length} verdicts.`);
  const verdictsOk = await saveLedger(ledger);
  if (!verdictsOk) {
    console.error("backfill-turso: saveLedger to Turso failed.");
    process.exit(1);
  }

  // 2. Run reports — data/runs/run-*.json (the brief .md is skipped).
  //    The JSON files carry no `persisted` field; a row in Turso IS
  //    persisted, so they are stored with persisted=true.
  //    NOTE: the source is the BAKED-IN data/runs/ next to the ledger, not
  //    runsDir() from memory.ts — at Vercel build time runsDir() points at
  //    the writable dir (/tmp/risk-scout/runs), which is empty, so a
  //    backfill run during the build must read the repo files.
  const bakedRunsDir = path.join(path.dirname(ledgerPath()), "runs");
  const files = (await fs.readdir(bakedRunsDir)).filter(
    (f) => f.startsWith("run-") && f.endsWith(".json"),
  );
  console.log(`Source run reports: ${files.length} files.`);
  let runsOk = 0;
  for (const f of files) {
    const raw = await fs.readFile(path.join(bakedRunsDir, f), "utf-8");
    const parsed = JSON.parse(raw) as Omit<RunReport, "persisted">;
    const report: RunReport = { ...parsed, persisted: true };
    if (await saveRunReport(report)) runsOk++;
    else console.error(`backfill-turso: saveRunReport failed for ${report.runId}.`);
  }
  if (runsOk !== files.length) {
    console.error(
      `backfill-turso: only ${runsOk}/${files.length} run reports saved.`,
    );
    process.exit(1);
  }

  // 3. Verify by reading back from Turso (not from JSON).
  const back = await loadLedger();
  const backRuns = await listRunReports();
  console.log(
    `Turso now holds: ${back.verdicts.length} verdicts, ${backRuns.length} run reports.`,
  );
  const verdictIds = new Set(back.verdicts.map((v) => v.id));
  const missingVerdicts = ledger.verdicts.filter((v) => !verdictIds.has(v.id));
  const backRunIds = new Set(backRuns.map((r) => r.runId));
  const missingRuns = files
    .map((f) => f.replace(/\.json$/, ""))
    .filter((id) => !backRunIds.has(id));
  if (missingVerdicts.length > 0 || missingRuns.length > 0) {
    console.error(
      `backfill-turso: verification FAILED — missing ${missingVerdicts.length} verdicts, ${missingRuns.length} runs.`,
    );
    process.exit(1);
  }
  console.log("backfill-turso: OK — all verdicts and runs verified in Turso.");
}

main().catch((err) => {
  console.error(
    "backfill-turso failed:",
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});
