import type { IntelligenceState, RailItem } from "@noctis/ui";

export type CoreSlot = "hero" | "composer" | "companion";
export type Dock = {
  anchor: "slot" | "corner" | "hidden";
  slots?: readonly CoreSlot[];
  size: number;
};

/**
 * Where the one core sits on each page. Presence and Threads keep a place for it
 * in their own layout; everywhere else it waits in the corner beside the work.
 * The Vault draws its own sphere, so the core gives way there — except for an
 * approval, which the owner must never lose sight of. Jobs and Books leave the
 * board and ledger clear on the same terms.
 */
export function dockFor(page: RailItem, state: IntelligenceState, mobile: boolean): Dock {
  if (page === "Presence") return { anchor: "slot", slots: ["hero"], size: 0 };
  if (page === "Threads") return { anchor: "slot", slots: ["companion", "composer"], size: 76 };
  if ((page === "Vault" || page === "Jobs" || page === "Books") && state !== "waiting_for_approval") {
    return { anchor: "hidden", size: 0 };
  }
  return { anchor: "corner", size: cornerSize(mobile) };
}

/** Also where a page's slot falls back to while the page is not drawing it. */
export function cornerSize(mobile: boolean): number {
  return mobile ? 72 : 96;
}
