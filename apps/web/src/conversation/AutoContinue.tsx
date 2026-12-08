import type { ConversationThread } from "@noctis/contracts";
import { spacing, typography } from "@noctis/ui";

import { autoContinueNote } from "./auto-continue.js";

/**
 * Under a thread, above the box: one switch that has Noctis send "continue" when a
 * usage limit that stopped a turn resets, and a line saying so while it waits.
 */
export function AutoContinue({
  thread,
  onChange,
}: {
  thread: ConversationThread;
  onChange: (enabled: boolean) => void | Promise<void>;
}): JSX.Element {
  const note = autoContinueNote(thread, new Date());

  return (
    <div style={{ display: "grid", gap: 2, fontSize: typography.scale.sm }}>
      <label
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: spacing.xs,
          color: typography.color.muted,
        }}
      >
        <input
          type="checkbox"
          checked={thread.autoContinue === true}
          onChange={(event) => void onChange(event.target.checked)}
        />
        Auto continue after a usage limit
      </label>
      {note !== undefined && <span style={{ color: typography.color.muted }}>{note}</span>}
    </div>
  );
}
