import { useEffect, useRef, useState } from "react";
import type { OfficeViewer } from "./officeScene.js";
import type { BusinessRole, OfficeModels } from "@noctis/contracts";

import { employeeName } from "@noctis/contracts";
export { employeeName };

export function Office({
  roles,
  selected,
  onSelect,
  counts,
  models,
}: {
  models?: OfficeModels | undefined;
  roles: readonly BusinessRole[];
  selected?: string | undefined;
  onSelect: (id: string) => void;
  counts?: ReadonlyMap<string, number> | undefined;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [fallback, setFallback] = useState(false);
  const [angle, rotate] = useState(0);
  const [zoom, setZoom] = useState(false);
  const choose = useRef(onSelect);
  choose.current = onSelect;
  const viewer = useRef<OfficeViewer>();
  const view = { angle, selected, zoom };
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
          roles.map((r) => ({ id: r.id, name: employeeName(r) })),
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
  useEffect(() => viewer.current?.setView(current.current), [angle, zoom, selected]);
  return (
    <section aria-label="Office floor" className="office-floor">
      {!fallback && (
        <div className="office-stage">
          <canvas ref={canvas} aria-label="3D office. Select a desk or use the team list below." />
          <div className="office-camera">
            <button
              type="button"
              onClick={() => rotate((a) => Math.max(-2, a - 1))}
              disabled={angle <= -2}
              aria-label="Turn left"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={() => {
                rotate(0);
                setZoom(false);
              }}
            >
              Floor plan
            </button>
            {selected && (
              <button type="button" aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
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
          const tasks = counts?.get(r.id);
          return (
            <button
              type="button"
              key={r.id}
              aria-pressed={selected === r.id}
              aria-label={"Select " + r.name}
              onClick={() => onSelect(r.id)}
            >
              <strong>
                {employeeName(r)}
                {tasks ? " · " + tasks : ""}
              </strong>
              <span>{r.name}</span>
              {r.character && <small>{r.character.from}</small>}
            </button>
          );
        })}
      </div>
    </section>
  );
}
