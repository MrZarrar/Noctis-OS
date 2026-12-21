import { semantic } from "@noctis/ui";

import type { FinishedRow } from "./model.js";

/** What needs the owner glows the colour the sphere's core turns while it waits. */
export const AMBER = "#ffc16c";

export const OUTCOME: Record<FinishedRow["outcome"], { tone: string; word: string }> = {
  completed: { tone: semantic.success, word: "Done" },
  failed: { tone: semantic.error, word: "Failed" },
  cancelled: { tone: "#a6a3b8", word: "Stopped" },
};
