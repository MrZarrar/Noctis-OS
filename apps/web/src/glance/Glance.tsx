import { IntelligenceRenderer, semantic, typography } from "@noctis/ui";
import type { CSSProperties, ReactNode } from "react";

import type { CoreTransport } from "../transport/CoreTransport.js";
import {
  freshness,
  glanceView,
  since,
  type FinishedRow,
  type Freshness,
  type GlanceView,
  type NeedRow,
  type RunningRow,
  type TodoRow,
} from "./model.js";
import "./glance.css";
import { useGlance } from "./useGlance.js";

/**
 * The glance panel: a landscape window in the middle of the second monitor,
 * meant to be looked at in passing while something else has the focus. The
 * Presence sphere on the left moves with the work (thinking while sessions run,
 * waiting while something needs the owner); the clock, a one-line summary and
 * the open to-dos sit under it. The right side holds the sessions, what needs
 * the owner, and what just finished. It only reads: every row is a link to the
 * page where the thing is actually done.
 */

const INK = typography.color.primary;
const MUTED = typography.color.muted;
const FAINT = "rgba(231, 230, 238, 0.42)";
const LINE = "rgba(255, 255, 255, 0.07)";
const CARD = "rgba(255, 255, 255, 0.035)";

const TONE: Record<Freshness["level"], string> = {
  connecting: semantic.unavailable,
  live: semantic.current,
  stale: semantic.stale,
  reconnecting: semantic.stale,
  offline: semantic.error,
};

const STATUS_TONE: Record<RunningRow["status"], string> = {
  Running: semantic.current,
  Live: semantic.current,
  Queued: semantic.unavailable,
  "Waiting on you": semantic.approval,
};

const OUTCOME: Record<FinishedRow["outcome"], { tone: string; word: string }> = {
  completed: { tone: semantic.success, word: "Done" },
  failed: { tone: semantic.error, word: "Failed" },
  cancelled: { tone: semantic.unavailable, word: "Stopped" },
};

const text = (size: number, weight = 400, color: string = INK): CSSProperties => ({
  fontFamily: typography.family,
  fontSize: size,
  fontWeight: weight,
  color,
  margin: 0,
});
const clip: CSSProperties = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  minWidth: 0,
};

function Dot({ tone, pulse = false, size = 8 }: { tone: string; pulse?: boolean; size?: number }) {
  return (
    <span
      aria-hidden
      className={pulse ? "glance-pulse" : undefined}
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        background: tone,
        flexShrink: 0,
        display: "inline-block",
      }}
    />
  );
}

function Heading({ title, count }: { title: string; count: number }): JSX.Element {
  return (
    <h2 style={{ ...text(17, 600), display: "flex", alignItems: "baseline", gap: 10 }}>
      {title}
      <span style={text(15, 500, FAINT)}>{count}</span>
    </h2>
  );
}

function Section({
  title,
  count,
  empty,
  children,
  style,
}: {
  title: string;
  count: number;
  empty: string;
  children: ReactNode;
  style?: CSSProperties;
}): JSX.Element {
  return (
    <section aria-label={title} style={{ display: "grid", gap: 12, minWidth: 0, ...style }}>
      <Heading title={title} count={count} />
      {count === 0 ? (
        <p style={text(14, 400, FAINT)}>{empty}</p>
      ) : (
        <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 10 }}>
          {children}
        </ul>
      )}
    </section>
  );
}

function Session({ row, now }: { row: RunningRow; now: number }): JSX.Element {
  const tone = STATUS_TONE[row.status];
  const moving = row.status === "Running" || row.status === "Live";
  return (
    <li data-glance-row={row.id} className="glance-row" style={{ minWidth: 0 }}>
      <a href={row.href} target="_blank" rel="noreferrer">
        <div
          style={{
            display: "grid",
            gap: 8,
            padding: "16px 18px",
            borderRadius: 16,
            background: CARD,
            border: `1px solid ${LINE}`,
            transition: "background 160ms ease",
            minHeight: 112,
            boxSizing: "border-box",
          }}
        >
          <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            <Dot tone={tone} pulse={moving} />
            <span style={text(13, 500, tone)}>{row.status}</span>
            <span style={{ ...text(13, 400, FAINT), marginLeft: "auto" }}>
              {since(row.updatedAt, now)}
            </span>
          </span>
          <span style={{ ...text(19, 600), ...clip }}>{row.title}</span>
          <span
            style={{
              ...text(15, 400, MUTED),
              display: "-webkit-box",
              WebkitLineClamp: 2,
              WebkitBoxOrient: "vertical",
              overflow: "hidden",
            }}
          >
            {row.update}
          </span>
          <span style={{ ...text(13, 400, FAINT), ...clip }}>{row.agent}</span>
        </div>
      </a>
    </li>
  );
}

function Need({ row, now }: { row: NeedRow; now: number }): JSX.Element {
  return (
    <li data-glance-row={row.id} className="glance-row">
      <a href={row.href} target="_blank" rel="noreferrer">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 16,
            padding: "14px 18px",
            borderRadius: 14,
            background: `linear-gradient(90deg, ${semantic.approval}1f, ${CARD} 55%)`,
            border: `1px solid ${semantic.approval}40`,
            transition: "background 160ms ease",
          }}
        >
          <Dot tone={semantic.approval} pulse size={9} />
          <span style={{ display: "grid", gap: 3, minWidth: 0, flex: 1 }}>
            <span style={{ ...text(16, 600), ...clip }}>{row.title}</span>
            <span style={{ ...text(13, 400, MUTED), ...clip }}>
              {row.detail} · {since(row.raisedAt, now)}
            </span>
          </span>
          <span
            style={{
              ...text(13, 600, semantic.approval),
              padding: "6px 12px",
              borderRadius: 999,
              border: `1px solid ${semantic.approval}66`,
              flexShrink: 0,
            }}
          >
            {row.kind === "approval" ? "Review" : "Answer"}
          </span>
        </div>
      </a>
    </li>
  );
}

function clock(iso: string | number): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function Finished({ row }: { row: FinishedRow }): JSX.Element {
  const outcome = OUTCOME[row.outcome];
  return (
    <li data-glance-row={row.id} className="glance-row">
      <a href={row.href} target="_blank" rel="noreferrer">
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "52px 14px minmax(0, 1fr) auto",
            alignItems: "center",
            columnGap: 10,
            padding: "8px 10px",
            borderRadius: 10,
            transition: "background 160ms ease",
          }}
        >
          <span style={{ ...text(13, 500, FAINT), fontVariantNumeric: "tabular-nums" }}>
            {clock(row.finishedAt)}
          </span>
          <Dot tone={outcome.tone} />
          <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
            <span style={{ ...text(15, 600), ...clip }}>{row.title}</span>
            {row.detail !== undefined && (
              <span style={{ ...text(13, 400, MUTED), ...clip }}>{row.detail}</span>
            )}
          </span>
          <span style={text(13, 600, outcome.tone)}>{outcome.word}</span>
        </div>
      </a>
    </li>
  );
}

function Todo({ row }: { row: TodoRow }): JSX.Element {
  return (
    <li data-glance-row={row.id} className="glance-row">
      <a href={row.href} target="_blank" rel="noreferrer">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            padding: "7px 8px",
            borderRadius: 10,
            transition: "background 160ms ease",
          }}
        >
          <span
            aria-hidden
            style={{
              width: 14,
              height: 14,
              borderRadius: 999,
              border: `1.5px solid ${FAINT}`,
              flexShrink: 0,
            }}
          />
          <span style={{ ...text(15, 400), ...clip, flex: 1 }}>{row.text}</span>
          {row.withJarvis && <span style={text(12, 500, semantic.approval)}>With Jarvis</span>}
        </div>
      </a>
    </li>
  );
}

function summary(view: GlanceView): string {
  const parts = [
    view.running.length > 0 &&
      `${String(view.running.length)} session${view.running.length === 1 ? "" : "s"} running`,
    view.needs.length > 0 && `${String(view.needs.length)} waiting on you`,
  ].filter(Boolean);
  return parts.length === 0 ? "All quiet." : `${parts.join(", ")}.`;
}

export function Glance({ transport }: { transport: CoreTransport | undefined }): JSX.Element {
  const { snapshot, lastOk, failing, now } = useGlance(transport);
  const fresh = freshness({ lastOk, failing }, now);
  const view =
    snapshot === undefined ? undefined : glanceView(snapshot, now, window.location.origin);
  const trusted = fresh.level === "live" || fresh.level === "connecting";
  const day = new Date(now).toLocaleDateString([], {
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  return (
    <main
      data-glance={fresh.level}
      style={{
        height: "100vh",
        boxSizing: "border-box",
        overflow: "hidden",
        background: "linear-gradient(160deg, #0d0c16 0%, #07060c 55%, #050409 100%)",
        color: INK,
        display: "grid",
        gridTemplateColumns: "minmax(300px, 36%) minmax(0, 1fr)",
        gap: 36,
        padding: "32px 36px",
      }}
    >
      <aside
        aria-label="Presence"
        style={{
          display: "grid",
          gridTemplateRows: "auto auto auto minmax(0, 1fr)",
          gap: 18,
          minHeight: 0,
        }}
      >
        <div style={{ width: "100%", aspectRatio: "1", maxHeight: 360, justifySelf: "center" }}>
          <IntelligenceRenderer identityId="vesper" state={view?.mood ?? "idle"} />
        </div>

        <div style={{ display: "grid", gap: 4 }}>
          <span
            style={{
              ...text(64, 300),
              letterSpacing: "-0.02em",
              lineHeight: 1,
              fontVariantNumeric: "tabular-nums",
            }}
          >
            {clock(now)}
          </span>
          <span style={text(16, 400, MUTED)}>{day}</span>
        </div>

        <div style={{ display: "grid", gap: 8 }}>
          {view !== undefined && <span style={text(17, 500)}>{summary(view)}</span>}
          <span
            role="status"
            data-glance-status
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              ...text(13, 500, trusted ? FAINT : TONE[fresh.level]),
            }}
          >
            <Dot tone={TONE[fresh.level]} pulse={fresh.level === "live"} size={7} />
            {fresh.label}
          </span>
        </div>

        {view !== undefined && (
          <Section
            title="To-dos"
            count={view.todoCount}
            empty="Nothing on your list."
            style={{
              alignContent: "start",
              overflow: "hidden",
              borderTop: `1px solid ${LINE}`,
              paddingTop: 18,
              opacity: trusted ? 1 : 0.5,
            }}
          >
            {view.todos.map((row) => (
              <Todo key={row.id} row={row} />
            ))}
          </Section>
        )}
      </aside>

      <div
        className="glance-scroll"
        style={{ display: "grid", alignContent: "start", gap: 28, minHeight: 0, overflowY: "auto" }}
      >
        {!trusted && (
          <p
            role="alert"
            data-glance-banner
            style={{
              ...text(14, 500, TONE[fresh.level]),
              padding: "12px 16px",
              borderRadius: 12,
              border: `1px solid ${TONE[fresh.level]}55`,
              background: `${TONE[fresh.level]}12`,
            }}
          >
            {view === undefined
              ? "Noctis has not answered yet. This panel keeps trying."
              : "These lists may be out of date. They update by themselves once Noctis answers again."}
          </p>
        )}

        {view !== undefined && (
          <div
            style={{
              display: "grid",
              gap: 30,
              opacity: trusted ? 1 : 0.5,
              transition: "opacity 240ms ease",
            }}
          >
            <section aria-label="Sessions" style={{ display: "grid", gap: 12 }}>
              <Heading title="Sessions" count={view.running.length} />
              {view.running.length === 0 ? (
                <p style={text(14, 400, FAINT)}>Nothing running.</p>
              ) : (
                <ul
                  style={{
                    listStyle: "none",
                    margin: 0,
                    padding: 0,
                    display: "grid",
                    gap: 12,
                    gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))",
                  }}
                >
                  {view.running.map((row) => (
                    <Session key={row.id} row={row} now={now} />
                  ))}
                </ul>
              )}
            </section>

            <Section title="Needs you" count={view.needs.length} empty="Nothing waiting on you.">
              {view.needs.map((row) => (
                <Need key={row.id} row={row} now={now} />
              ))}
            </Section>

            <Section
              title="Recently finished"
              count={view.finished.length}
              empty="Nothing finished in the last 12 hours."
            >
              {view.finished.map((row) => (
                <Finished key={row.id} row={row} />
              ))}
            </Section>
          </div>
        )}
      </div>
    </main>
  );
}
