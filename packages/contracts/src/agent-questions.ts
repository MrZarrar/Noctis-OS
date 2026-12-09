import { z } from "zod";

import type { RuntimeItem } from "./runtime.js";

/** The user-facing fields of the runtime's AskUserQuestion input. */
export const QuestionsSchema = z.object({
  questions: z
    .array(
      z.object({
        question: z.string(),
        header: z.string().optional(),
        multiSelect: z.boolean().optional(),
        options: z.array(z.object({ label: z.string(), description: z.string().optional() })),
      }),
    )
    .min(1),
});

export type AgentQuestion = z.infer<typeof QuestionsSchema>["questions"][number];

export function questionsOf(item: RuntimeItem): AgentQuestion[] | undefined {
  if (item.kind !== "tool_call" || item.tool !== "AskUserQuestion") return undefined;
  const parsed = QuestionsSchema.safeParse(item.input);
  return parsed.success ? parsed.data.questions : undefined;
}

/** Once a newer turn starts, the previous turn's questions are no longer open. */
export function openQuestions(
  turns: readonly { status: string; items: readonly RuntimeItem[] }[],
): AgentQuestion[] {
  const turn = turns.at(-1);
  if (turn === undefined || turn.status === "queued" || turn.status === "running") return [];
  return turn.items.flatMap((item) => questionsOf(item) ?? []);
}
