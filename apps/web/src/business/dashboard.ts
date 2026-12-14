import {
  ApprovalRecordSchema,
  BusinessRoleIdSchema,
  UtcTimestampSchema,
  OfficeModelsSchema,
  ConversationSummarySchema,
  JobSchema,
  ReminderSchema,
  UuidSchema,
  businessDate,
  invoiceBalance,
  type BusinessRole,
  type JobStage,
  type Job,
  type ModelRef,
} from "@noctis/contracts";
import { z } from "zod";
import { productivityCommand } from "../core-client.js";
import { isWaiting } from "../pages/waiting.js";
import type { CoreTransport } from "../transport/CoreTransport.js";
import { readBusiness } from "./records.js";

const Reminders = z.object({ reminders: z.array(ReminderSchema) });
const Conversations = z.object({ conversations: z.array(ConversationSummarySchema) });
const Jobs = z.object({ jobs: z.array(JobSchema) });
const Approvals = z.object({
  approvals: z.array(
    ApprovalRecordSchema.pick({
      id: true,
      consequenceSummary: true,
      outcome: true,
      confirmedAt: true,
      executedAt: true,
      declinedAt: true,
      nodeJobId: true,
    }).strip(),
  ),
});

export function loadOfficeModels(transport: CoreTransport) {
  return readBusiness(transport, "/business/office", OfficeModelsSchema);
}

const ActiveTurn = z.object({
  roleId: BusinessRoleIdSchema,
  threadId: UuidSchema,
  startedAt: UtcTimestampSchema,
  status: z.enum(["queued", "running"]),
  request: z.string(),
});

export async function loadActivity(transport: CoreTransport) {
  return (
    await readBusiness(transport, "/business/activity", z.object({ turns: z.array(ActiveTurn) }))
  ).turns;
}

export function deskActivity(
  role: BusinessRole,
  todos: readonly { id: string; text: string }[] | undefined,
  turns: readonly z.infer<typeof ActiveTurn>[] | undefined,
) {
  const sessions = turns?.filter((t) => t.roleId === role.id);
  const current = sessions?.find((t) => t.status === "running") ?? sessions?.[0];
  const count = todos?.length;
  const state = current
    ? current.status === "running"
      ? "Working"
      : "Queued"
    : !turns || !todos
      ? "Unknown"
      : count
        ? "Open"
        : "Idle";
  return { state, current, count } as const;
}

function openTasks(reminders: z.infer<typeof ReminderSchema>[]) {
  return reminders.filter(
    ({ business, trigger, status }) => business && trigger === null && status !== "done",
  );
}

export async function loadTeam(transport: CoreTransport) {
  const [{ reminders }, { conversations }] = await Promise.all([
    readBusiness(transport, "/reminders?scope=business&limit=200", Reminders),
    readBusiness(transport, "/conversations?identityId=vesper&scope=business", Conversations),
  ]);
  return {
    todos: openTasks(reminders),
    conversations: conversations.toSorted(
      (first, second) => Date.parse(second.lastActiveAt) - Date.parse(first.lastActiveAt),
    ),
  };
}

export function roleTodos(role: BusinessRole, todos: z.infer<typeof ReminderSchema>[]) {
  const prefix = `${role.name}: `;
  return todos
    .filter(({ text }) => text.startsWith(prefix))
    .map(({ id, text }) => ({ id, text: text.slice(prefix.length) }));
}

export function roleWork(role: BusinessRole, data: Awaited<ReturnType<typeof loadTeam>>) {
  return {
    todos: roleTodos(role, data.todos),
    conversations: data.conversations.filter(({ roleId }) => roleId === role.id).slice(0, 5),
  };
}

export const roleModels = {
  "gpt-6.1-terra": "GPT-6.1 Terra",
  "gpt-6.1-sol": "GPT-6.1 Sol",
} as const;

export type RoleModel = string;
export function officeModels(models: readonly ModelRef[]): Record<string, string> {
  const entries = new Map<string, string>();
  for (const m of models)
    if (m.providerId === "codex" && !entries.has(m.model)) entries.set(m.model, m.label ?? m.model);
  return entries.size ? Object.fromEntries(entries) : roleModels;
}

export function roleModel(
  role: BusinessRole,
  storage?: Pick<Storage, "getItem">,
  options: Record<string, string> = roleModels,
): RoleModel {
  try {
    const saved = (storage ?? globalThis.localStorage)?.getItem(`noctis.roleModel.${role.id}`);
    if (saved && Object.hasOwn(options, saved)) return saved;
  } catch {
    // The configured model still works when the browser blocks storage.
  }
  return Object.hasOwn(options, role.model)
    ? role.model
    : (Object.keys(options)[0] ?? "gpt-6.1-terra");
}

export function storeRoleModel(
  roleId: string,
  model: RoleModel,
  storage?: Pick<Storage, "setItem">,
): void {
  try {
    (storage ?? globalThis.localStorage)?.setItem(`noctis.roleModel.${roleId}`, model);
  } catch {
    // The current choice is still usable for this visit.
  }
}

export function giveToJarvis(
  transport: CoreTransport,
  role: BusinessRole,
  text: string,
  idempotencyKey: string,
): Promise<void> {
  return productivityCommand(
    transport,
    "reminder.create",
    { idempotencyKey, text: `${role.name}: ${text}`, trigger: null, assignToJarvis: true },
    true,
  );
}

const ThreadId = z.object({ id: UuidSchema });
const CommandError = z.object({ message: z.string().optional() });

export async function runInNoctis(
  transport: CoreTransport,
  roleId: string,
  text: string,
  model: RoleModel,
  keys: { create: string; send: string },
): Promise<string> {
  const created = await transport.request("POST", "/commands/conversation.create_thread", {
    idempotencyKey: keys.create,
    identityId: "vesper",
    roleId,
  });
  const thread = ThreadId.safeParse(created.body);
  if (created.status !== 200 || !thread.success) {
    throw new Error(
      CommandError.safeParse(created.body).data?.message ??
        "Could not start the conversation. Try again.",
    );
  }
  const sent = await transport.request("POST", "/commands/conversation.send", {
    idempotencyKey: keys.send,
    identityId: "vesper",
    threadId: thread.data.id,
    text,
    model: { providerId: "codex", model },
  });
  if (sent.status !== 200) {
    throw new Error(
      CommandError.safeParse(sent.body).data?.message ??
        "Could not send the first message. Try again.",
    );
  }
  return thread.data.id;
}

export async function loadBusinessHome(transport: CoreTransport, now = new Date()) {
  const [{ approvals }, { jobs }, { reminders }] = await Promise.all([
    readBusiness(transport, "/approvals", Approvals),
    readBusiness(transport, "/business/jobs", Jobs),
    readBusiness(transport, "/reminders?scope=business&limit=200", Reminders),
  ]);
  const today = businessDate(now);
  const pipeline: Record<JobStage, number> = {
    enquiry: 0,
    quoted: 0,
    booked: 0,
    done: 0,
    paid: 0,
    lost: 0,
  };
  for (const job of jobs) pipeline[job.stage] += 1;

  return {
    today,
    jobs,
    queue: workQueue(jobs, today),
    approvals: approvals.filter(isWaiting),
    visits: jobs
      .filter((job) => job.stage !== "lost")
      .flatMap((job) => job.visits.map((visit) => ({ ...visit, jobId: job.id, title: job.title })))
      .filter(({ at }) => businessDate(new Date(at)) === today)
      .toSorted((first, second) => Date.parse(first.at) - Date.parse(second.at)),
    enquiries: jobs.filter(({ stage }) => stage === "enquiry"),
    invoices: jobs.flatMap(({ id, title, invoice }) =>
      invoice && !invoice.paidAt
        ? [{ ...invoice, amount: invoiceBalance(invoice), jobId: id, title }]
        : [],
    ),
    reminders: reminders.filter(({ business, status }) => business && status === "due"),
    todos: openTasks(reminders),
    pipeline,
  };
}

export function workQueue(jobs: readonly Job[], today: string) {
  return jobs
    .flatMap((job) => {
      if (job.stage === "lost" || job.invoice?.paidAt) return [];
      const due = job.invoice?.dueAt;
      const overdue = due && (due.includes("T") ? businessDate(new Date(due)) : due) < today;
      const action = overdue
        ? "Overdue"
        : job.stage === "done" && !job.invoice
          ? "Raise invoice"
          : job.stage === "enquiry" && !job.quote
            ? "Prepare quote"
            : job.quote &&
                !job.quote.sentAt &&
                !job.quote.acceptedAt &&
                ["enquiry", "quoted"].includes(job.stage)
              ? "Review quote"
              : job.stage === "quoted" && job.quote?.acceptedAt
                ? "Book visit"
                : job.stage === "booked" &&
                    !job.tradespersonIds.length &&
                    !job.visits.some((v) => v.tradespersonIds.length)
                  ? "Assign trade"
                  : job.stage === "booked" && !job.visits.length
                    ? "Schedule visit"
                    : undefined;
      return action ? [{ job, action }] : [];
    })
    .sort(
      (a, b) =>
        Number(b.action === "Overdue") - Number(a.action === "Overdue") ||
        a.job.updatedAt.localeCompare(b.job.updatedAt),
    );
}
