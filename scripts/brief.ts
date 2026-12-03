// CLI: generate the daily brief from the verdict ledger + latest run report.
//   npm run brief
// Writes data/runs/<YYYY-MM-DD>-brief.md and prints it to stdout.
// The brief is built from live ledger data only — never mock data.

import { promises as fs } from "node:fs";
import path from "node:path";
import { generateDailyBrief } from "../lib/agent/brief";
import { loadLedger, runsDir } from "../lib/agent/memory";
import type { RunReport } from "../lib/agent/types";

async function loadLatestRun(): Promise<RunReport | null> {
  let files: string[];
  try {
    files = await fs.readdir(runsDir());
  } catch {
    return null;
  }
  const reports: RunReport[] = [];
  for (const f of files.filter((x) => x.endsWith(".json"))) {
    try {
      const raw = await fs.readFile(path.join(runsDir(), f), "utf-8");
      const parsed = JSON.parse(raw) as RunReport;
      if (parsed && typeof parsed.runId === "string") reports.push(parsed);
    } catch {
      // Skip unreadable run files; the brief falls back to the ledger alone.
    }
  }
  if (reports.length === 0) return null;
  reports.sort((a, b) => (a.finishedAt < b.finishedAt ? 1 : -1));
  return reports[0];
}

async function main(): Promise<void> {
  const ledger = await loadLedger();
  const run = await loadLatestRun();
  const brief = await generateDailyBrief(ledger, run);
  const date = (run?.finishedAt ?? new Date().toISOString()).slice(0, 10);
  const outPath = path.join(runsDir(), `${date}-brief.md`);
  await fs.mkdir(runsDir(), { recursive: true });
  await fs.writeFile(outPath, brief, "utf-8");
  process.stdout.write(brief);
  console.error(`\n[brief] wrote ${outPath} (${ledger.verdicts.length} verdicts in ledger)`);
}

main().catch((err) => {
  console.error("[brief] failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
