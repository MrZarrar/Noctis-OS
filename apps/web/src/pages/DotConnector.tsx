import { spacing, typography } from "@noctis/ui";

import { ActionButton } from "../layout/ActionButton.js";
import { SectionHeading, glass } from "../layout/Page.js";

export interface DotStatus {
  addressSet: boolean;
  clients: number;
  activeTokens: number;
}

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
}: {
  enabled: boolean;
  status: DotStatus;
  onRevoke: () => void | Promise<unknown>;
}): JSX.Element {
  return (
    <section style={{ ...glass, padding: spacing.lg, display: "grid", gap: spacing.md }}>
      <SectionHeading>ChatGPT Dot</SectionHeading>
      <p style={{ ...muted, maxWidth: typography.measurePx }}>
        {enabled ? "On." : "Off."}{" "}
        {enabled && !status.addressSet
          ? "It cannot be reached yet: set NOCTIS_PUBLIC_URL to the address you publish, then restart the core."
          : enabled
            ? "ChatGPT can sign in and use the Dot tools at the published address."
            : "Dot cannot reach Noctis. Turn on Let ChatGPT's Dot connect to allow it."}
      </p>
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
