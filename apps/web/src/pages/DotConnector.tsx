import { spacing, typography } from "@noctis/ui";

import { ActionButton } from "../layout/ActionButton.js";
import { SectionHeading, glass } from "../layout/Page.js";

export interface DotStatus {
  addressSet: boolean;
  clients: number;
  activeTokens: number;
}

/** The kinds of update Dot can be pushed about, in the order the core lists them. */
const PUSH_CHOICES: ReadonlyArray<readonly [string, string]> = [
  ["needs_you", "Something needs me"],
  ["failed", "Something failed"],
  ["finished", "Any session finishes"],
  ["finished_dot", "A session Dot started finishes"],
  ["task_done", "A scheduled task finishes"],
];

const muted = { margin: 0, color: typography.color.muted, fontSize: typography.scale.sm } as const;

/**
 * ChatGPT's Dot connection: whether it is switched on, whether the core has an address for
 * ChatGPT to reach, and who holds access. The switch itself is the "Let ChatGPT's Dot connect"
 * setting above; this panel only reports and disconnects.
 */
export function DotConnectorView({
  enabled,
  status,
  onRevoke,
  push,
}: {
  enabled: boolean;
  status: DotStatus;
  onRevoke: () => void | Promise<unknown>;
  /** The dotPushKinds setting: what Dot gets a notification for. */
  push?: { value: readonly string[]; onSet: (kinds: string[]) => void | Promise<unknown> };
}): JSX.Element {
  return (
    <section
      className="glass-card"
      style={{ ...glass, padding: spacing.lg, display: "grid", gap: spacing.md }}
    >
      <SectionHeading>ChatGPT Dot</SectionHeading>
      <p style={{ ...muted, maxWidth: typography.measurePx }}>
        {enabled ? "On." : "Off."}{" "}
        {enabled && !status.addressSet
          ? "It cannot be reached yet: set NOCTIS_PUBLIC_URL to the address you publish, then restart the core."
          : enabled
            ? "ChatGPT can sign in and use the Dot tools at the published address."
            : "Dot cannot reach Noctis. Turn on Let ChatGPT's Dot connect to allow it."}
      </p>
      {enabled && push !== undefined && (
        <fieldset style={{ border: 0, margin: 0, padding: 0, display: "grid", gap: 4 }}>
          <legend style={{ padding: 0 }}>What Dot is pushed about</legend>
          <p style={muted}>
            Dot gets a notification for these. It can always read everything with noctis_updates.
          </p>
          {PUSH_CHOICES.map(([kind, label]) => (
            <label
              key={kind}
              style={{ display: "flex", alignItems: "center", gap: spacing.sm, minHeight: 44 }}
            >
              <input
                type="checkbox"
                checked={push.value.includes(kind)}
                onChange={(event) => {
                  const next = PUSH_CHOICES.map(([k]) => k).filter((k) =>
                    k === kind ? event.target.checked : push.value.includes(k),
                  );
                  void push.onSet(next);
                }}
                style={{ width: 24, height: 24, margin: 0 }}
              />
              <span>{label}</span>
            </label>
          ))}
        </fieldset>
      )}
      {status.clients > 0 && (
        <p style={muted}>
          {String(status.clients)} connected app{status.clients === 1 ? "" : "s"},{" "}
          {String(status.activeTokens)} active sign-in{status.activeTokens === 1 ? "" : "s"}.
        </p>
      )}
      {(status.clients > 0 || status.activeTokens > 0) && (
        <div>
          <ActionButton onAction={onRevoke} pendingLabel="Disconnecting...">
            Disconnect Dot
          </ActionButton>
        </div>
      )}
    </section>
  );
}
