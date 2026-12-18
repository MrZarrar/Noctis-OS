import { useEffect, useRef, useState } from "react";
import type { PalaceOriginal } from "@noctis/contracts";
import type { PalaceApi } from "../api.js";
import { openPages, originalBlob } from "./originals.js";

export function Folio({
  api,
  id,
  file,
  pending,
}: {
  api: PalaceApi;
  id: string;
  file: PalaceOriginal;
  pending: string | undefined;
}) {
  const [pages, setPages] = useState<Awaited<ReturnType<typeof openPages>>>();
  const [number, setNumber] = useState(1);
  const [error, setError] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [url, setUrl] = useState<string>();
  const mount = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let dead = false;
    let close: (() => void) | undefined;
    let link: string | undefined;
    setError(false);
    setPages(undefined);
    setUrl(undefined);
    void originalBlob(api, id, file, pending)
      .then(async (blob) => {
        if (dead) return;
        link = URL.createObjectURL(blob);
        setUrl(link);
        if (file.type === "video/mp4") return;
        const doc = await openPages(blob);
        if (dead) {
          doc.close();
          return;
        }
        close = doc.close;
        setPages(doc);
      })
      .catch(() => {
        if (!dead) setError(true);
      });
    return () => {
      dead = true;
      close?.();
      if (link) URL.revokeObjectURL(link);
    };
  }, [api, id, file, pending]);
  useEffect(() => {
    const host = mount.current;
    if (!host || !pages) return;
    let dead = false;
    setError(false);
    void pages
      .draw(number, 2560)
      .then((canvas) => {
        if (dead) return;
        host.replaceChildren(canvas);
        host.scrollTop = 0;
        host.scrollLeft = 0;
      })
      .catch(() => {
        if (!dead) setError(true);
      });
    return () => {
      dead = true;
      host.replaceChildren();
    };
  }, [pages, number]);
  return (
    <section className="palace-original" aria-label={file.name}>
      <div className="palace-mat">
        {error ? (
          <p>Preview unavailable. Try downloading the original.</p>
        ) : file.type === "video/mp4" && url ? (
          <video
            src={url}
            controls
            playsInline
            preload="metadata"
            aria-label={file.name}
            onError={() => setError(true)}
            style={{ width: "100%", height: "100%", objectFit: "contain" }}
          />
        ) : !pages ? (
          <p>Opening original...</p>
        ) : null}
        {file.type !== "video/mp4" && (
          <div
            ref={mount}
            style={{ width: zoom * 100 + "%", height: zoom * 100 + "%" }}
            role="img"
            aria-label={file.name + " page " + number}
          />
        )}
      </div>
      <div className="folio-bar">
        {pages && pages.count > 1 && (
          <>
            <button type="button" disabled={number <= 1} onClick={() => setNumber(number - 1)}>
              Previous
            </button>
            <span>
              {number} / {pages.count}
            </span>
            <button
              type="button"
              disabled={number >= pages.count}
              onClick={() => setNumber(number + 1)}
            >
              Next
            </button>
          </>
        )}
        {pages && (
          <button type="button" onClick={() => setZoom(zoom === 1 ? 2 : zoom === 2 ? 3 : 1)}>
            {zoom === 3 ? "Fit page" : "Zoom " + (zoom + 1) + "x"}
          </button>
        )}
        {url && (
          <a download={file.name} href={url}>
            Download original
          </a>
        )}
      </div>
    </section>
  );
}
