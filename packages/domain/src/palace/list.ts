import { isFrenchStudyEntry, PALACE_WORK_KINDS } from "@noctis/contracts";
import type { PalaceEntry, PalaceList, PalaceListQuery, PalaceRoom } from "@noctis/contracts";

const ON_SCREEN = ["film", "show"];

export function pagePalaceEntries(entries: PalaceEntry[], options: PalaceListQuery): PalaceList {
  const query = options.query?.toLocaleLowerCase() ?? "";
  const kinds = new Map(entries.map((entry) => [entry.id, entry.kind]));
  // A note lives with its work: film and show notes in the screening room, the rest in the library.
  const inRoom = (entry: PalaceEntry, room: PalaceRoom): boolean => {
    const about = entry.bookId === undefined ? undefined : kinds.get(entry.bookId);
    if (room === "lists") return PALACE_WORK_KINDS.includes(entry.kind);
    if (room === "gallery")
      return !PALACE_WORK_KINDS.includes(entry.kind) && entry.kind !== "quote";
    const screen =
      ON_SCREEN.includes(entry.kind) || (about !== undefined && ON_SCREEN.includes(about));
    if (room === "screening") return screen;
    return !screen && (entry.kind === "book" || entry.bookId !== undefined);
  };
  const visible = entries
    .filter(
      (entry) =>
        (!(options.room || options.excludeStudy) || !isFrenchStudyEntry(entry)) &&
        (options.archived === "all" || entry.archived === (options.archived === "true")) &&
        (options.kind === undefined || entry.kind === options.kind) &&
        (options.bookId === undefined || entry.bookId === options.bookId) &&
        (options.room === undefined || inRoom(entry, options.room)) &&
        (options.cursor === undefined || entry.id > options.cursor) &&
        `${entry.title ?? ""}\n${entry.body}\n${entry.transcript ?? ""}\n${entry.tags.join(" ")}\n${entry.author ?? ""}`
          .toLocaleLowerCase()
          .includes(query),
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const page = visible.slice(0, options.limit);
  return {
    entries: page,
    ...(visible.length > page.length ? { nextCursor: page.at(-1)!.id } : {}),
  };
}
