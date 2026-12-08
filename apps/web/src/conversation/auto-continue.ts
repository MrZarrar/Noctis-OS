import type { ConversationThread } from "@noctis/contracts";

const WINDOW_NAME = { five_hour: "5-hour", weekly: "weekly", other: "usage" } as const;

/** What the thread says while it waits for a limit to reset, or undefined when it is not waiting. */
export function autoContinueNote(
  thread: Pick<ConversationThread, "autoContinueAt" | "autoContinueWindow">,
  now: Date,
  timeZone?: string,
): string | undefined {
  if (thread.autoContinueAt === undefined) {
    return undefined;
  }

  const when = new Date(thread.autoContinueAt);
  const day = (date: Date): string =>
    date.toLocaleDateString("en-GB", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
    });
  const time = when.toLocaleTimeString("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const weekday = when.toLocaleDateString("en-GB", { timeZone, weekday: "long" });
  const limit = WINDOW_NAME[thread.autoContinueWindow ?? "other"];

  return `Waiting for the ${limit} limit to reset. Sends continue ${
    day(when) === day(now) ? "" : `on ${weekday} `
  }at ${time}.`;
}
