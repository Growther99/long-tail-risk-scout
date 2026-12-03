import { NextResponse } from "next/server";
import { loadLedger, hitRate } from "@/lib/agent/memory";
import type { VerdictKind } from "@/lib/agent/types";

export const dynamic = "force-dynamic";

const VERDICT_KINDS: VerdictKind[] = ["SCOUT", "WATCH", "AVOID"];

export async function GET() {
  const ledger = await loadLedger();

  const counts: Record<VerdictKind, number> = { SCOUT: 0, WATCH: 0, AVOID: 0 };
  for (const v of ledger.verdicts) counts[v.verdict] += 1;

  const hitRates = Object.fromEntries(
    VERDICT_KINDS.map((k) => [k, hitRate(ledger, k)]),
  );

  // Latest 50 verdicts, newest first.
  const verdicts = [...ledger.verdicts]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 50);

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    counts,
    hitRates,
    verdicts,
  });
}
