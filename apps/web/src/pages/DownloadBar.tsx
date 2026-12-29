import { useEffect, useRef, useState } from "react";

import { spacing, typography } from "@noctis/ui";

import { buttonStyle, glass } from "../layout/Page.js";
import { shareBatches } from "./files-view.js";

export interface PickedFile {
  name: string;
  sizeBytes: number;
  url: string;
}

// ponytail: a phone holds a whole batch in memory; lower this if Safari reloads the page.
const SHARE_LIMIT = 250 * 1024 * 1024;

/** One link per file, spaced out so the browser takes each one. */
async function saveByLink(files: readonly PickedFile[]): Promise<void> {
  for (const file of files) {
    const link = document.createElement("a");
    link.href = `${file.url}&download=1`;
    link.download = file.name;
    link.click();
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/**
 * Downloads the picked files. A phone gets them through its share sheet, which
 * saves a whole batch of videos to Photos at once; the sheet only opens from a
 * tap, so each batch is fetched first and saved on a second one.
 */
export function DownloadBar({
  files,
  phone,
  onClear,
}: {
  files: readonly PickedFile[];
  phone: boolean;
  onClear: () => void;
}): JSX.Element {
  const [batches, setBatches] = useState<PickedFile[][]>([]);
  const [batch, setBatch] = useState(0);
  const [ready, setReady] = useState<File[]>();
  const [status, setStatus] = useState<string>();
  const [busy, setBusy] = useState(false);
  const fetching = useRef<AbortController>();
  const picked = files.map((file) => file.url).join("\n");

  const reset = (message?: string): void => {
    fetching.current?.abort();
    setBatches([]);
    setBatch(0);
    setReady(undefined);
    setBusy(false);
    setStatus(message);
  };

  // A changed selection starts again; leaving the folder view stops the fetch.
  useEffect(() => {
    reset();
    return () => fetching.current?.abort();
  }, [picked]);

  const links = async (): Promise<void> => {
    setBusy(true);
    setStatus("Starting downloads. Allow them if the browser asks.");
    await saveByLink(files);
    reset(`Started ${String(files.length)} downloads.`);
  };

  const prepare = async (groups: PickedFile[][], index: number): Promise<void> => {
    const group = groups[index] ?? [];
    const controller = new AbortController();
    fetching.current = controller;
    setBatches(groups);
    setBatch(index);
    setReady(undefined);
    setBusy(true);

    try {
      const fetched: File[] = [];
      for (const [at, file] of group.entries()) {
        setStatus(`Fetching ${String(at + 1)} of ${String(group.length)}: ${file.name}`);
        const response = await fetch(file.url, { signal: controller.signal });
        if (!response.ok) throw new Error(`${file.name}: ${String(response.status)}`);
        const blob = await response.blob();
        fetched.push(new File([blob], file.name, { type: blob.type }));
      }
      if (!navigator.canShare({ files: fetched })) {
        await links();
        return;
      }
      setReady(fetched);
      setStatus(
        groups.length > 1 ? `Batch ${String(index + 1)} of ${String(groups.length)}` : undefined,
      );
      setBusy(false);
    } catch (error) {
      if (!controller.signal.aborted) {
        reset(`Couldn't fetch ${error instanceof Error ? error.message : "a file"}.`);
      }
    }
  };

  const start = (): void => {
    const groups =
      phone && typeof navigator.canShare === "function"
        ? shareBatches(files, SHARE_LIMIT)
        : undefined;
    void (groups === undefined ? links() : prepare(groups, 0));
  };

  const save = async (): Promise<void> => {
    if (ready === undefined) return;
    try {
      await navigator.share({ files: ready });
    } catch (error) {
      // Closing the sheet keeps the batch ready for another tap.
      if (!(error instanceof Error && error.name === "AbortError")) {
        setStatus("The share sheet didn't open. Tap Save again.");
      }
      return;
    }
    if (batch + 1 < batches.length) void prepare(batches, batch + 1);
    else reset("All saved.");
  };

  return (
    <div
      style={{
        ...glass,
        borderRadius: 12,
        position: "sticky",
        bottom: 0,
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: spacing.sm,
        padding: spacing.sm,
      }}
    >
      <span role="status" style={{ flex: "1 1 140px", minWidth: 0, overflowWrap: "anywhere" }}>
        {status ?? `${String(files.length)} selected`}
      </span>
      <button
        type="button"
        onClick={() => {
          reset();
          onClear();
        }}
        style={{ ...buttonStyle, color: typography.color.muted }}
      >
        Clear
      </button>
      {ready === undefined ? (
        <button
          type="button"
          disabled={busy || files.length === 0}
          onClick={start}
          style={buttonStyle}
        >
          Download
        </button>
      ) : (
        <button type="button" onClick={() => void save()} style={buttonStyle}>
          Save {ready.length === 1 ? "1 file" : `${String(ready.length)} files`}
        </button>
      )}
    </div>
  );
}
