import { semantic, spacing, typography } from "@noctis/ui";
import { z } from "zod";

import { Markdown } from "../conversation/Markdown.js";
import { ActionButton } from "../layout/ActionButton.js";
import { glass } from "../layout/Page.js";

export const BriefSchema = z.object({
  core: z.string(),
  living: z.string(),
  generatedAt: z.string().optional(),
});

export type Brief = z.infer<typeof BriefSchema>;

/** Where the page remembers which Core text the owner last copied. */
export const COPIED_KEY = "noctis.memoryBrief.copiedCore";

/** A short fingerprint of the Core text: enough to tell whether it changed since the last copy. */
export function coreFingerprint(core: string): string {
  let hash = 2166136261;
  for (const char of core.replace(/\s+/g, " ").trim()) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  }
  return hash.toString(16);
}

/** True when the owner has never copied Core, or copied a different one. */
export function coreChangedSinceCopy(core: string, copied: string | null): boolean {
  return copied !== coreFingerprint(core);
}

const muted = { margin: 0, color: typography.color.muted } as const;

export function MemoryBrief({
  brief,
  changed,
  onCopy,
}: {
  brief: Brief;
  changed: boolean;
  onCopy: () => void | Promise<unknown>;
}): JSX.Element {
  return (
    <section
      className="glass-card"
      aria-label="Memory brief"
      style={{ ...glass, padding: spacing.lg, minWidth: 0, display: "grid", gap: spacing.md }}
    >
      <h2 style={{ margin: 0, fontSize: typography.scale.md }}>Memory brief</h2>
      <p style={muted}>
        Every agent reads this at the start of a conversation. Core is the part for ChatGPT's custom
        instructions.
        {brief.generatedAt === undefined ? "" : ` Written ${brief.generatedAt.slice(0, 10)}.`}
      </p>
      <div style={{ maxWidth: typography.measurePx, lineHeight: 1.55, overflowWrap: "anywhere" }}>
        <h3 style={{ margin: 0, fontSize: typography.scale.md }}>Core</h3>
        <Markdown text={brief.core} />
      </div>
      <div style={{ display: "flex", gap: spacing.sm, alignItems: "center", flexWrap: "wrap" }}>
        <ActionButton onAction={onCopy} pendingLabel="Copying...">
          Copy for ChatGPT
        </ActionButton>
        {changed && (
          <span role="status" style={{ color: semantic.warning }}>
            Changed since you last copied it
          </span>
        )}
      </div>
    </section>
  );
}
