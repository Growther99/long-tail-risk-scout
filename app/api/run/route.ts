import { NextResponse } from "next/server";
import type { RunReport } from "@/lib/agent/types";

export const dynamic = "force-dynamic";

type RunScoutFn = (opts?: { limit?: number }) => Promise<RunReport>;

/**
 * POST /api/run — trigger one scout run (cron entry point).
 * Requires header `x-cron-secret` === process.env.CRON_SECRET.
 * 401 when the secret is wrong, 503 when CRON_SECRET is unset or the
 * runner module is not present yet. Returns the RunReport as JSON.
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

  let limit: number | undefined;
  const rawLimit = new URL(req.url).searchParams.get("limit");
  if (rawLimit !== null) {
    const n = Number.parseInt(rawLimit, 10);
    if (Number.isFinite(n) && n > 0) limit = n;
  }

  let mod: unknown;
  try {
    // Dynamic import: the runner is built by a parallel agent and may not
    // exist yet. Importing it lazily keeps the failure a clean 503 here
    // instead of a build-time error in this route.
    mod = await import("@/lib/agent/runner");
  } catch (err) {
    return NextResponse.json(
      {
        error: "runner not available yet",
        detail: err instanceof Error ? err.message : String(err),
      },
      { status: 503 },
    );
  }

  const runScout = (mod as { runScout?: unknown }).runScout;
  if (typeof runScout !== "function") {
    return NextResponse.json(
      { error: "runner module does not export runScout" },
      { status: 503 },
    );
  }

  const report = await (runScout as RunScoutFn)(
    limit === undefined ? undefined : { limit },
  );
  return NextResponse.json(report);
}
