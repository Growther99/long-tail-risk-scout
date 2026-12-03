// Thin CLI: run one live scout pass and print a summary table.
import { loadLedger } from "../lib/agent/memory";
import { runScout } from "../lib/agent/runner";

async function main(): Promise<void> {
  const report = await runScout({ limit: 8 });
  const ledger = await loadLedger();
  const byId = new Map(ledger.verdicts.map((v) => [v.id, v]));

  console.log(`\nLong-Tail Risk Scout — ${report.runId} (tier: ${report.tier})`);
  console.log(
    `Considered ${report.poolsConsidered} new pools, scored ${report.poolsScored} ` +
      `(SCOUT ${report.verdicts.SCOUT} / WATCH ${report.verdicts.WATCH} / AVOID ${report.verdicts.AVOID})`,
  );
  console.log("-".repeat(96));
  console.log(
    `${"SYMBOL".padEnd(12)} ${"VERDICT".padEnd(8)} ${"SCORE".padEnd(6)} TOP REASON`,
  );
  console.log("-".repeat(96));
  for (const id of report.verdictIds) {
    const v = byId.get(id);
    if (!v) continue;
    console.log(
      `${v.tokenSymbol.slice(0, 11).padEnd(12)} ${v.verdict.padEnd(8)} ${String(v.score).padEnd(6)} ${v.reasons[0] ?? ""}`,
    );
  }
  console.log("-".repeat(96));
  if (report.gaps.length > 0) {
    console.log("Gaps:");
    for (const g of report.gaps) console.log(`  - ${g}`);
  }
  if (report.errors.length > 0) {
    console.log("Errors:");
    for (const e of report.errors) console.log(`  - ${e}`);
  }
  console.log(`Run report: data/runs/${report.runId}.json`);
  console.log(`Ledger verdicts: ${ledger.verdicts.length}\n`);
}

main().catch((err) => {
  console.error("scout failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
