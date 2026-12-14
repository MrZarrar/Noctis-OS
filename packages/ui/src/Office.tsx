import { useEffect, useRef, useState } from "react";
import type { DeskActivity, OfficeViewer } from "./officeScene.js";
import type { BusinessRole, OfficeModels } from "@noctis/contracts";

import { employeeName } from "@noctis/contracts";
export { employeeName };

function Signal({ state, count }: DeskActivity) {
  if (state === "Open") return <b>{count}</b>;
  if (state === "Working")
    return (
      <span className="office-bars">
        <i />
        <i />
        <i />
      </span>
    );
  if (state === "Unknown") return <span>?</span>;
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinejoin="round"
    >
      {state === "Idle" ? (
        <path d="M17 12A8 8 0 0 1 8 2a8 8 0 1 0 9 10Z" fill="currentColor" stroke="none" />
      ) : (
        <>
          <circle cx="10" cy="10" r="7.5" />
          <path d="M10 5v5l4 2" />
        </>
      )}
    </svg>
  );
}

export function Office({
  roles,
  selected,
  onSelect,
  activity,
  initialZoom = false,
  models,
}: {
  models?: OfficeModels | undefined;
  roles: readonly BusinessRole[];
  selected?: string | undefined;
  onSelect: (id: string) => void;
  activity: ReadonlyMap<string, DeskActivity>;
  initialZoom?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  const [angle, rotate] = useState(0);
  const [zoom, setZoom] = useState(initialZoom);
  const bubbles = useRef(new Map<string, HTMLButtonElement>());
  function floor() {
    rotate(0);
    setZoom(false);
  }
  function visit(id: string) {
    if (zoom && selected === id) floor();
    else {
      rotate(0);
      setZoom(true);
    }
    onSelect(id);
  }
  const choose = useRef(visit);
  choose.current = visit;
  const viewer = useRef<OfficeViewer>();
  const view = { angle, selected, zoom, activity };
  const current = useRef(view);
  current.current = view;
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    let disposed = false;
    void import("./officeScene.js")
      .then(({ mountOffice }) => {
        if (disposed) return;
        viewer.current = mountOffice(
          target,
          roles.map((r) => ({
            id: r.id,
            name: employeeName(r),
            bubble: bubbles.current.get(r.id),
          })),
          (id) => choose.current(id),
          models,
        );
        viewer.current.setView(current.current);
      })
      .catch(() => {
        if (!disposed) setFallback(true);
      });
    return () => {
      disposed = true;
      viewer.current?.dispose();
      viewer.current = undefined;
    };
  }, [roles, models]);
  useEffect(() => viewer.current?.setView(current.current), [angle, zoom, selected, activity]);
  useEffect(() => {
    if (!zoom) return;
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("dialog[open]"))
        floor();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [zoom]);
  return (
    <section aria-label="Office floor" className="office-floor">
      {!fallback && (
        <div className="office-stage">
          <canvas ref={canvas} aria-label="3D office. Select a desk or use the team list below." />
          {roles.map((r) => {
            const status = activity.get(r.id);
            if (!status) return null;
            const label = status.state === "Open" ? String(status.count) + " open" : status.state;
            return (
              <button
                key={r.id}
                type="button"
                className="office-bubble"
                data-state={status.state}
                ref={(node) => {
                  if (node) bubbles.current.set(r.id, node);
                  else bubbles.current.delete(r.id);
                }}
                title={employeeName(r) + " · " + label}
                aria-label={employeeName(r) + " · " + label}
                tabIndex={-1}
                onClick={() => visit(r.id)}
              >
                <span>
                  <Signal {...status} />
                  {zoom && r.id === selected && <span>{status.state}</span>}
                </span>
              </button>
            );
          })}
          <div className="office-camera">
            <button
              type="button"
              onClick={() => rotate((a) => Math.max(-2, a - 1))}
              disabled={angle <= -2}
              aria-label="Turn left"
            >
              ‹
            </button>
            <button type="button" aria-pressed={!zoom} onClick={floor}>
              Floor plan
            </button>
            {selected && (
              <button type="button" aria-pressed={zoom} onClick={() => setZoom(true)}>
                Desk view
              </button>
            )}
            <button
              type="button"
              onClick={() => rotate((a) => Math.min(2, a + 1))}
              disabled={angle >= 2}
              aria-label="Turn right"
            >
              ›
            </button>
          </div>
        </div>
      )}
      {fallback && <p>3D view unavailable. Select anyone below.</p>}
      <div className="office-roster">
        {roles.map((r) => {
          const status = activity.get(r.id);
          return (
            <button
              type="button"
              key={r.id}
              aria-pressed={selected === r.id}
              aria-label={"Select " + employeeName(r)}
              aria-description={[r.name, status?.state].join(" · ")}
              data-state={status?.state}
              onClick={() => visit(r.id)}
            >
              <strong>
                <i className="office-light" />
                {employeeName(r)}
              </strong>
              <span>
                {status?.state === "Open" ? String(status.count) + " open" : status?.state}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
