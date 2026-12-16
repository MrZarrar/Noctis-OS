import { useReducedMotion } from "motion/react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { PalaceEntry } from "@noctis/contracts";
import type { PalaceApi } from "../api.js";
import { cameraPose } from "./camera.js";
import type { RoomId } from "./rooms.js";
import { ROOMS, wings } from "./rooms.js";
import type { Exhibit, startWorld } from "./world.js";
import "./palace.css";

export interface PalaceSceneProps {
  room: RoomId;
  onRoomChange: (room: RoomId) => void;
  exploring: boolean;
  children?: ReactNode;
  entries?: PalaceEntry[];
  api?: PalaceApi;
  onOpen?: (id: string) => void;
  onMore?: () => void;
}

export function PalaceScene({
  room,
  onRoomChange,
  exploring,
  children,
  entries,
  api,
  onOpen,
  onMore,
}: PalaceSceneProps): JSX.Element {
  const reduced = useReducedMotion() ?? false;
  const canvas = useRef<HTMLCanvasElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const world = useRef<ReturnType<typeof startWorld>>();
  const [fallback, setFallback] = useState(false);
  const [page, setPage] = useState(0);
  const [count, setCount] = useState(5);
  const all = useMemo<Exhibit[]>(() => {
    if (room === "atrium") return wings.map((id) => ({ room: id, label: ROOMS[id].name }));
    if (room === "french") return [];
    return (entries ?? [])
      .slice()
      .sort(
        (a, b) =>
          Number(!!b.originals?.length) - Number(!!a.originals?.length) ||
          Number(!!b.refined) - Number(!!a.refined) ||
          b.updatedAt.localeCompare(a.updatedAt),
      )
      .map((entry) => ({
        room,
        entry,
        label: entry.title || entry.body.slice(0, 52) || entry.originals?.[0]?.name || "Untitled",
      }));
  }, [room, room === "atrium" || room === "french" ? undefined : entries]);
  const pages = Math.max(1, Math.ceil(all.length / count));
  const index = Math.min(page, pages - 1);
  const items = useMemo(() => all.slice(index * count, (index + 1) * count), [all, count, index]);
  const activate = (i: number) => {
    const item = items[i];
    if (!item) return;
    if (item.entry) onOpen?.(item.entry.id);
    else onRoomChange(item.room);
  };
  const click = useRef(activate);
  click.current = activate;
  const update = useRef(() => {});
  update.current = () => {
    if (labels.current)
      world.current?.set(items, Array.from(labels.current.querySelectorAll("button")), api);
  };
  useEffect(() => {
    setPage(0);
  }, [room, count]);
  useEffect(() => {
    update.current();
  }, [items, api]);
  useEffect(() => {
    const node = canvas.current!;
    const observer = new ResizeObserver(() => {
      if (node.clientHeight) setCount(cameraPose(node.clientWidth / node.clientHeight).count);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let dead = false;
    if (fallback) return;
    const fail = () => {
      if (!dead) setFallback(true);
    };
    void import("./world.js")
      .then(({ startWorld }) => {
        if (dead) return;
        world.current = startWorld(canvas.current!, room, reduced, (i) => click.current(i), fail);
        update.current();
      })
      .catch(fail);
    return () => {
      dead = true;
      world.current?.destroy();
      world.current = undefined;
    };
  }, [room, reduced, fallback]);
  return (
    <div
      className="palace-scene"
      data-room={room}
      data-fallback={fallback}
      data-exploring={exploring}
    >
      <div className="palace-canvas">
        <canvas
          ref={canvas}
          tabIndex={0}
          aria-label="Palace view. Drag or use arrow keys to look around. Scroll to move. Home resets the view."
        />
        <div className="palace-vignette" />
        <div className="palace-plaques" ref={labels}>
          {items.map((item, i) => (
            <button
              key={item.entry?.id ?? item.room}
              title={item.label}
              onClick={() => activate(i)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="palace-controls" style={{ pointerEvents: "none" }}>
          {children}
        </div>
        {room !== "french" && (
          <div className="palace-steps">
            {pages > 1 && (
              <button
                type="button"
                aria-label="Previous exhibits"
                onClick={() => setPage((index + pages - 1) % pages)}
              >
                ‹
              </button>
            )}
            {pages > 1 && (
              <span>
                {index + 1} / {pages}
              </span>
            )}
            {pages > 1 && (
              <button
                type="button"
                aria-label="Next exhibits"
                onClick={() => setPage((index + 1) % pages)}
              >
                ›
              </button>
            )}
            {index === pages - 1 && room !== "atrium" && onMore && (
              <button onClick={onMore}>Load more</button>
            )}
            {!fallback && <button onClick={() => world.current?.reset()}>Centre view</button>}
          </div>
        )}
      </div>
    </div>
  );
}
