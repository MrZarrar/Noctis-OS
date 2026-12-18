import type { ChangeEvent, KeyboardEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import type { PalaceOriginal, SavePalaceCommand } from "@noctis/contracts";
import { MAX_ORIGINAL_BYTES } from "@noctis/contracts";
import type { PalaceApi } from "../api.js";
import type { RoomId } from "./rooms.js";
import { Folio } from "./Folio.js";
import { prepareOriginal } from "./originals.js";

export function resizedDeskHeight(start: number, startY: number, y: number, max: number): number {
  return Math.min(max, Math.max(Math.min(180, max), start + startY - y));
}

export type SaveState =
  | { kind: "idle" }
  | { kind: "draft" }
  | { kind: "saving" }
  | { kind: "saved" }
  | { kind: "message"; text: string }
  | { kind: "conflict" }
  | { kind: "failed"; reason: string };

function statusLine(state: SaveState): string {
  switch (state.kind) {
    case "idle":
      return "";
    case "draft":
      return "Draft saved on this device";
    case "saving":
      return "Saving";
    case "saved":
      return "Saved";
    case "message":
      return state.text;
    case "conflict":
      return "This entry changed elsewhere. Your writing is kept.";
    case "failed":
      return state.reason;
  }
}

export interface DeskProps {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  state: SaveState;
  dimmed: boolean;
  room?: RoomId;
  onCreate?: (kind: "film" | "show" | "book") => Promise<void> | void;
  placeholder?: string;
  details?: ReactNode;
  actions?: ReactNode;
  disabled?: boolean;
  allowEmptyBody?: boolean;
  entryId?: string;
  openRequest?: number;
  folio?: {
    api: PalaceApi;
    id: string;
    files: PalaceOriginal[];
    uploads: NonNullable<SavePalaceCommand["uploads"]>;
    transcript: string;
    onTranscript: (value: string) => void;
    change: (files: PalaceOriginal[], uploads: NonNullable<SavePalaceCommand["uploads"]>) => void;
  };
}

export function Desk({
  value,
  onChange,
  onSave,
  state,
  dimmed,
  room,
  onCreate,
  placeholder = "What is on your mind?",
  details,
  actions,
  disabled = false,
  allowEmptyBody = false,
  entryId,
  openRequest = 0,
  folio,
}: DeskProps): JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null);
  const metadata = useRef<HTMLDetailsElement>(null);
  const kinds = (["book", "film", "show"] as const).filter(
    (kind) =>
      room === "lists" ||
      (room === "library" && kind === "book") ||
      (room === "screening" && kind !== "book"),
  );
  const field = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const role = useRef<PalaceOriginal["role"]>("manuscript");
  const [selected, select] = useState(0);
  const [wide, setWide] = useState(false);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [height, setHeight] = useState<number>();
  const drag = useRef<{ startY: number; startHeight: number } | null>(null);
  const file = folio?.files[selected] ?? folio?.files[0];
  const locked = busy || disabled || state.kind === "saving";
  const canSave =
    !locked && (allowEmptyBody || !!value.trim() || !!file || !!folio?.transcript.trim());
  const current = useRef(folio);
  current.current = folio;
  function show() {
    setHeight(undefined);
    if (!dialog.current?.open) dialog.current?.showModal();
    if (!file && !window.matchMedia("(pointer: coarse)").matches) field.current?.focus();
  }
  useEffect(() => {
    if (openRequest > 0 || entryId) show();
  }, [openRequest, entryId]);
  useEffect(() => {
    select(0);
    setProblem("");
    setReading(!!entryId);
    setWide(false);
  }, [folio?.id, entryId, openRequest]);
  useEffect(() => {
    if (dimmed) dialog.current?.close();
  }, [dimmed]);
  async function attach(files: File[]) {
    if (!folio || !files.length) return;
    setProblem("");
    setBusy(true);
    try {
      if (folio.files.length + files.length > 8)
        throw new Error("Each entry can hold eight originals.");
      const total =
        folio.uploads.reduce((sum, item) => sum + item.data.length * 0.75, 0) +
        files.reduce((sum, item) => sum + item.size, 0);
      if (total > MAX_ORIGINAL_BYTES) throw new Error("Save up to 18 MB at a time, then add more.");
      const next = [...folio.files],
        uploads = [...folio.uploads];
      for (const item of files) {
        const prepared = await prepareOriginal(item, role.current);
        if (next.some((f) => f.hash === prepared.file.hash))
          throw new Error("That original is already attached.");
        next.push(prepared.file);
        uploads.push(prepared.upload);
      }
      if (current.current?.id !== folio.id) return;
      current.current.change(next, uploads);
      select(folio.files.length);
      setReading(false);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Could not open that file.");
    } finally {
      setBusy(false);
    }
  }
  function choose(kind: PalaceOriginal["role"]) {
    role.current = kind;
    if (upload.current)
      upload.current.accept =
        kind === "video" ? "video/mp4,.mp4" : "image/png,image/jpeg,image/webp,application/pdf";
    upload.current?.click();
  }
  function submit(event: KeyboardEvent<HTMLDialogElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && canSave) {
      event.preventDefault();
      onSave();
    }
  }
  return (
    <>
      {!dimmed && onCreate && kinds.length > 0 && (
        <div className="palace-add-work">
          {kinds.map((kind) => (
            <button
              type="button"
              key={kind}
              disabled={locked}
              onClick={() => {
                void Promise.resolve(onCreate(kind)).then(() => {
                  setReading(false);
                  show();
                  requestAnimationFrame(() => {
                    if (!metadata.current) return;
                    metadata.current.open = true;
                    metadata.current.querySelector("input")?.focus();
                  });
                });
              }}
            >
              Add {kind}
            </button>
          ))}
        </div>
      )}
      <button
        type="button"
        className="palace-full-open"
        hidden={dimmed}
        aria-label="Open full writing view"
        onClick={() => {
          setReading(false);
          show();
        }}
      >
        {entryId ? "Open desk" : "Write"}
      </button>
      <dialog
        ref={dialog}
        className="palace-desk"
        onClose={(event) => event.currentTarget.querySelector("video")?.pause()}
        onKeyDown={submit}
        style={height ? { height } : undefined}
      >
        <button
          type="button"
          className="palace-resize"
          aria-label="Resize writing view"
          onPointerDown={(event) => {
            drag.current = { startHeight: dialog.current!.clientHeight, startY: event.clientY };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (drag.current)
              setHeight(
                resizedDeskHeight(
                  drag.current.startHeight,
                  drag.current.startY,
                  event.clientY,
                  window.innerHeight - 24,
                ),
              );
          }}
          onPointerUp={() => {
            drag.current = null;
          }}
          onPointerCancel={() => {
            drag.current = null;
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp")
              setHeight(
                resizedDeskHeight(
                  dialog.current!.clientHeight,
                  0,
                  event.key === "ArrowUp" ? -40 : 40,
                  window.innerHeight - 24,
                ),
              );
          }}
        />
        <div className="folio-bar">
          <button
            type="button"
            className="palace-full-close"
            onClick={() => dialog.current?.close()}
          >
            Back to room
          </button>
          <strong>{placeholder}</strong>
          {file && (
            <button type="button" onClick={() => setWide(!wide)}>
              {wide ? "Show text" : "Original only"}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setReading(!reading);
              setWide(false);
            }}
          >
            {reading ? "Edit" : "Read"}
          </button>
        </div>
        {file && folio && (
          <div className="folio-bar folio-tabs">
            {folio.files.map((item, i) => (
              <button
                key={item.hash}
                type="button"
                aria-pressed={item === file}
                onClick={() => select(i)}
              >
                {item.role === "video" ? "Video" : item.role === "artwork" ? "Art" : "Manuscript"} ·{" "}
                {item.name}
              </button>
            ))}
            {!reading && (
              <button
                type="button"
                disabled={locked}
                onClick={() => {
                  folio.change(
                    folio.files.filter((f) => f !== file),
                    folio.uploads.filter((u) => u.hash !== file.hash),
                  );
                  select(0);
                  setWide(false);
                }}
              >
                Detach
              </button>
            )}
          </div>
        )}
        <div className="palace-spread" data-split={!!file && !wide}>
          {file && folio && (
            <Folio
              key={folio.id + file.hash}
              api={folio.api}
              id={folio.id}
              file={file}
              pending={folio.uploads.find((u) => u.hash === file.hash)?.data}
            />
          )}
          {(!file || !wide) && (
            <div className="palace-paper">
              {reading ? (
                <article>
                  {folio?.transcript && (
                    <>
                      <h3>Transcript</h3>
                      <p>{folio.transcript}</p>
                    </>
                  )}
                  {value && (
                    <>
                      {folio?.transcript && <h3>Notes</h3>}
                      <p>{value}</p>
                    </>
                  )}
                  {!value && !folio?.transcript && <p>Use Edit to add your notes.</p>}
                </article>
              ) : (
                <>
                  {folio && (file || folio.transcript) && (
                    <textarea
                      aria-label="Searchable transcript"
                      placeholder="Paste or type the transcript for search..."
                      value={folio.transcript}
                      disabled={locked}
                      onChange={(e) => folio.onTranscript(e.target.value)}
                      maxLength={100000}
                    />
                  )}
                  <textarea
                    aria-label="Writing"
                    placeholder={file ? "Your notes..." : placeholder}
                    ref={field}
                    value={value}
                    disabled={locked}
                    maxLength={100000}
                    onChange={(e: ChangeEvent<HTMLTextAreaElement>) => onChange(e.target.value)}
                    spellCheck
                  />
                </>
              )}
            </div>
          )}
        </div>
        <div className="palace-desk-footer">
          {!reading && (
            <>
              <button type="button" className="palace-save" onClick={onSave} disabled={!canSave}>
                Save
              </button>
              {folio && (
                <>
                  <input
                    hidden
                    type="file"
                    ref={upload}
                    multiple
                    onChange={(e) => {
                      void attach(Array.from(e.target.files ?? []));
                      e.target.value = "";
                    }}
                  />
                  <button type="button" disabled={locked} onClick={() => choose("manuscript")}>
                    Add handwriting
                  </button>
                  <button type="button" disabled={locked} onClick={() => choose("artwork")}>
                    Add artwork
                  </button>
                  <button type="button" disabled={locked} onClick={() => choose("video")}>
                    Add video
                  </button>
                </>
              )}
              {details && (
                <details className="palace-details" ref={metadata}>
                  <summary>Details</summary>
                  <div className="palace-details-fields">{details}</div>
                </details>
              )}
            </>
          )}
          {actions}
          <span
            className="palace-save-state"
            data-problem={!!problem || state.kind === "failed" || state.kind === "conflict"}
            aria-live="polite"
          >
            {busy ? "Preparing original..." : problem || statusLine(state)}
          </span>
        </div>
      </dialog>
    </>
  );
}
