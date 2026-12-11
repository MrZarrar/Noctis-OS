import { ATTACHMENT_MEDIA_TYPES } from "@noctis/contracts";
import { spacing, typography } from "@noctis/ui";

import { buttonStyle } from "../layout/Page.js";

/** `![[attachments/cv.pdf]]` lines the core writes into a note when a file is attached. */
const EMBED = /^[ \t]*-?[ \t]*!\[\[(attachments\/[^\]\n]+)\]\][ \t]*\n?/gm;

/** The note's text without its attachment lines, and the attached files they named. */
export function splitAttachments(text: string): { text: string; files: string[] } {
  const files: string[] = [];
  const rest = text.replace(EMBED, (_line, path: string) => {
    files.push(path);
    return "";
  });

  return { text: rest, files };
}

const REFUSALS: Readonly<Record<string, string>> = {
  writes_disabled: "Vault writes are off, so nothing can be attached.",
  path_not_allowed: "Files can only be attached to notes in people, projects and reference.",
  sensitive: "This note is sensitive, so Noctis will not edit it.",
  conflict: "The note changed while the file was uploading. Try again.",
  already_known: "That file is already attached to this note.",
  note_missing: "That note no longer exists.",
};

export function attachRefusal(reason: string): string {
  return REFUSALS[reason] ?? `The file was not attached (${reason}).`;
}

const isImage = (path: string): boolean => /\.(png|jpe?g|gif|webp)$/i.test(path);
const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

/** The files attached to the open note, and the control that adds one. */
export function VaultAttachments({
  files,
  fileUrl,
  onAttach,
  disabled,
}: {
  files: readonly string[];
  fileUrl?: (path: string) => string;
  onAttach?: (file: File) => void;
  disabled?: boolean;
}): JSX.Element | null {
  if (files.length === 0 && onAttach === undefined) {
    return null;
  }

  return (
    <section aria-label="Attached files" style={{ marginTop: spacing.md }}>
      <h3 style={{ margin: `0 0 ${String(spacing.sm)}px`, fontSize: typography.scale.sm }}>Files</h3>
      {files.length === 0 && (
        <p style={{ margin: 0, color: typography.color.muted }}>No files attached.</p>
      )}
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: spacing.sm }}>
        {files.map((path) => {
          const name = path.slice(path.lastIndexOf("/") + 1);
          const url = fileUrl?.(encodePath(path));

          return (
            <li key={path} style={{ display: "flex", gap: spacing.sm, alignItems: "center" }}>
              {url !== undefined && isImage(path) && (
                <img src={url} alt={name} style={{ maxHeight: 96, borderRadius: 6 }} />
              )}
              {url === undefined ? (
                <span>{name}</span>
              ) : (
                <a href={url} target="_blank" rel="noreferrer">
                  {name}
                </a>
              )}
            </li>
          );
        })}
      </ul>
      {onAttach !== undefined && (
        <label style={{ ...buttonStyle, display: "inline-block", marginTop: spacing.sm }}>
          Attach a file
          <input
            type="file"
            accept={ATTACHMENT_MEDIA_TYPES.join(",")}
            disabled={disabled === true}
            style={{ display: "none" }}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";

              if (file !== undefined) {
                onAttach(file);
              }
            }}
          />
        </label>
      )}
    </section>
  );
}
