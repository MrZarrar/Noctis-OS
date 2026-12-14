import { z } from "zod";
import {
  IdempotencyKeySchema,
  RevisionSchema,
  UtcTimestampSchema,
  UuidSchema,
} from "./primitives.js";

const name = z.string().trim().min(1).max(200);
const note = z.string().trim().max(20_000);
const ids = z.array(UuidSchema).max(200);
export const BusinessDateSchema = z.iso.date();
export const PenceSchema = z.int().nonnegative();
export const JobStageSchema = z.enum(["enquiry", "quoted", "booked", "done", "paid", "lost"]);
export const JobSourceSchema = z.enum([
  "website",
  "mybuilder",
  "phone",
  "whatsapp",
  "referral",
  "other",
]);
export const BooksKindSchema = z.enum(["income", "expense", "trade_payment"]);

const record = {
  id: UuidSchema,
  revision: RevisionSchema,
  createdAt: UtcTimestampSchema,
  updatedAt: UtcTimestampSchema,
};
const customer = {
  name,
  phone: z.string().trim().min(1).max(100).optional(),
  email: z.email().max(254).optional(),
  address: z.string().trim().max(1000).optional(),
  postcode: z.string().trim().max(20).optional(),
  source: JobSourceSchema.optional(),
  notes: note.optional(),
};
const tradesperson = {
  name,
  trades: z.array(name).min(1).max(50),
  phone: customer.phone,
  certificateNumbers: z
    .array(z.object({ scheme: name, number: name }).strict())
    .max(100)
    .default([]),
  insuranceExpiry: BusinessDateSchema.optional(),
  rateNotes: note.optional(),
};
export const JobQuoteSchema = z
  .object({
    lines: z
      .array(z.object({ description: name, amount: PenceSchema }).strict())
      .min(1)
      .max(200),
    total: PenceSchema,
    validUntil: BusinessDateSchema.optional(),
    sentAt: UtcTimestampSchema.optional(),
    acceptedAt: UtcTimestampSchema.optional(),
  })
  .strict()
  .refine(({ lines, total }) => lines.reduce((sum, line) => sum + line.amount, 0) === total, {
    message: "Quote total must match the line amounts",
    path: ["total"],
  });

const dateOrTimestamp = z.union([BusinessDateSchema, UtcTimestampSchema]);
export const JobInvoiceSchema = z
  .object({
    number: name,
    amount: PenceSchema,
    issuedAt: dateOrTimestamp,
    dueAt: dateOrTimestamp.optional(),
    paidAt: dateOrTimestamp.optional(),
    method: name.optional(),
  })
  .strict();

const job = {
  customerId: UuidSchema.nullable(),
  trade: name,
  title: name,
  description: note.optional(),
  photoLinks: z
    .array(z.url({ protocol: /^https?$/ }).max(2048))
    .max(50)
    .default([]),
  source: JobSourceSchema,
  tradespersonIds: ids.default([]),
  visits: z
    .array(
      z.object({ at: UtcTimestampSchema, tradespersonIds: ids, note: note.optional() }).strict(),
    )
    .max(200)
    .default([]),
  agreement: note.optional(),
  quote: JobQuoteSchema.nullish(),
  invoice: JobInvoiceSchema.nullish(),
  costs: z
    .array(
      z
        .object({
          kind: z.enum(["trade", "materials"]),
          amount: PenceSchema,
          tradespersonId: UuidSchema.optional(),
          note: note.optional(),
        })
        .strict(),
    )
    .max(500)
    .default([]),
  todoIds: ids.default([]),
  threadIds: ids.default([]),
};
const books = {
  date: BusinessDateSchema,
  kind: BooksKindSchema,
  amount: PenceSchema,
  category: name,
  jobId: UuidSchema.optional(),
  note: note.optional(),
  attachmentId: UuidSchema.optional(),
};
export const CustomerSchema = z.object({ ...record, ...customer }).strict();
export const TradespersonSchema = z.object({ ...record, ...tradesperson }).strict();
export const JobSchema = z
  .object({
    ...record,
    ...job,
    invoice: JobInvoiceSchema.extend({
      receipts: z
        .array(
          z
            .object({
              id: UuidSchema,
              amount: PenceSchema.positive(),
              date: BusinessDateSchema,
              method: name.optional(),
            })
            .strict(),
        )
        .max(200)
        .optional(),
    }).nullish(),
    stage: JobStageSchema,
    timeline: z.array(z.object({ at: UtcTimestampSchema, actor: name, change: note }).strict()),
  })
  .strict();
export const BooksEntrySchema = z.object({ ...record, ...books }).strict();
export const BooksRangeSchema = z
  .object({ from: BusinessDateSchema.optional(), to: BusinessDateSchema.optional() })
  .refine(({ from, to }) => !from || !to || from <= to, "From date must be on or before to date");
export const BooksSummarySchema = z.object({
  income: PenceSchema,
  expenses: PenceSchema,
  tradePayments: PenceSchema,
  profit: z.int(),
});

const command = { idempotencyKey: IdempotencyKeySchema };
const revision = { ...command, expectedRevision: RevisionSchema };
const customerMutation = { ...revision, customerId: UuidSchema };
const tradeMutation = { ...revision, tradespersonId: UuidSchema };
const jobMutation = { ...revision, jobId: UuidSchema };

export const CreateCustomerCommandSchema = z.object({ ...command, ...customer }).strict();
export const UpdateCustomerCommandSchema = z
  .object({
    ...customerMutation,
    patch: z
      .object({
        name: customer.name.optional(),
        phone: customer.phone.nullable(),
        email: customer.email.nullable(),
        address: customer.address.nullable(),
        postcode: customer.postcode.nullable(),
        source: customer.source.nullable(),
        notes: customer.notes.nullable(),
      })
      .strict(),
  })
  .strict();
export const DeleteCustomerCommandSchema = z
  .object({ ...customerMutation, detachJobs: z.boolean().optional() })
  .strict();
export const CreateTradespersonCommandSchema = z.object({ ...command, ...tradesperson }).strict();
export const UpdateTradespersonCommandSchema = z
  .object({
    ...tradeMutation,
    patch: z
      .object({
        ...tradesperson,
        certificateNumbers: tradesperson.certificateNumbers.removeDefault(),
        phone: tradesperson.phone.nullable(),
        insuranceExpiry: tradesperson.insuranceExpiry.nullable(),
        rateNotes: tradesperson.rateNotes.nullable(),
      })
      .partial()
      .strict(),
  })
  .strict();
export const DeleteTradespersonCommandSchema = z.object(tradeMutation).strict();
export const CreateJobCommandSchema = z
  .object({ ...command, ...job, customerId: UuidSchema, stage: JobStageSchema.default("enquiry") })
  .strict();
export const UpdateJobCommandSchema = z
  .object({
    ...jobMutation,
    patch: z
      .object({
        ...job,
        photoLinks: job.photoLinks.removeDefault(),
        tradespersonIds: ids,
        visits: job.visits.removeDefault(),
        costs: job.costs.removeDefault(),
        todoIds: ids,
        threadIds: ids,
      })
      .partial()
      .strict(),
  })
  .strict();
export const MoveJobCommandSchema = z.object({ ...jobMutation, stage: JobStageSchema }).strict();
export const DeleteJobCommandSchema = z.object(jobMutation).strict();
export const AddBooksEntryCommandSchema = z.object({ ...command, ...books }).strict();
export const DeleteBooksEntryCommandSchema = z
  .object({ ...revision, entryId: UuidSchema })
  .strict();
export const RecordPaymentCommandSchema = z
  .object({
    ...jobMutation,
    amount: PenceSchema.positive().optional(),
    paidAt: dateOrTimestamp.optional(),
    method: name.optional(),
  })
  .strict();

export type Customer = z.infer<typeof CustomerSchema>;
export type Tradesperson = z.infer<typeof TradespersonSchema>;
export type Job = z.infer<typeof JobSchema>;
export function invoiceBalance(invoice: NonNullable<Job["invoice"]>) {
  return invoice.paidAt
    ? 0
    : invoice.amount - (invoice.receipts ?? []).reduce((sum, r) => sum + r.amount, 0);
}
export type JobStage = z.infer<typeof JobStageSchema>;
export type BooksEntry = z.infer<typeof BooksEntrySchema>;
export type BooksRange = z.infer<typeof BooksRangeSchema>;
export type BooksPeriod = { from: string; to: string };
export type BooksSummary = z.infer<typeof BooksSummarySchema>;

export function businessDate(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  return ["year", "month", "day"]
    .map((unit) => parts.find(({ type }) => type === unit)?.value)
    .join("-");
}

export function taxYearOf(date: string | Date): BooksPeriod {
  const day = typeof date === "string" && !date.includes("T") ? date : businessDate(new Date(date));
  const year = Number(day.slice(0, 4)) - (day.slice(5) < "04-06" ? 1 : 0);
  return { from: `${String(year)}-04-06`, to: `${String(year + 1)}-04-05` };
}
