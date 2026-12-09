import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { GlucoseLive, HealthStatus } from "@noctis/contracts";
import {
  GlucoseLiveSchema,
  HEALTH_REPORT_STALE_AFTER_MS,
  HealthReportSchema,
} from "@noctis/contracts";
import { z } from "zod";

import { completedHealthPeriod, previousComparablePeriod, reportMetrics } from "../health/store.js";
import type { Kernel } from "../kernel.js";

export interface DotHealth {
  enabled(): boolean;
  glucose(): GlucoseLive;
  report(): Pick<HealthStatus, "granted" | "report">;
}

const onDemand = {
  inputSchema: z.strictObject({ ownerRequested: z.literal(true) }),
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};
const unavailable = { status: "unavailable" } as const;
const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

export function registerDotHealth(server: McpServer, kernel: Kernel, health?: DotHealth): void {
  const read = (project: (source: DotHealth) => unknown) => {
    try {
      return text(health?.enabled() ? project(health) : unavailable);
    } catch {
      // The backing services can throw while decoding a cache. Keep its contents private.
      return text(unavailable);
    }
  };
  server.registerTool(
    "latest_glucose",
    {
      ...onDemand,
      description:
        "Read the owner's latest sensor glucose only on the owner's direct request. Say when it is stale or unavailable.",
    },
    () =>
      read((source) => {
        const parsed = GlucoseLiveSchema.safeParse(source.glucose());
        if (!parsed.success || (parsed.data.state !== "ok" && parsed.data.state !== "stale"))
          return unavailable;
        const reading = parsed.data;
        return {
          status: reading.state === "ok" ? "current" : "stale",
          value: reading.mmol,
          unit: "mmol/L",
          sensorTimestamp: reading.at,
          ...(reading.trend === "unknown" ? {} : { trend: reading.trend }),
        };
      }),
  );

  server.registerTool(
    "weekly_health_report",
    {
      ...onDemand,
      description:
        "Read the existing weekly Health report only on the owner's direct request. Distinguish measured results from quoted report observations and suggestions. The report provides information only and does not authorize treatment changes.",
    },
    () =>
      read((source) => {
        const { granted, report: stored } = source.report();
        if (!granted || stored.state !== "ok") return unavailable;
        const parsed = HealthReportSchema.safeParse(stored.report);
        const now = kernel.clock.now();
        if (!parsed.success || !completedHealthPeriod(parsed.data, now)) return unavailable;
        const report = parsed.data;
        const metrics = reportMetrics(report.stats);
        const previous = previousComparablePeriod(kernel.db, report.period);
        const keys = Object.keys(metrics) as Array<keyof typeof metrics>;
        const changes = Object.fromEntries(
          keys.flatMap((key) => {
            const current = metrics[key];
            const before = previous?.metrics[key];
            return current == null || before == null
              ? []
              : [[key, Number((current - before).toFixed(4))]];
          }),
        );
        const staleSince =
          report.stale_since ??
          (now - Date.parse(report.generated_at) > HEALTH_REPORT_STALE_AFTER_MS
            ? report.generated_at
            : null);
        return {
          status: staleSince === null ? "current" : "stale",
          period: { start: report.period.start, end: report.period.end, days: report.period.days },
          source: "glycolens",
          reportSummary: report.summary,
          summarySource: report.summary_source,
          generatedAt: report.generated_at,
          dataThrough: report.data_through,
          receivedAt: stored.receivedAt,
          staleSince,
          glucoseUnit: "mmol/L",
          metrics,
          windows: report.windows.map((window) => ({
            name: window.name,
            start: window.start,
            end: window.end,
            metrics: reportMetrics(window),
          })),
          comparison:
            previous === undefined || Object.keys(changes).length === 0
              ? unavailable
              : { status: "available", period: previous.period, changes },
          observations: report.findings.map(
            ({ rule, window, text: observation, events, hits }) => ({
              rule,
              window,
              observation,
              events,
              hits,
            }),
          ),
          watching: report.watching.map(({ window, rule, reason }) => ({ window, rule, reason })),
          reportSuggestions: report.suggestions.map(
            ({
              window,
              setting,
              text: suggestion,
              status,
              direction,
              current,
              proposed,
              step_pct,
            }) => ({
              window,
              setting,
              suggestion,
              status,
              direction,
              current,
              proposed,
              stepPercent: step_pct,
            }),
          ),
        };
      }),
  );
}
