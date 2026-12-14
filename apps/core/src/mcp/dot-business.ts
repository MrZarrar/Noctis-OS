import { randomUUID } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  AddBooksEntryCommandSchema,
  BooksRangeSchema,
  CreateCustomerCommandSchema,
  CreateJobCommandSchema,
  CreateTradespersonCommandSchema,
  JobStageSchema,
  MoveJobCommandSchema,
  RecordPaymentCommandSchema,
  UpdateJobCommandSchema,
  UtcTimestampSchema,
  UuidSchema,
} from "@noctis/contracts";
import type { Result } from "@noctis/domain";
import { z } from "zod";

import type { LoadedBusiness } from "../business/config.js";
import { roleBrief } from "../business/role-report.js";
import { businessCard, businessInfo, findRole, resolveEmployee } from "../business/config.js";
import {
  addBooksEntry,
  booksSummary,
  createCustomer,
  createJob,
  createTradesperson,
  getBooksEntry,
  getCustomer,
  getJob,
  getTradesperson,
  jobSummary,
  listCustomers,
  listJobs,
  listTradespeople,
  moveJob,
  recordPayment,
  updateJob,
} from "../business/jobs.js";
import type { ConversationService } from "../conversation/service.js";
import type { CommandContext, Kernel } from "../kernel.js";
import { createNote, createReminder, listNotes, listReminders } from "../productivity/service.js";
import { searchVault } from "../vault/search.js";

export interface DotBusinessDeps {
  kernel: Kernel;
  business: LoadedBusiness;
  conversations: Pick<ConversationService, "createThread" | "sendMessage">;
}

// ChatGPT may attach transport metadata to tool arguments. It is ignored, not authorization.
const dotTransportMetadata = z.unknown().optional();
function withoutTransport<T extends { dot?: unknown }>(input: T): Omit<T, "dot"> {
  const fields = { ...input };
  delete fields.dot;
  return fields;
}
const text = (value: unknown) => ({
  content: [
    { type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value) },
  ],
});
const failure = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  isError: true,
});
const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

/**
 * Jarvis at the business's door: everything in business mode, through the same records the
 * owner's pages use. Roles are skills, so Jarvis can read one and do the work on his own
 * quota, or start it as a Noctis session on its ChatGPT model.
 */
export function registerDotBusiness(
  server: McpServer,
  deps: DotBusinessDeps,
  clientId: string,
): void {
  const { kernel, business } = deps;
  const { db } = kernel;
  const context = (): CommandContext => ({
    correlationId: kernel.ids.nextId(),
    actorType: "user",
    actorId: "dot",
  });
  const name = business.config.name;

  function written<T>(
    made: Result<T>,
    replay: (id: string) => T | undefined,
    show: (value: T) => unknown = (value) => value,
  ) {
    if (made.ok) return text(show(made.value));
    if (made.conflict.kind === "idempotent_replay") {
      const value = replay(made.conflict.existingId);
      if (value !== undefined) return text(show(value));
    }
    if (made.conflict.kind === "unavailable") return failure(made.conflict.reason);
    if (made.conflict.kind === "revision_conflict")
      return failure("The record changed. Read it again before updating.");
    return failure(`Change refused: ${made.conflict.kind}.`);
  }

  server.registerTool(
    "list_jobs",
    {
      description: "List job summaries, optionally filtered by stage. Contact details are omitted.",
      inputSchema: { stage: JobStageSchema.optional(), dot: dotTransportMetadata },
      annotations: READ,
    },
    ({ stage }) =>
      text(
        listJobs(db)
          .filter((job) => !stage || job.stage === stage)
          .map(jobSummary),
      ),
  );

  server.registerTool(
    "read_job",
    {
      description: "Read a job including its customer, quote, visits, invoice, costs and timeline.",
      inputSchema: { jobId: UuidSchema, dot: dotTransportMetadata },
      annotations: READ,
    },
    ({ jobId }) => {
      const job = getJob(db, jobId);
      return job
        ? text({ job, customer: job.customerId && getCustomer(db, job.customerId) })
        : failure("Job not found.");
    },
  );

  const findJob = (id: string) => getJob(db, id);
  const enquiry = CreateJobCommandSchema.omit({ stage: true }).shape;
  server.registerTool(
    "add_enquiry",
    {
      description:
        "Capture a new enquiry. Use the customer ID from list_customers or add_customer. Use a stable idempotency key on retries. Amounts are in pence.",
      inputSchema: { ...enquiry, dot: dotTransportMetadata },
      annotations: WRITE,
    },
    (input) =>
      written(
        createJob(kernel, context(), { ...withoutTransport(input), stage: "enquiry" }),
        findJob,
        jobSummary,
      ),
  );

  server.registerTool(
    "update_job",
    {
      description:
        "Update job details with a patch and the revision from read_job. Amounts are in pence. Saving a quote or invoice here does not send it.",
      inputSchema: { ...UpdateJobCommandSchema.shape, dot: dotTransportMetadata },
      annotations: WRITE,
    },
    (input) => written(updateJob(kernel, context(), withoutTransport(input)), findJob, jobSummary),
  );

  server.registerTool(
    "move_job",
    {
      description:
        "Move a job to a new stage using its current revision. Only move to Paid when payment was received. Paid records the invoice in Books.",
      inputSchema: { ...MoveJobCommandSchema.shape, dot: dotTransportMetadata },
      annotations: WRITE,
    },
    (input) => written(moveJob(kernel, context(), withoutTransport(input)), findJob, jobSummary),
  );

  server.registerTool(
    "record_payment",
    {
      description:
        "Record money already received for a job invoice. Supply the amount in pence for a part payment. Omitting it settles the remaining balance. This records income without transferring money.",
      inputSchema: { ...RecordPaymentCommandSchema.shape, dot: dotTransportMetadata },
      annotations: WRITE,
    },
    (input) =>
      written(recordPayment(kernel, context(), withoutTransport(input)), findJob, jobSummary),
  );

  server.registerTool(
    "add_expense",
    {
      description:
        "Record an expense or trade payment that already happened. Use integer pence and a date in YYYY-MM-DD.",
      inputSchema: {
        ...AddBooksEntryCommandSchema.shape,
        kind: z.enum(["expense", "trade_payment"]).default("expense"),
        dot: dotTransportMetadata,
      },
      annotations: WRITE,
    },
    (input) =>
      written(
        addBooksEntry(kernel, context(), withoutTransport(input)),
        (id) => getBooksEntry(db, id),
        ({ id, revision }) => ({ id, revision }),
      ),
  );

  server.registerTool(
    "books_summary",
    {
      description:
        "Total income, expenses, trade payments and profit in pence. Optional dates are inclusive and use YYYY-MM-DD.",
      inputSchema: { ...BooksRangeSchema.shape, dot: dotTransportMetadata },
      annotations: READ,
    },
    ({ from, to }) => {
      const range = BooksRangeSchema.safeParse({ from, to });
      return range.success
        ? text(booksSummary(db, range.data))
        : failure("From date must be on or before to date.");
    },
  );

  server.registerTool(
    "list_customers",
    {
      description:
        "List customers with their contact details. Use personal data only for the business task requested.",
      inputSchema: { dot: dotTransportMetadata },
      annotations: READ,
    },
    () => text(listCustomers(db)),
  );

  server.registerTool(
    "add_customer",
    {
      description: "Add a customer and return the ID for a job enquiry.",
      inputSchema: { ...CreateCustomerCommandSchema.shape, dot: dotTransportMetadata },
      annotations: WRITE,
    },
    (input) =>
      written(
        createCustomer(kernel, context(), withoutTransport(input)),
        (id) => getCustomer(db, id),
        ({ id, revision }) => ({ id, revision }),
      ),
  );

  server.registerTool(
    "list_tradespeople",
    {
      description:
        "List tradespeople and their trades, insurance expiry and IDs for job assignments.",
      inputSchema: { dot: dotTransportMetadata },
      annotations: READ,
    },
    () =>
      text(
        listTradespeople(db).map(({ id, name, trades, insuranceExpiry, revision }) => ({
          id,
          name,
          trades,
          insuranceExpiry,
          revision,
        })),
      ),
  );

  server.registerTool(
    "add_tradesperson",
    {
      description:
        "Add a tradesperson to the business records and return their ID for assignments.",
      inputSchema: { ...CreateTradespersonCommandSchema.shape, dot: dotTransportMetadata },
      annotations: WRITE,
    },
    (input) =>
      written(
        createTradesperson(kernel, context(), withoutTransport(input)),
        (id) => getTradesperson(db, id),
        ({ id, revision }) => ({ id, revision }),
      ),
  );

  server.registerTool(
    "business_status",
    {
      description: `What is open in ${name}: its roles, open to-dos, reminders due and recent notes. Start here for anything about the business.`,
      inputSchema: { dot: dotTransportMetadata },
      annotations: READ,
    },
    () => {
      const reminders = listReminders(db, 200, undefined, "business");
      return text({
        ...businessInfo(business),
        openTodos: reminders
          .filter((r) => r.trigger === null && r.status === "pending")
          .map((r) => ({ id: r.id, text: r.text })),
        remindersDue: reminders
          .filter((r) => r.status === "due")
          .map((r) => ({ id: r.id, text: r.text })),
        recentNotes: listNotes(db, 10, "", "business").map((n) => ({ id: n.id, title: n.title })),
      });
    },
  );

  server.registerTool(
    "business_role_report",
    {
      description:
        "When asked for a status report as an employee, use their name or the role id from business_status (marketer means marketing). Respond as that role from its brief and current business records. No session or assignment is created.",
      inputSchema: { dot: dotTransportMetadata, roleId: z.string().min(1).max(60) },
      annotations: READ,
    },
    ({ roleId }) => {
      const role = resolveEmployee(business, roleId);
      return role
        ? text(roleBrief(db, business, role, kernel.clock.now()))
        : failure("Unknown role. Check business_status.");
    },
  );
  server.registerTool(
    "business_role",
    {
      description: `When the owner asks to speak to someone or put them on the line, pass their name or role id here. Take their part yourself in this private conversation until switched or dismissed. No new session. Follow the role skill. Keep all outward drafts in the business voice. Only the owner spends money.`,
      inputSchema: { dot: dotTransportMetadata, roleId: z.string().min(1).max(60) },
      annotations: READ,
    },
    ({ roleId }) => {
      const role = resolveEmployee(business, roleId);
      return role === undefined
        ? failure("No such role. Role ids are in business_status.")
        : text(businessCard(business, role));
    },
  );

  server.registerTool(
    "business_vault_search",
    {
      description: `Search ${name}'s own notes only. Read one with vault_read.`,
      inputSchema: {
        dot: dotTransportMetadata,
        query: z.string().min(1).max(500),
        limit: z.number().int().min(1).max(20).optional(),
      },
      annotations: READ,
    },
    ({ query, limit }) =>
      text(searchVault(db, query, { limit: limit ?? 8, onlyTag: business.config.vaultTag })),
  );

  server.registerTool(
    "list_business_todos",
    {
      description: `${name}'s open to-dos.`,
      inputSchema: { dot: dotTransportMetadata },
      annotations: READ,
    },
    () =>
      text(
        listReminders(db, 200, "pending", "business")
          .filter((r) => r.trigger === null)
          .map((r) => ({ id: r.id, text: r.text, note: r.note, revision: r.revision })),
      ),
  );

  server.registerTool(
    "create_business_todo",
    {
      description: `Add a to-do to ${name}. Put the role it is for at the start, as "Bookkeeper: ..." when there is one.`,
      inputSchema: {
        dot: dotTransportMetadata,
        text: z.string().trim().min(1).max(2000),
        note: z.string().max(20_000).optional(),
      },
      annotations: WRITE,
    },
    ({ text: body, note }) => {
      const made = createReminder(kernel, context(), {
        idempotencyKey: randomUUID(),
        text: body,
        ...(note === undefined ? {} : { note }),
        trigger: null,
        business: true,
      });
      return made.ok ? text({ id: made.value.id }) : failure(`Not added: ${made.conflict.kind}.`);
    },
  );

  server.registerTool(
    "create_business_reminder",
    {
      description: `A reminder for ${name} at a time (ISO 8601 with offset, in the future).`,
      inputSchema: {
        dot: dotTransportMetadata,
        text: z.string().trim().min(1).max(2000),
        at: UtcTimestampSchema,
      },
      annotations: WRITE,
    },
    ({ text: body, at }) => {
      const made = createReminder(kernel, context(), {
        idempotencyKey: randomUUID(),
        text: body,
        trigger: { kind: "at", at },
        business: true,
      });
      return made.ok ? text({ id: made.value.id }) : failure(`Not added: ${made.conflict.kind}.`);
    },
  );

  server.registerTool(
    "create_business_note",
    {
      description: `A Noctis note for ${name}: drafts, prices, call notes. Durable facts about the business go to the business Vault through save_inbox_note with the business tag in its tags.`,
      inputSchema: {
        dot: dotTransportMetadata,
        title: z.string().trim().min(1).max(200),
        body: z.string().max(100_000),
      },
      annotations: WRITE,
    },
    ({ title, body }) => {
      const made = createNote(kernel, context(), {
        idempotencyKey: randomUUID(),
        title,
        body,
        business: true,
      });
      return made.ok ? text({ id: made.value.id }) : failure(`Not saved: ${made.conflict.kind}.`);
    },
  );

  server.registerTool(
    "start_role_session",
    {
      description: `Run one of ${name}'s roles as a Noctis session on the home PC, on its ChatGPT model, instead of doing it yourself. Use when the work needs the home PC's files or browser. Follow it with read_thread.`,
      inputSchema: {
        dot: dotTransportMetadata,
        roleId: z.string().min(1).max(40),
        prompt: z.string().min(1).max(20_000),
        model: z.string().min(1).max(120).optional(),
      },
      annotations: WRITE,
    },
    ({ roleId, prompt, model }) => {
      const role = findRole(business, roleId);
      if (role === undefined) return failure("No such role. Role ids are in business_status.");

      const thread = deps.conversations.createThread(context(), {
        idempotencyKey: randomUUID(),
        identityId: "vesper",
        roleId: role.id,
      });
      if (!thread.ok) return failure(`Not started: ${thread.conflict.kind}.`);

      // Recorded before the first message, so approvals the session raises are Jarvis's to answer.
      db.prepare(
        `INSERT INTO mcp_dot_threads (thread_id, client_id, created_at) VALUES (?, ?, ?)`,
      ).run(thread.value.id, clientId, new Date(kernel.clock.now()).toISOString());

      const sent = deps.conversations.sendMessage(context(), {
        idempotencyKey: randomUUID(),
        identityId: "vesper",
        threadId: thread.value.id,
        text: prompt,
        model: { providerId: "codex", model: model ?? role.model },
      });
      return sent.ok
        ? text({ threadId: thread.value.id, turnId: sent.value.id })
        : failure(`Created the conversation but could not send: ${sent.conflict.kind}.`);
    },
  );
}
