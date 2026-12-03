import { NextResponse } from "next/server";
import { runRecheck } from "@/lib/agent/recheck";

export const dynamic = "force-dynamic";

/**
 * POST /api/recheck — re-check due verdicts (24h / 7d) against live prices.
 * Same guard as /api/run: header `x-cron-secret` === process.env.CRON_SECRET.
 * 401 when the secret is wrong, 503 when CRON_SECRET is unset.
 * Returns the RecheckReport as JSON; persistence failures never crash it
 * (see lib/agent/memory.ts — the report carries `persisted: false` then).
 */
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "CRON_SECRET is not configured" },
      { status: 503 },
    );
  }

  const provided = req.headers.get("x-cron-secret");
  if (provided !== secret) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const report = await runRecheck();
  return NextResponse.json(report);
}
