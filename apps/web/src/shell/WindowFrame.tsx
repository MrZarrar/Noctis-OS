import { NoctisMark } from "@noctis/ui";
import { Copy, Minus, Square, X } from "lucide-react";
import { type ReactNode, useCallback, useRef } from "react";

import { useGlassMotion } from "../layout/useGlassMotion.js";
import {
  closeWindow,
  dragWindow,
  GRIPS,
  minimizeWindow,
  resizeWindow,
  shellWindow,
  toggleMaximizeWindow,
  useMaximized,
} from "./host.js";
import "./window.css";

interface FrameProps {
  page: string;
  children: ReactNode;
}

export function WindowFrame(props: FrameProps): JSX.Element {
  return shellWindow() === "app" ? <DesktopFrame {...props} /> : <>{props.children}</>;
}

function DesktopFrame({ page, children }: FrameProps): JSX.Element {
  const maximized = useMaximized();
  const press = useRef<{ id: number; x: number; y: number }>();
  const edge = useRef<HTMLDivElement>(null);
  useGlassMotion(
    useCallback((seconds: number) => {
      edge.current?.style.setProperty("--sheen", String((seconds * 14) % 360) + "deg");
    }, []),
  );

  return (
    <div
      className="window-frame"
      data-maximized={maximized}
      onPointerDown={(event) => {
        if (event.button !== 0 || event.target !== event.currentTarget) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        press.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
      }}
      onLostPointerCapture={(event) => {
        if (press.current?.id === event.pointerId) press.current = undefined;
      }}
      onPointerMove={(event) => {
        // Native drag takes the mouse away from the webview. Wait for movement
        // so an ordinary double click still reaches the maximize handler.
        const start = press.current;
        if (!start || start.id !== event.pointerId || (event.buttons & 1) === 0) return;
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 3) return;
        press.current = undefined;
        event.currentTarget.releasePointerCapture(event.pointerId);
        dragWindow();
      }}
      onDoubleClick={(event) => {
        if (event.target === event.currentTarget) toggleMaximizeWindow();
      }}
    >
      <div className="window-caption">
        <NoctisMark size={24} />
        Noctis
        <span>{page}</span>
      </div>
      <div className="window-actions">
        <button type="button" aria-label="Minimize" onClick={minimizeWindow}>
          <Minus />
        </button>
        <button
          type="button"
          aria-label={maximized ? "Restore" : "Maximize"}
          onClick={toggleMaximizeWindow}
        >
          {maximized ? <Copy /> : <Square />}
        </button>
        <button type="button" aria-label="Close" onClick={closeWindow}>
          <X />
        </button>
      </div>
      <div className="window-pane">{children}</div>
      <div ref={edge} className="glance-edge" aria-hidden />
      {!maximized &&
        GRIPS.map((grip) => (
          <div
            key={grip}
            data-grip={grip}
            aria-hidden
            onPointerDown={(event) => {
              if (event.button === 0) resizeWindow(grip);
            }}
          />
        ))}
    </div>
  );
}
