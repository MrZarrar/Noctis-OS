import { IntelligenceRenderer, semantic } from "@noctis/ui";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, type MutableRefObject } from "react";

import { since, type GlanceView, type RunningRow } from "./model.js";
import type { MusicLight } from "./music.js";
import { orbitAngle, place, stageFor, toward, type Stage } from "./path.js";
import { onFrame } from "./ticker.js";
import { AMBER, OUTCOME } from "./tones.js";

/**
 * The middle of the panel: the Presence sphere, the sessions circling it as
 * glass cards, and behind them a drawn sky of faint rings, drifting motes, and
 * one small star with a tail for each thing that recently finished.
 */

/** More than this and the ring is a crowd; the summary still counts them all. */
const MAX_CARDS = 6;

const STATUS_TONE: Record<RunningRow["status"], string> = {
  Running: semantic.current,
  Live: semantic.current,
  Queued: semantic.unavailable,
  "Waiting on you": AMBER,
};

/** Motes sit at a fixed random place on one of the rings and drift round it. */
const MOTES = Array.from({ length: 170 }, (_, index) => {
  const random = (salt: number): number => {
    const value = Math.sin(index * 91.7 + salt * 37.3) * 43758.5453;
    return value - Math.floor(value);
  };
  return {
    start: random(1) * Math.PI * 2,
    reach: 0.55 + random(2) * 0.85,
    speed: (0.012 + random(3) * 0.03) * (random(4) > 0.3 ? 1 : -1),
    lift: (random(5) - 0.5) * 70,
    size: 0.6 + random(6) * 1.3,
    twinkle: random(7) * 6.28,
  };
});
/** Motes beyond these are there only for the treble to light up. */
const RESTING_MOTES = 70;

function ringPath(context: CanvasRenderingContext2D, stage: Stage, reach: number): void {
  context.beginPath();
  for (let step = 0; step <= 96; step += 1) {
    const at = place(
      { ...stage, rx: stage.rx * reach, ry: stage.ry * reach },
      (step / 96) * 6.2832,
    );
    if (step === 0) context.moveTo(at.x, at.y);
    else context.lineTo(at.x, at.y);
  }
}

function drawSky(
  context: CanvasRenderingContext2D,
  stage: Stage,
  seconds: number,
  stars: readonly { tone: string; fresh: number }[],
  music: MusicLight,
): void {
  context.clearRect(0, 0, stage.width, stage.height);
  context.lineWidth = 1;
  for (const [reach, alpha] of [
    [0.74, 0.1],
    [1, 0.2],
    [1.22, 0.08],
  ] as const) {
    context.strokeStyle = `rgba(214, 228, 255, ${String(alpha)})`;
    ringPath(context, stage, reach);
    context.stroke();
  }

  // A glint running round the main ring.
  for (let step = 0; step < 26; step += 1) {
    const at = place(stage, seconds * 0.32 - step * 0.022);
    context.fillStyle = `rgba(226, 238, 255, ${String(0.6 * (1 - step / 26) ** 2)})`;
    context.fillRect(at.x - 1, at.y - 1, 2, 2);
  }

  // Treble makes the motes glitter, each in its own time, and brings out finer ones.
  const shimmer = music.high * music.presence;
  for (const [index, mote] of MOTES.entries()) {
    const extra = index >= RESTING_MOTES;
    if (extra && shimmer < 0.02) break;
    const at = place(
      { ...stage, rx: stage.rx * mote.reach, ry: stage.ry * mote.reach },
      mote.start + seconds * mote.speed,
    );
    const glint =
      shimmer * Math.max(0, Math.sin(seconds * (5 + mote.size * 3) + mote.twinkle)) ** 3;
    const glow = extra
      ? glint
      : 0.18 + 0.34 * (0.5 + 0.5 * Math.sin(seconds * 0.9 + mote.twinkle)) + glint * 0.5;
    context.fillStyle = `rgba(222, 234, 255, ${String(glow)})`;
    context.beginPath();
    context.arc(
      at.x,
      at.y + mote.lift + Math.sin(seconds * 0.25 + mote.twinkle) * 8,
      extra ? mote.size * 0.7 : mote.size * (1 + glint * 0.5),
      0,
      6.2832,
    );
    context.fill();
  }

  // Finished work, newest first, trailing round the outer ring and fading with age.
  const outer = { ...stage, rx: stage.rx * 1.22, ry: stage.ry * 1.22 };
  stars.forEach((star, index) => {
    const head = -seconds * 0.03 - index * 0.34 - 0.5;
    const bright = 0.95 - index * 0.08;
    context.fillStyle = star.tone;
    for (let step = 0; step < 22; step += 1) {
      const at = place(outer, head + step * 0.012);
      context.globalAlpha = bright * 0.5 * (1 - step / 22) ** 2;
      context.fillRect(at.x - 0.8, at.y - 0.8, 1.6, 1.6);
    }
    const at = place(outer, head);
    context.globalAlpha = bright;
    context.shadowColor = star.tone;
    context.shadowBlur = 12 + star.fresh * 22;
    context.beginPath();
    context.arc(at.x, at.y, 2.4 + star.fresh * 3, 0, 6.2832);
    context.fill();
    context.shadowBlur = 0;
    context.globalAlpha = 1;
  });
}

function Card({ row, now }: { row: RunningRow; now: number }): JSX.Element {
  const tone = STATUS_TONE[row.status];
  const moving = row.status !== "Queued";
  return (
    <a
      href={row.href}
      target="_blank"
      rel="noreferrer"
      className="glance-card"
      style={{ "--tone": tone } as React.CSSProperties}
    >
      <span className="glance-card-top">
        <i className={moving ? "glance-dot glance-pulse" : "glance-dot"} />
        <b>{row.status}</b>
        <time>{since(row.updatedAt, now)}</time>
      </span>
      <strong>{row.title}</strong>
      <span className="glance-card-update">{row.update}</span>
      <small>{row.agent}</small>
    </a>
  );
}

export function Orbit({
  view,
  now,
  music,
}: {
  view: GlanceView | undefined;
  now: number;
  music: MutableRefObject<MusicLight>;
}): JSX.Element {
  const hostRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sphereRef = useRef<HTMLDivElement>(null);
  const held = useRef(false);
  const running = (view?.running ?? []).slice(0, MAX_CARDS);
  const finished = view?.finished ?? [];

  // The loop below reads these; React only renders when the work changes.
  const order = useRef<string[]>([]);
  const stars = useRef<{ id: string; tone: string; born: number }[]>([]);
  useEffect(() => {
    // A session keeps its place in the ring when another one speaks; a new one joins at the end.
    const ids = running.map((row) => row.id);
    const staying = order.current.filter((id) => ids.includes(id));
    order.current = [...staying, ...ids.filter((id) => !staying.includes(id))];
    const known = new Map(stars.current.map((star) => [star.id, star.born]));
    const first = stars.current.length === 0;
    stars.current = finished.map((row) => ({
      id: row.id,
      tone: OUTCOME[row.outcome].tone,
      born: known.get(row.id) ?? (first ? -100 : performance.now() / 1000),
    }));
  });

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (host === null || canvas === null || context === null || context === undefined) return;
    const angles = new Map<string, number>();
    let stage = stageFor(host.clientWidth, host.clientHeight);
    let drift = 0;
    const measure = (): void => {
      stage = stageFor(host.clientWidth, host.clientHeight);
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(stage.width * ratio);
      canvas.height = Math.round(stage.height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    const observer = new ResizeObserver(() => {
      measure();
      draw(0, 0);
    });

    const draw = (seconds: number, delta: number): void => {
      const sound = music.current;
      stage = stageFor(stage.width, stage.height, sound.lift);
      // A card under the pointer holds still, so it can be clicked.
      if (!held.current) drift += delta;
      const clock = performance.now() / 1000;
      drawSky(
        context,
        stage,
        seconds,
        stars.current.map((star) => ({
          tone: star.tone,
          fresh: Math.max(0, 1 - (clock - star.born) / 6),
        })),
        sound,
      );
      const sphere = sphereRef.current;
      if (sphere !== null) {
        // Its own slow breath, deepened by the bass with a small push on each kick.
        const push = Math.max(...sound.kicks) ** 4;
        const breath =
          1 +
          Math.sin(seconds * 0.55) * 0.018 +
          (sound.low * 0.045 + push * 0.022) * sound.presence;
        sphere.style.width = `${String(stage.sphere)}px`;
        sphere.style.height = `${String(stage.sphere)}px`;
        sphere.style.transform = `translate(${String(stage.cx - stage.sphere / 2)}px, ${String(
          stage.cy - stage.sphere / 2 + Math.sin(seconds * 0.38) * 7,
        )}px) scale(${String(breath)})`;
      }
      for (const card of host.querySelectorAll<HTMLElement>("[data-glance-row]")) {
        const id = card.dataset.glanceRow ?? "";
        const index = order.current.indexOf(id);
        const before = angles.get(id);
        let angle = before ?? 0;
        if (index >= 0) {
          const target = orbitAngle(drift, index, order.current.length);
          // Glides to its new place when the number of sessions changes.
          angle =
            before === undefined || delta === 0
              ? target
              : toward(before, target, 1 - Math.exp(-delta * 1.6));
        }
        angles.set(id, angle);
        const at = place(stage, angle);
        const bob = Math.sin(seconds * 0.7 + index * 2.1) * 4;
        card.style.zIndex = at.front ? "3" : "1";
        const inner = card.firstElementChild as HTMLElement | null;
        if (inner !== null) {
          inner.style.transform = `translate(${at.x.toFixed(2)}px, ${(at.y + bob).toFixed(
            2,
          )}px) translate(-50%, -50%) scale(${at.scale.toFixed(4)})`;
          inner.style.opacity = at.opacity.toFixed(3);
        }
      }
      for (const id of angles.keys()) {
        if (host.querySelector(`[data-glance-row="${CSS.escape(id)}"]`) === null) angles.delete(id);
      }
    };
    measure();
    observer.observe(host);
    const stop = onFrame(draw);
    return () => {
      observer.disconnect();
      stop();
    };
  }, [music]);

  return (
    <section
      ref={hostRef}
      aria-label="Sessions"
      className="glance-orbit"
      onPointerOver={(event) => {
        held.current = (event.target as Element).closest(".glance-card") !== null;
      }}
      onPointerLeave={() => {
        held.current = false;
      }}
    >
      <canvas ref={canvasRef} aria-hidden />
      <div ref={sphereRef} className="glance-sphere">
        <IntelligenceRenderer
          identityId="vesper"
          state={view?.mood ?? "idle"}
          maxFps={30}
          solid
          level={() =>
            (music.current.low * 0.6 + Math.max(...music.current.kicks) ** 4 * 0.5) *
            music.current.presence
          }
        />
      </div>
      <ul>
        <AnimatePresence>
          {running.map((row) => (
            <motion.li
              key={row.id}
              data-glance-row={row.id}
              initial={{ opacity: 0, filter: "blur(12px)" }}
              animate={{ opacity: 1, filter: "blur(0px)" }}
              exit={{ opacity: 0, filter: "blur(16px) brightness(2.4)" }}
              transition={{ duration: 0.9 }}
            >
              <Card row={row} now={now} />
            </motion.li>
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}
