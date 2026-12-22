import { semantic } from "@noctis/ui";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import type { CoreTransport } from "../transport/CoreTransport.js";
import { Aurora } from "./Aurora.js";
import "./glance.css";
import { dragWindow, GRIPS, resizeWindow, shellWindow } from "../shell/host.js";
import {
  freshness,
  glanceView,
  since,
  type FinishedRow,
  type Freshness,
  type GlanceView,
  type NeedRow,
  type TodoRow,
} from "./model.js";
import { hear, quietLight } from "./music.js";
import { Orbit } from "./Orbit.js";
import { Music } from "./Player.js";
import { onFrame } from "./ticker.js";
import { AMBER, OUTCOME } from "./tones.js";
import { useGlance } from "./useGlance.js";

/**
 * The glance panel: a sheet of clear glass on the second monitor, meant to be
 * looked at in passing while something else has the focus. The sphere sits in
 * the middle with the sessions circling it, slow light behind them takes the
 * colour of the work, and the clock, to-dos, what needs the owner and what just
 * finished sit at the edges. It only reads: every row is a link to the page
 * where the thing is actually done.
 */

const TONE: Record<Freshness["level"], string> = {
  connecting: semantic.unavailable,
  live: semantic.current,
  stale: semantic.stale,
  reconnecting: semantic.stale,
  offline: semantic.error,
};

const tone = (value: string): CSSProperties => ({ "--tone": value }) as CSSProperties;

function clock(at: string | number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Each digit rolls up into the next, and only the ones that changed. */
function Clock({ now }: { now: number }): JSX.Element {
  const said = clock(now);
  return (
    <time className="glance-clock" aria-label={said}>
      {[...said].map((digit, place) => (
        <span key={place} aria-hidden>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={digit}
              initial={{ y: "70%", opacity: 0, filter: "blur(6px)" }}
              animate={{ y: "0%", opacity: 1, filter: "blur(0px)" }}
              exit={{ y: "-70%", opacity: 0, filter: "blur(6px)" }}
              transition={{ duration: 0.9, ease: [0.2, 0, 0, 1] }}
            >
              {digit}
            </motion.span>
          </AnimatePresence>
        </span>
      ))}
    </time>
  );
}

/** A list that rows glide into, around in, and out of. */
function List<Row extends { id: string }>({
  title,
  rows,
  count,
  show,
  empty,
  className,
  children,
}: {
  title: string;
  rows: readonly Row[];
  count: number;
  show: number;
  empty: string;
  className: string;
  children: (row: Row) => ReactNode;
}): JSX.Element {
  const shown = rows.slice(0, show);
  return (
    <section aria-label={title} className={`glance-list ${className}`}>
      <h2>
        {title}
        {count > 0 && <span>{count}</span>}
      </h2>
      {count === 0 && <p>{empty}</p>}
      <ul>
        <AnimatePresence mode="popLayout" initial={false}>
          {shown.map((row) => (
            <motion.li
              key={row.id}
              layout="position"
              data-glance-row={row.id}
              initial={{ opacity: 0, y: 18, filter: "blur(8px) brightness(2)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px) brightness(1)" }}
              exit={{ opacity: 0, y: -12, filter: "blur(8px) brightness(2)" }}
              transition={{ duration: 0.8, ease: [0.2, 0, 0, 1] }}
            >
              {children(row)}
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
      {count > shown.length && <p>{`and ${String(count - shown.length)} more`}</p>}
    </section>
  );
}

function Need({ row, now }: { row: NeedRow; now: number }): JSX.Element {
  return (
    <a href={row.href} target="_blank" rel="noreferrer" className="glance-need" style={tone(AMBER)}>
      <i className="glance-dot glance-pulse" />
      <span>
        <strong>{row.title}</strong>
        <small>{`${row.detail} · ${since(row.raisedAt, now)}`}</small>
      </span>
      <b>{row.kind === "approval" ? "Review" : "Answer"}</b>
    </a>
  );
}

function Finished({ row }: { row: FinishedRow }): JSX.Element {
  const outcome = OUTCOME[row.outcome];
  return (
    <a href={row.href} target="_blank" rel="noreferrer" style={tone(outcome.tone)}>
      <i className="glance-dot" />
      <span>
        <strong>{row.title}</strong>
        {row.detail !== undefined && <small>{row.detail}</small>}
      </span>
      <span className="glance-end">
        <b>{outcome.word}</b>
        <small>{clock(row.finishedAt)}</small>
      </span>
    </a>
  );
}

function Todo({ row }: { row: TodoRow }): JSX.Element {
  return (
    <a href={row.href} target="_blank" rel="noreferrer">
      <i className="glance-ring" />
      <span>
        <strong>{row.text}</strong>
        {row.withJarvis && <small>With Jarvis</small>}
      </span>
    </a>
  );
}

function summary(view: GlanceView): string {
  const parts = [
    view.running.length > 0 &&
      `${String(view.running.length)} session${view.running.length === 1 ? "" : "s"} running`,
    view.needs.length > 0 && `${String(view.needs.length)} waiting on you`,
  ].filter(Boolean);
  return parts.length === 0 ? "All quiet" : parts.join(", ");
}

/** Counts up each time work finishes while the panel is open; what was already done does not count. */
function useFinishes(finished: readonly FinishedRow[] | undefined): number {
  const known = useRef<Set<string>>();
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (finished === undefined) return;
    const before = known.current;
    known.current = new Set(finished.map((row) => row.id));
    if (before !== undefined && finished.some((row) => !before.has(row.id))) {
      setCount((current) => current + 1);
    }
  }, [finished]);
  return count;
}

export function Glance({ transport }: { transport: CoreTransport | undefined }): JSX.Element {
  const { snapshot, lastOk, failing, now } = useGlance(transport);
  const fresh = freshness({ lastOk, failing }, now);
  const view =
    snapshot === undefined ? undefined : glanceView(snapshot, now, window.location.origin);
  const trusted = fresh.level === "live" || fresh.level === "connecting";
  const finishes = useFinishes(view?.finished);
  const paneRef = useRef<HTMLElement>(null);
  const music = useRef(quietLight());

  // What is playing, eased once for everything that moves to it, and the light that slides round the glass edge.
  useEffect(
    () =>
      onFrame((seconds, delta) => {
        hear(music.current, performance.now(), delta);
        paneRef.current?.style.setProperty("--sheen", `${((seconds * 14) % 360).toFixed(1)}deg`);
      }),
    [],
  );

  return (
    <main
      ref={paneRef}
      data-glance={fresh.level}
      className={trusted ? "glance" : "glance glance-doubtful"}
      onPointerDown={(event) => {
        // The glass has no title bar: anywhere that is not a link or a button moves it.
        if (
          event.button === 0 &&
          (event.target as Element).closest("a, button, [data-grip]") === null
        ) {
          dragWindow();
        }
      }}
    >
      <Aurora mood={view?.mood ?? "idle"} finishes={finishes} music={music} />
      <div className="glance-shade" aria-hidden />
      <Orbit view={view} now={now} music={music} />
      <Music light={music} />

      <header>
        <Clock now={now} />
        <span>
          {new Date(now).toLocaleDateString([], {
            weekday: "long",
            day: "numeric",
            month: "long",
          })}
        </span>
      </header>

      <div className="glance-state">
        {view !== undefined && (
          <AnimatePresence mode="wait" initial={false}>
            <motion.strong
              key={summary(view)}
              initial={{ opacity: 0, filter: "blur(6px)" }}
              animate={{ opacity: 1, filter: "blur(0px)" }}
              exit={{ opacity: 0, filter: "blur(6px)" }}
              transition={{ duration: 0.4 }}
            >
              {summary(view)}
            </motion.strong>
          </AnimatePresence>
        )}
        <span role="status" data-glance-status style={tone(TONE[fresh.level])}>
          <i className={trusted ? "glance-dot glance-pulse" : "glance-dot"} />
          {fresh.label}
        </span>
        {!trusted && (
          <p role="alert" data-glance-banner style={tone(TONE[fresh.level])}>
            {view === undefined
              ? "Noctis has not answered yet. This panel keeps trying."
              : "These lists may be out of date. They catch up once Noctis answers again."}
          </p>
        )}
      </div>

      {view !== undefined && (
        <footer>
          <List
            title="To-dos"
            className="glance-left"
            rows={view.todos}
            count={view.todoCount}
            show={4}
            empty="Nothing on your list."
          >
            {(row) => <Todo row={row} />}
          </List>
          <List
            title="Needs you"
            className="glance-middle"
            rows={view.needs}
            count={view.needs.length}
            show={3}
            empty="Nothing is waiting on you."
          >
            {(row) => <Need row={row} now={now} />}
          </List>
          <List
            title="Recently finished"
            className="glance-right"
            rows={view.finished}
            count={view.finished.length}
            show={4}
            empty="Nothing in the last 12 hours."
          >
            {(row) => <Finished row={row} />}
          </List>
        </footer>
      )}

      <div className="glance-edge" aria-hidden />
      {shellWindow() !== undefined &&
        GRIPS.map((grip) => (
          <div
            key={grip}
            data-grip={grip}
            onPointerDown={(event) => {
              if (event.button === 0) resizeWindow(grip);
            }}
          />
        ))}
    </main>
  );
}
