import { PALACE_WORK_KINDS } from "@noctis/contracts";
import type { PalaceEntry, PalaceRoom } from "@noctis/contracts";

export interface EntryGroup {
  heading: string;
  entries: PalaceEntry[];
}

const READ = { planned: "to read", reading: "reading", paused: "paused", finished: "read" };
const WATCH = { planned: "to watch", reading: "watching", paused: "paused", finished: "watched" };

/** The status in the words of its medium: a book is read, a film or show is watched. */
export function statusLabel(entry: PalaceEntry): string | undefined {
  if (entry.readingStatus === undefined) return undefined;
  return (entry.kind === "book" ? READ : WATCH)[entry.readingStatus];
}

const BY_STATUS = [
  ["Now", "reading"],
  ["Paused", "paused"],
  ["Up next", "planned"],
  ["Finished", "finished"],
] as const;

/** Splits a room's entries into the sections it shows, keeping each section's order. */
export function groupEntries(room: PalaceRoom, entries: readonly PalaceEntry[]): EntryGroup[] {
  const groups: EntryGroup[] =
    room === "gallery"
      ? [
          { heading: "Refined pieces", entries: entries.filter((entry) => entry.refined === true) },
          { heading: "Jottings", entries: entries.filter((entry) => entry.refined !== true) },
        ]
      : [
          ...BY_STATUS.map(([heading, status]) => ({
            heading,
            entries: entries.filter(
              (entry) => PALACE_WORK_KINDS.includes(entry.kind) && entry.readingStatus === status,
            ),
          })),
          {
            heading: "No status yet",
            entries: entries.filter(
              (entry) =>
                PALACE_WORK_KINDS.includes(entry.kind) && entry.readingStatus === undefined,
            ),
          },
          {
            heading: "Notes and quotes",
            entries: entries.filter((entry) => !PALACE_WORK_KINDS.includes(entry.kind)),
          },
        ];
  return groups.filter((group) => group.entries.length > 0);
}
