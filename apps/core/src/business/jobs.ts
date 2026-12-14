import {
  BooksEntrySchema,
  CreateJobCommandSchema,
  CustomerSchema,
  JobSchema,
  TradespersonSchema,
  businessDate,
  invoiceBalance,
  type AddBooksEntryCommandSchema,
  type BooksEntry,
  type BooksRange,
  type BooksSummary,
  type CreateCustomerCommandSchema,
  type CreateTradespersonCommandSchema,
  type Customer,
  type DeleteBooksEntryCommandSchema,
  type DeleteCustomerCommandSchema,
  type DeleteJobCommandSchema,
  type DeleteTradespersonCommandSchema,
  type Job,
  type MoveJobCommandSchema,
  type RecordPaymentCommandSchema,
  type Tradesperson,
  type UpdateCustomerCommandSchema,
  type UpdateJobCommandSchema,
  type UpdateTradespersonCommandSchema,
} from "@noctis/contracts";
import { checkRevision, conflict, ok, type Result } from "@noctis/domain";
import type { z } from "zod";
import { getAttachment } from "../attachments/service.js";
import { getThread } from "../conversation/threads.js";
import type { NoctisDatabase } from "../db/connection.js";
import { runCommand, type CommandContext, type Kernel } from "../kernel.js";
import { getReminder } from "../productivity/service.js";

type RecordMeta = Pick<Job, "id" | "revision" | "createdAt" | "updatedAt">;
type Mutation = { idempotencyKey: string; expectedRevision: number };
type Table = "customers" | "tradespeople" | "jobs" | "books_entries";
type Row = { data_json: string };
type Store<T extends RecordMeta> = ReturnType<typeof store<T>>;

function store<T extends RecordMeta>(table: Table, schema: z.ZodType<T>) {
  const parse = (row: Row): T => schema.parse(JSON.parse(row.data_json));
  return {
    get(this: void, db: NoctisDatabase, id: string): T | undefined {
      const row = db.prepare(`SELECT data_json FROM ${table} WHERE id = ?`).get(id) as
        Row | undefined;
      return row && parse(row);
    },
    list(this: void, db: NoctisDatabase): T[] {
      return (db.prepare(`SELECT data_json FROM ${table} ORDER BY id DESC`).all() as Row[]).map(
        parse,
      );
    },
    save(db: NoctisDatabase, value: T): void {
      db.prepare(
        `INSERT INTO ${table} (id, data_json) VALUES (?, ?)
        ON CONFLICT(id) DO UPDATE SET data_json = excluded.data_json`,
      ).run(value.id, JSON.stringify(schema.parse(value)));
    },
    delete(db: NoctisDatabase, id: string): void {
      db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    },
  };
}

const customers = store<Customer>("customers", CustomerSchema);
const tradespeople = store<Tradesperson>("tradespeople", TradespersonSchema);
const jobs = store<Job>("jobs", JobSchema);
const books = store<BooksEntry>("books_entries", BooksEntrySchema);
export const { get: getCustomer, list: listCustomers } = customers;
export const { get: getTradesperson, list: listTradespeople } = tradespeople;
export const { get: getJob, list: listJobs } = jobs;
export const { get: getBooksEntry } = books;

const missing = (entity: string, id: string) => conflict<never>({ kind: "not_found", entity, id });
const refused = (reason: string) =>
  conflict<never>({ kind: "unavailable", entity: "Business record", reason });
const now = (kernel: Kernel) => new Date(kernel.clock.now()).toISOString();

function write<T>(
  kernel: Kernel,
  context: CommandContext,
  scope: string,
  key: string,
  id: string,
  change: (db: NoctisDatabase) => Result<T>,
): Result<T> {
  return runCommand(kernel, { scope, key, resultId: id }, (tx) => {
    const result = change(tx);
    if (!result.ok) return result;
    return ok({
      value: result.value,
      events: [
        {
          id: kernel.ids.nextId(),
          streamType: "business",
          streamId: id,
          type: "business.record_changed.v1",
          actorType: context.actorType,
          actorId: context.actorId,
          correlationId: context.correlationId,
          occurredAt: now(kernel),
          payloadVersion: 1,
          payload: { command: scope },
        },
      ],
    });
  });
}

function create<T extends RecordMeta>(
  kernel: Kernel,
  context: CommandContext,
  scope: string,
  target: Store<T>,
  key: string,
  data: (db: NoctisDatabase, meta: RecordMeta) => Result<T>,
): Result<T> {
  const id = kernel.ids.nextId();
  return write(kernel, context, scope, key, id, (db) => {
    const at = now(kernel);
    const result = data(db, { id, revision: 0, createdAt: at, updatedAt: at });
    if (result.ok) target.save(db, result.value);
    return result;
  });
}

function mutate<T extends RecordMeta, R>(
  kernel: Kernel,
  context: CommandContext,
  scope: string,
  target: Store<T>,
  id: string,
  command: Mutation,
  change: (db: NoctisDatabase, current: T, revision: number) => Result<R>,
): Result<R> {
  return write(kernel, context, scope, command.idempotencyKey, id, (db) => {
    const current = target.get(db, id);
    if (!current) return missing(scope.split(".")[1] ?? "record", id);
    const revision = checkRevision(command.expectedRevision, current.revision);
    return revision.ok ? change(db, current, revision.value) : revision;
  });
}

function replaceFields<T extends object>(current: T, patch: object): T {
  const merged = { ...current, ...patch };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) Reflect.deleteProperty(merged, key);
    if (value === undefined) Reflect.set(merged, key, Reflect.get(current, key));
  }
  return merged;
}

export function createCustomer(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof CreateCustomerCommandSchema>,
): Result<Customer> {
  const { idempotencyKey, ...fields } = command;
  return create(
    kernel,
    context,
    "business.customer.create",
    customers,
    idempotencyKey,
    (_db, meta) => ok({ ...fields, ...meta }),
  );
}

export function updateCustomer(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof UpdateCustomerCommandSchema>,
): Result<Customer> {
  return mutate(
    kernel,
    context,
    "business.customer.update",
    customers,
    command.customerId,
    command,
    (db, current, revision) => {
      const value = { ...replaceFields(current, command.patch), revision, updatedAt: now(kernel) };
      customers.save(db, value);
      return ok(value);
    },
  );
}

export function deleteCustomer(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof DeleteCustomerCommandSchema>,
): Result<{ id: string }> {
  return mutate(
    kernel,
    context,
    "business.customer.delete",
    customers,
    command.customerId,
    command,
    (db, current) => {
      const linked = (
        db
          .prepare("SELECT data_json FROM jobs WHERE json_extract(data_json, '$.customerId') = ?")
          .all(current.id) as Row[]
      ).map((row) => JobSchema.parse(JSON.parse(row.data_json)));
      if (linked.length > 0 && !command.detachJobs)
        return refused(
          "This customer still has jobs. Confirm detaching the jobs before deleting the customer.",
        );
      for (const job of linked) {
        const at = now(kernel);
        jobs.save(db, {
          ...job,
          customerId: null,
          updatedAt: at,
          revision: job.revision + 1,
          timeline: [...job.timeline, { at, actor: context.actorId, change: "Customer removed" }],
        });
      }
      customers.delete(db, current.id);
      return ok({ id: current.id });
    },
  );
}

export function createTradesperson(
  kernel: Kernel,
  context: CommandContext,
  command: z.input<typeof CreateTradespersonCommandSchema>,
): Result<Tradesperson> {
  const { idempotencyKey, ...fields } = command;
  return create(
    kernel,
    context,
    "business.tradesperson.create",
    tradespeople,
    idempotencyKey,
    (_db, meta) => ok({ ...fields, certificateNumbers: fields.certificateNumbers ?? [], ...meta }),
  );
}

export function updateTradesperson(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof UpdateTradespersonCommandSchema>,
): Result<Tradesperson> {
  return mutate(
    kernel,
    context,
    "business.tradesperson.update",
    tradespeople,
    command.tradespersonId,
    command,
    (db, current, revision) => {
      const value = { ...replaceFields(current, command.patch), revision, updatedAt: now(kernel) };
      tradespeople.save(db, value);
      return ok(value);
    },
  );
}

const assignedTrades = (job: Job): Set<string> =>
  new Set([
    ...job.tradespersonIds,
    ...job.visits.flatMap((visit) => visit.tradespersonIds),
    ...job.costs.flatMap((cost) => (cost.tradespersonId ? [cost.tradespersonId] : [])),
  ]);

export function deleteTradesperson(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof DeleteTradespersonCommandSchema>,
): Result<{ id: string }> {
  return mutate(
    kernel,
    context,
    "business.tradesperson.delete",
    tradespeople,
    command.tradespersonId,
    command,
    (db, current) => {
      if (listJobs(db).some((job) => assignedTrades(job).has(current.id)))
        return refused("This tradesperson is still linked to jobs.");
      tradespeople.delete(db, current.id);
      return ok({ id: current.id });
    },
  );
}

export function jobSummary({ id, title, trade, stage, source, customerId, revision }: Job) {
  return { id, title, trade, stage, source, customerId, revision };
}

function validateJobLinks(db: NoctisDatabase, job: Job, before?: Job): Result<void> {
  if (job.customerId && !getCustomer(db, job.customerId))
    return missing("Customer", job.customerId);
  for (const id of assignedTrades(job))
    if (!getTradesperson(db, id)) return missing("Tradesperson", id);
  for (const id of job.todoIds) {
    if (before?.todoIds.includes(id)) continue;
    const todo = getReminder(db, id);
    if (todo?.business !== true || todo.trigger !== null) return missing("Business to-do", id);
  }
  for (const id of job.threadIds) {
    if (!before?.threadIds.includes(id) && !getThread(db, id)?.roleId)
      return missing("Business conversation", id);
  }
  return ok(undefined);
}

function ledgerDate(date: string): string {
  return date.includes("T") ? businessDate(new Date(date)) : date;
}

function postInvoice(db: NoctisDatabase, job: Job): Result<Job> {
  const entry = getBooksEntry(db, job.id);
  const invoice = job.invoice;
  if (
    invoice &&
    listJobs(db).some(
      (other) =>
        other.id !== job.id && other.invoice?.number.toLowerCase() === invoice.number.toLowerCase(),
    )
  )
    return refused("That invoice number is already in use.");
  const remaining = invoice
    ? invoice.amount - (invoice.receipts ?? []).reduce((sum, r) => sum + r.amount, 0)
    : 0;
  if (job.stage === "paid" && !invoice)
    return refused("Add an invoice before moving this job to Paid.");
  if (
    entry &&
    (!invoice?.paidAt || entry.amount !== remaining || entry.date !== ledgerDate(invoice.paidAt))
  ) {
    return refused("The recorded payment amount and date are locked to the books entry.");
  }
  if (entry && job.stage !== "paid") return refused("A settled invoice must stay in Paid.");
  if (!invoice || (job.stage !== "paid" && !invoice.paidAt) || entry) return ok(job);
  const paidAt = invoice.paidAt ?? ledgerDate(job.updatedAt);
  // A generated income entry uses the job ID in the separate ledger table.
  books.save(db, {
    id: job.id,
    date: ledgerDate(paidAt),
    kind: "income",
    amount: remaining,
    category: "Job invoice",
    jobId: job.id,
    revision: 0,
    createdAt: job.updatedAt,
    updatedAt: job.updatedAt,
  });
  return ok({ ...job, stage: "paid", invoice: { ...invoice, paidAt } });
}

export function createJob(
  kernel: Kernel,
  context: CommandContext,
  command: z.input<typeof CreateJobCommandSchema>,
): Result<Job> {
  const { idempotencyKey, ...fields } = CreateJobCommandSchema.parse(command);
  return create(kernel, context, "business.job.create", jobs, idempotencyKey, (db, meta) => {
    const job = JobSchema.parse({ ...fields, ...meta, timeline: [] });
    const valid = validateJobLinks(db, job);
    if (!valid.ok) return valid;
    const posted = postInvoice(db, job);
    if (!posted.ok) return posted;
    return ok({
      ...posted.value,
      timeline: [
        {
          at: meta.createdAt,
          actor: context.actorId,
          change: `Created in ${stageName(posted.value.stage)}`,
        },
      ],
    });
  });
}

const stageName = (stage: Job["stage"]) => stage[0]?.toUpperCase() + stage.slice(1);
type JobMutation = Mutation & { jobId: string };

function changeJob(
  kernel: Kernel,
  context: CommandContext,
  scope: string,
  command: JobMutation,
  edit: (current: Job) => Result<{ job: Job; change: string }>,
): Result<Job> {
  return mutate(kernel, context, scope, jobs, command.jobId, command, (db, current, revision) => {
    const edited = edit(current);
    if (!edited.ok) return edited;
    const at = now(kernel);
    const next = { ...edited.value.job, revision, updatedAt: at };
    const valid = validateJobLinks(db, next, current);
    if (!valid.ok) return valid;
    const posted = postInvoice(db, next);
    if (!posted.ok) return posted;
    const receipts = next.invoice?.receipts ?? [];
    if (receipts.length > (current.invoice?.receipts?.length ?? 0)) {
      const receipt = receipts.at(-1);
      if (!receipt || getBooksEntry(db, receipt.id)) return refused("Invalid receipt.");
      books.save(db, {
        id: receipt.id,
        jobId: next.id,
        date: receipt.date,
        amount: receipt.amount,
        kind: "income",
        category: "Job part payment",
        note: receipt.method,
        revision: 0,
        createdAt: at,
        updatedAt: at,
      });
    }
    const { stage } = posted.value;
    const change =
      stage === current.stage
        ? edited.value.change
        : `${edited.value.change}. Moved to ${stageName(stage)}`;
    const value = {
      ...posted.value,
      timeline: [...current.timeline, { at, actor: context.actorId, change }],
    };
    jobs.save(db, value);
    return ok(value);
  });
}

export function updateJob(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof UpdateJobCommandSchema>,
): Result<Job> {
  const labels = {
    title: "title",
    trade: "trade",
    customerId: "customer",
    source: "enquiry source",
    description: "description",
    photoLinks: "photos",
    tradespersonIds: "tradespeople",
    visits: "visits",
    agreement: "agreement terms",
    quote: "quote",
    invoice: "invoice",
    costs: "costs",
    todoIds: "linked to-dos",
    threadIds: "linked conversations",
  } satisfies Record<keyof typeof command.patch, string>;
  return changeJob(kernel, context, "business.job.update", command, (job) => {
    const patch = Object.fromEntries(
      Object.entries(command.patch).filter(([, value]) => value !== undefined),
    );
    const next = JobSchema.parse({ ...job, ...patch });
    if (job.invoice?.receipts?.length || job.invoice?.paidAt) {
      if (
        !next.invoice ||
        next.invoice.number !== job.invoice.number ||
        next.invoice.amount !== job.invoice.amount
      )
        return refused("The invoice number and total are locked after a payment.");
      next.invoice.receipts = job.invoice.receipts;
    }
    const fields = (Object.keys(labels) as (keyof typeof labels)[])
      .filter((key) => JSON.stringify(next[key]) !== JSON.stringify(job[key]))
      .map((key) => labels[key]);
    const paid = next.invoice?.paidAt && !job.invoice?.paidAt;
    const changes = [fields.length ? `Updated ${fields.join(", ")}` : "Job details saved"];
    if (paid) changes.push("Payment recorded");
    return ok({ job: next, change: changes.join(". ") });
  });
}

export function moveJob(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof MoveJobCommandSchema>,
): Result<Job> {
  return changeJob(kernel, context, "business.job.move", command, (job) =>
    ok({
      job: { ...job, stage: command.stage },
      change: job.stage === command.stage ? `Kept in ${stageName(command.stage)}` : "Stage updated",
    }),
  );
}

export function recordPayment(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof RecordPaymentCommandSchema>,
): Result<Job> {
  return changeJob(kernel, context, "business.job.record_payment", command, (job) => {
    if (!job.invoice) return refused("Add an invoice before recording a payment.");
    if (job.invoice.paidAt) return refused("This invoice is settled.");
    const remaining = invoiceBalance(job.invoice);
    if (command.amount !== undefined) {
      if (command.amount <= 0 || command.amount > remaining)
        return refused("Enter a payment within the outstanding balance.");
      if (command.amount < remaining) {
        const previous = job.invoice.receipts ?? [];
        if (previous.length >= 200) return refused("Too many part payments.");
        const receipt = {
          id: kernel.ids.nextId(),
          date: ledgerDate(command.paidAt ?? now(kernel)),
          method: command.method,
          amount: command.amount,
        };
        return ok({
          job: { ...job, invoice: { ...job.invoice, receipts: [...previous, receipt] } },
          change: "Part payment recorded",
        });
      }
    }
    const invoice = {
      ...job.invoice,
      paidAt: command.paidAt ?? job.invoice.paidAt ?? now(kernel),
      ...(command.method === undefined ? {} : { method: command.method }),
    };
    return ok({ job: { ...job, stage: "paid", invoice }, change: "Payment recorded" });
  });
}

export function deleteJob(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof DeleteJobCommandSchema>,
): Result<{ id: string }> {
  return mutate(kernel, context, "business.job.delete", jobs, command.jobId, command, (db, job) => {
    if (job.invoice?.paidAt || job.invoice?.receipts?.length)
      return refused("The books retain jobs with received payments.");
    jobs.delete(db, job.id);
    return ok({ id: job.id });
  });
}

export function addBooksEntry(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof AddBooksEntryCommandSchema>,
): Result<BooksEntry> {
  const { idempotencyKey, ...fields } = command;
  return create(kernel, context, "business.books.add", books, idempotencyKey, (db, meta) => {
    if (fields.jobId && !getJob(db, fields.jobId)) return missing("Job", fields.jobId);
    if (fields.jobId && fields.kind === "income")
      return refused("Record payment on the job invoice to add its income.");
    if (fields.attachmentId && !getAttachment(db, fields.attachmentId))
      return missing("Attachment", fields.attachmentId);
    return ok({ ...fields, ...meta });
  });
}

export function deleteBooksEntry(
  kernel: Kernel,
  context: CommandContext,
  command: z.infer<typeof DeleteBooksEntryCommandSchema>,
): Result<{ id: string }> {
  return mutate(
    kernel,
    context,
    "business.books.delete",
    books,
    command.entryId,
    command,
    (db, current) => {
      if (current.kind === "income" && current.jobId)
        return refused("The books retain income recorded against a paid invoice.");
      books.delete(db, current.id);
      return ok({ id: current.id });
    },
  );
}

export function listBooksEntries(db: NoctisDatabase, { from, to }: BooksRange = {}): BooksEntry[] {
  return (
    db
      .prepare(
        `SELECT data_json FROM books_entries
    WHERE json_extract(data_json, '$.date') BETWEEN ? AND ?
    ORDER BY json_extract(data_json, '$.date') DESC, id DESC`,
      )
      .all(from ?? "0000-01-01", to ?? "9999-12-31") as Row[]
  ).map((row) => BooksEntrySchema.parse(JSON.parse(row.data_json)));
}

export function summariseEntries(entries: readonly BooksEntry[]): BooksSummary {
  const total = { income: 0, expenses: 0, tradePayments: 0, profit: 0 };
  for (const entry of entries) {
    if (entry.kind === "income") total.income += entry.amount;
    else if (entry.kind === "expense") total.expenses += entry.amount;
    else total.tradePayments += entry.amount;
  }
  total.profit = total.income - total.expenses - total.tradePayments;
  return total;
}

export function booksSummary(db: NoctisDatabase, range: BooksRange): BooksSummary {
  return summariseEntries(listBooksEntries(db, range));
}

export { taxYearOf } from "@noctis/contracts";

function csvField(field: string): string {
  const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(field) ? `'${field}` : field;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function booksCsv(entries: readonly BooksEntry[]): string {
  return [
    "date,kind,amount_pence,category,job_id,note,attachment_id",
    ...entries.map((entry) =>
      [
        entry.date,
        entry.kind,
        String(entry.amount),
        entry.category,
        entry.jobId ?? "",
        entry.note ?? "",
        entry.attachmentId ?? "",
      ]
        .map(csvField)
        .join(","),
    ),
    "",
  ].join("\r\n");
}
