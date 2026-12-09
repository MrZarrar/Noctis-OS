import type { HealthReport, HealthStats } from "@noctis/contracts";
import { HealthReportSchema } from "@noctis/contracts";

import type { NoctisDatabase } from "../db/connection.js";

export interface StoredHealthReport {
  state: "ok" | "unreadable" | "missing";
  body?: string;
  reason?: string;
  jobId: string;
  receivedAt: string;
}

export function parseHealthReport(
  text: string,
): { state: "ok"; report: HealthReport } | { state: "unreadable"; reason: string } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { state: "unreadable", reason: "report.json is not JSON" };
  }
  const parsed = HealthReportSchema.safeParse(json);
  if (parsed.success) return { state: "ok", report: parsed.data };
  // Error messages can contain readings; only expose the schema path and code.
  const issue = parsed.error.issues[0];
  return {
    state: "unreadable",
    reason: `${issue?.path.join(".") || "report"}: ${issue?.code ?? "invalid"}`,
  };
}

export function storeHealthReport(
  db: NoctisDatabase,
  row: StoredHealthReport,
  retainComparison = false,
): void {
  const previous = retainComparison ? readHealthReport(db) : undefined;
  if (previous?.state === "ok" && previous.body !== undefined) {
    const parsed = parseHealthReport(previous.body);
    if (
      parsed.state === "ok" &&
      completedHealthPeriod(parsed.report, Date.parse(previous.receivedAt))
    ) {
      const { period, stats } = parsed.report;
      db.prepare(
        `INSERT OR REPLACE INTO health_period_metrics (period_start, period_end, days, metrics_json)
        VALUES (?, ?, ?, ?)`,
      ).run(period.start, period.end, period.days, JSON.stringify(reportMetrics(stats)));
      db.exec(`DELETE FROM health_period_metrics WHERE (period_start, period_end) NOT IN
        (SELECT period_start, period_end FROM health_period_metrics ORDER BY period_end DESC LIMIT 12)`);
    }
  }
  db.prepare(
    `INSERT INTO health_report (id, state, body, reason, job_id, received_at) VALUES (1, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET state = excluded.state, body = excluded.body, reason = excluded.reason,
       job_id = excluded.job_id, received_at = excluded.received_at`,
  ).run(row.state, row.body ?? null, row.reason ?? null, row.jobId, row.receivedAt);
}

export function completedHealthPeriod(report: HealthReport, now: number): boolean {
  const start = Date.parse(report.period.start);
  const end = Date.parse(report.period.end);
  const generated = Date.parse(report.generated_at);
  return report.period.days > 0 && start < end && end <= generated && generated <= now;
}

export function reportMetrics(stats: HealthStats) {
  const { coverage, mean, tir, tbr, tbr_severe, tar, tar_severe, gmi, cv, min } = stats;
  return { coverage, mean, tir, tbr, tbr_severe, tar, tar_severe, gmi, cv, min };
}

export function previousComparablePeriod(db: NoctisDatabase, period: HealthReport["period"]) {
  const row = db
    .prepare(
      `SELECT period_start, period_end, days, metrics_json FROM health_period_metrics
    WHERE days = ? AND period_end <= ? ORDER BY period_end DESC, period_start DESC LIMIT 1`,
    )
    .get(period.days, period.start) as
    { period_start: string; period_end: string; days: number; metrics_json: string } | undefined;
  if (row === undefined) return undefined;
  return {
    period: { start: row.period_start, end: row.period_end, days: row.days },
    metrics: JSON.parse(row.metrics_json) as ReturnType<typeof reportMetrics>,
  };
}

export function readHealthReport(db: NoctisDatabase): StoredHealthReport | undefined {
  const row = db
    .prepare("SELECT state, body, reason, job_id, received_at FROM health_report WHERE id = 1")
    .get() as
    | {
        state: StoredHealthReport["state"];
        body: string | null;
        reason: string | null;
        job_id: string;
        received_at: string;
      }
    | undefined;
  if (row === undefined) return undefined;
  return {
    state: row.state,
    ...(row.body === null ? {} : { body: row.body }),
    ...(row.reason === null ? {} : { reason: row.reason }),
    jobId: row.job_id,
    receivedAt: row.received_at,
  };
}

export const proposedIds = (report: HealthReport): string[] =>
  report.suggestions.filter((s) => s.status === "proposed").map((s) => s.id);

export const suggestionIds = (report: HealthReport): Set<string> =>
  new Set(report.suggestions.map((s) => s.id));
