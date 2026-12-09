-- Comparison only. The existing Health report is the source of the current period.
CREATE TABLE health_period_metrics (
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  days REAL NOT NULL,
  metrics_json TEXT NOT NULL,
  PRIMARY KEY (period_start, period_end)
);
