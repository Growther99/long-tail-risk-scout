// Thin CLI: re-check verdicts that are due (24h / 7d), judge the outcome,
// and update the ledger. Runs cleanly with "0 due" when nothing is due.
import { runRecheck } from "../lib/agent/recheck";

async function main(): Promise<void> {
  const report = await runRecheck();

  if (report.due === 0) {
    console.log("0 due — nothing to re-check.");
    return;
  }

  for (const r of report.results) {
    console.log(
      `${r.tokenSymbol} ${r.verdict}: price ${r.priceChange24hPct === null ? "n/a" : `${r.priceChange24hPct.toFixed(1)}%`} / liq ${r.liquidityChange24hPct === null ? "n/a" : `${r.liquidityChange24hPct.toFixed(1)}%`}` +
        (r.correct24h !== null ? ` | 24h correct=${r.correct24h}` : "") +
        (r.correct7d !== null ? ` | 7d correct=${r.correct7d}` : ""),
    );
  }

  console.log(
    `Re-check done: ${report.checked24h} x 24h, ${report.checked7d} x 7d (of ${report.due} due).`,
  );
  if (!report.persisted) {
    console.log("Note: ledger not persisted (writes unavailable on this host).");
  }
  for (const e of report.errors) console.log(`  - ${e}`);
}

main().catch((err) => {
  console.error("recheck failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
