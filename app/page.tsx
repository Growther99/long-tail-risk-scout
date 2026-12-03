import { promises as fs } from "node:fs";
import path from "node:path";
import { loadLedger, hitRate, runsDir } from "@/lib/agent/memory";
import type { RunReport, VerdictKind } from "@/lib/agent/types";

export const dynamic = "force-dynamic";

const VERDICT_KINDS: VerdictKind[] = ["SCOUT", "WATCH", "AVOID"];

function fmtUsd(n: number): string {
  if (!Number.isFinite(n)) return "—";
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}k`;
  return `$${n.toFixed(0)}`;
}

/** Pool age at verdict time, e.g. "26m", "5h", "2d". */
function fmtAge(poolCreatedAt: string, verdictAt: string): string {
  const ms =
    new Date(verdictAt).getTime() - new Date(poolCreatedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const mins = Math.floor(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Newest data/runs/run-*.json, or null when there are no runs yet. */
async function loadLatestRun(): Promise<RunReport | null> {
  try {
    const files = (await fs.readdir(runsDir())).filter(
      (f) => f.startsWith("run-") && f.endsWith(".json"),
    );
    if (files.length === 0) return null;
    const withMtime = await Promise.all(
      files.map(async (f) => ({
        file: f,
        mtime: (await fs.stat(path.join(runsDir(), f))).mtimeMs,
      })),
    );
    withMtime.sort((a, b) => b.mtime - a.mtime);
    const raw = await fs.readFile(
      path.join(runsDir(), withMtime[0].file),
      "utf-8",
    );
    return JSON.parse(raw) as RunReport;
  } catch {
    return null;
  }
}

export default async function Home() {
  const ledger = await loadLedger();
  const rates = Object.fromEntries(
    VERDICT_KINDS.map((k) => [k, hitRate(ledger, k)]),
  ) as Record<VerdictKind, ReturnType<typeof hitRate>>;
  const latestRun = await loadLatestRun();
  const verdicts = [...ledger.verdicts].sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );

  return (
    <main className="wrap">
      <header>
        <h1>Long-Tail Risk Scout</h1>
        <p className="lede">
          Autonomous scout of new Solana pools. Every run it screens pools
          created in the last 48h, runs a due-diligence checklist on each
          candidate, and publishes a scored verdict — SCOUT / WATCH / AVOID —
          with a written reason. Every verdict is stored in a ledger and
          re-checked after 24h and 7d.
        </p>
        <p className="muted">
          Runs on a schedule, no human in the loop. Ledger:{" "}
          {ledger.verdicts.length} verdict
          {ledger.verdicts.length === 1 ? "" : "s"}
          {ledger.updatedAt ? ` · updated ${fmtTime(ledger.updatedAt)} WIB` : ""}
        </p>
      </header>

      <section>
        <h2>Measured hit rate (24h re-checks)</h2>
        <p className="muted">
          Judged by rule 24h after each verdict — measured, not claimed.
        </p>
        <div className="cards">
          {VERDICT_KINDS.map((kind) => {
            const h = rates[kind];
            return (
              <div className="card" key={kind}>
                <h3>{kind}</h3>
                {h.rate === null ? (
                  <>
                    <div className="big">—</div>
                    <div className="sub">no 24h re-checks yet</div>
                  </>
                ) : (
                  <>
                    <div className="big">{(h.rate * 100).toFixed(0)}%</div>
                    <div className="sub">
                      {h.correct}/{h.checked} correct
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section>
        <h2>Latest run</h2>
        {latestRun === null ? (
          <p className="muted">no runs yet</p>
        ) : (
          <div className="runline">
            <span>
              Run <code>{latestRun.runId}</code>
            </span>
            <span>
              Finished {fmtTime(latestRun.finishedAt)} WIB · tier{" "}
              <strong>{latestRun.tier}</strong>
            </span>
            <span>
              Pools considered <strong>{latestRun.poolsConsidered}</strong> ·
              scored <strong>{latestRun.poolsScored}</strong>
            </span>
            <span>
              SCOUT <strong>{latestRun.verdicts.SCOUT}</strong> · WATCH{" "}
              <strong>{latestRun.verdicts.WATCH}</strong> · AVOID{" "}
              <strong>{latestRun.verdicts.AVOID}</strong>
            </span>
            {latestRun.gaps.length > 0 && (
              <span className="muted">
                Gaps: {latestRun.gaps.join("; ")}
              </span>
            )}
            {latestRun.errors.length > 0 && (
              <span className="muted">
                Errors: {latestRun.errors.join("; ")}
              </span>
            )}
          </div>
        )}
      </section>

      <section>
        <h2>Verdicts ({verdicts.length})</h2>
        {verdicts.length === 0 ? (
          <p className="muted">
            No verdicts yet — run <code>npm run scout</code>.
          </p>
        ) : (
          <table className="verdicts">
            <thead>
              <tr>
                <th>Token</th>
                <th>Verdict</th>
                <th>Score</th>
                <th>Top reason</th>
                <th>Pool age</th>
                <th>Liquidity</th>
                <th>Links</th>
              </tr>
            </thead>
            <tbody>
              {verdicts.map((v) => {
                const apiSource = v.checks[0]?.sourceUrl;
                return (
                  <tr key={v.id}>
                    <td>
                      <span className="sym">{v.tokenSymbol}</span>{" "}
                      <span className="name">{v.tokenName}</span>
                      <br />
                      <span className="muted">{v.dexId}</span>
                    </td>
                    <td>
                      <span className={`badge badge-${v.verdict}`}>
                        {v.verdict}
                      </span>
                    </td>
                    <td>{v.score}</td>
                    <td>{v.reasons[0] ?? "—"}</td>
                    <td>{fmtAge(v.poolCreatedAt, v.createdAt)}</td>
                    <td>{fmtUsd(v.snapshot.liquidityUsd)}</td>
                    <td>
                      <span className="links">
                        <a
                          href={`https://www.geckoterminal.com/solana/pools/${v.poolAddress}`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Pair ↗
                        </a>
                        {apiSource ? (
                          <a href={apiSource} target="_blank" rel="noreferrer">
                            API source ↗
                          </a>
                        ) : (
                          <span className="muted">no API source</span>
                        )}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>

      <section>
        <h2>How it works</h2>
        <ol className="howto">
          <li>
            <strong>Discover</strong> — every 6h the scout pulls the newest
            Solana pools from the CoinGecko onchain feed (pools created in
            the last 48h).
          </li>
          <li>
            <strong>Diligence</strong> — each candidate gets a deterministic
            checklist: mint/freeze authority from Solana RPC, holder
            concentration, sellability from recent trades, and the
            GeckoTerminal score.
          </li>
          <li>
            <strong>Verdict</strong> — a weighted score maps to SCOUT /
            WATCH / AVOID with a written reason. Every number links to the
            CoinGecko API call behind it.
          </li>
          <li>
            <strong>Memory</strong> — every verdict is stored in a ledger
            and judged right or wrong 24h and 7d later, by rule, on live
            data. The hit rates above are measured from those re-checks,
            and checklist weights auto-tune from them over time.
          </li>
        </ol>
        <p className="howto">
          This is <strong>not</strong> the Builder Kit recipe. The kit&apos;s
          agent is a reactive Q&amp;A brief generator: one wallet + one
          question → one brief, with no memory across runs, no autonomy (it
          only runs when a human asks), no decisions, and no follow-up. The
          Risk Scout is an autonomous scheduled scout with a verdict ledger:
          it decides, remembers, and is graded on its own past calls.
        </p>
      </section>

      <footer>
        Data by CoinGecko API. All data is live — no mock data anywhere.
        <br />
        Read-only agent — never touches funds, never signs, never trades.
        Latest verdicts as JSON: <a href="/api/brief">/api/brief</a>
      </footer>
    </main>
  );
}
