import {
  BooksEntrySchema,
  BooksSummarySchema,
  ConversationSummarySchema,
  CustomerSchema,
  JobSchema,
  ReminderSchema,
  TradespersonSchema,
  businessDate,
  taxYearOf,
  type BooksRange,
  type JobStage,
} from "@noctis/contracts";
import { useEffect, useState } from "react";
import { z } from "zod";
import type { CoreResponse, CoreTransport } from "../transport/CoreTransport.js";

export const stages = {
  enquiry: "Enquiry",
  quoted: "Quoted",
  booked: "Booked",
  done: "Done",
  paid: "Paid",
  lost: "Lost",
} satisfies Record<JobStage, string>;
export const sources = {
  website: "Website",
  mybuilder: "MyBuilder",
  phone: "Phone",
  whatsapp: "WhatsApp",
  referral: "Referral",
  other: "Other",
} as const;

export const pounds = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
export const money = (amount: number) => pounds.format(amount / 100);
const shortDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Europe/London",
});
const timedDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
export const displayDate = (date: string) => shortDate.format(new Date(date));
export const displayTime = (date: string) => timedDate.format(new Date(date));

export function poundsToPence(value: string): number {
  const input = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(input))
    throw new Error("Enter an amount in pounds with up to two decimal places.");
  const [whole, decimals = ""] = input.split(".");
  const pence = Number(whole) * 100 + Number(decimals.padEnd(2, "0"));
  if (!Number.isSafeInteger(pence)) throw new Error("The amount is too large.");
  return pence;
}

export function bookPeriods(date = new Date()) {
  const today = businessDate(date);
  return { month: { from: `${today.slice(0, 7)}-01`, to: today }, taxYear: taxYearOf(today) };
}

const ApiErrorSchema = z.object({
  message: z.string().optional(),
  details: z
    .object({
      reason: z.string().optional(),
      issues: z.array(z.object({ message: z.string() })).optional(),
    })
    .optional(),
});

function bodyOf(response: CoreResponse): unknown {
  if (response.status < 200 || response.status >= 300) {
    const parsed = ApiErrorSchema.safeParse(response.body);
    const error = parsed.success ? parsed.data : undefined;
    throw new Error(
      error?.details?.reason ??
        error?.details?.issues?.[0]?.message ??
        error?.message ??
        "The core could not complete this request.",
    );
  }
  return response.body;
}

export async function readBusiness<S extends z.ZodType>(
  transport: CoreTransport,
  path: string,
  schema: S,
): Promise<z.output<S>> {
  return schema.parse(bodyOf(await transport.request("GET", path)));
}

export async function businessCommand<S extends z.ZodType>(
  transport: CoreTransport,
  name: string,
  command: object,
  result: S,
) {
  return result.parse(
    bodyOf(await transport.request("POST", `/commands/business.${name}`, command)),
  );
}

export async function loadJobs(transport: CoreTransport) {
  const [{ jobs }, { customers }, { tradespeople }, { reminders }, { conversations }] =
    await Promise.all([
      readBusiness(transport, "/business/jobs", z.object({ jobs: z.array(JobSchema) })),
      readBusiness(
        transport,
        "/business/customers",
        z.object({ customers: z.array(CustomerSchema) }),
      ),
      readBusiness(
        transport,
        "/business/tradespeople",
        z.object({ tradespeople: z.array(TradespersonSchema) }),
      ),
      readBusiness(
        transport,
        "/reminders?scope=business&limit=200",
        z.object({ reminders: z.array(ReminderSchema) }),
      ),
      readBusiness(
        transport,
        "/conversations?identityId=vesper&scope=business",
        z.object({ conversations: z.array(ConversationSummarySchema) }),
      ),
    ]);
  return {
    jobs,
    customers,
    tradespeople,
    todos: reminders.filter((reminder) => reminder.trigger === null),
    conversations,
  };
}

export type JobsData = Awaited<ReturnType<typeof loadJobs>>;

const ledgerSchema = z.object({ entries: z.array(BooksEntrySchema), summary: BooksSummarySchema });

function booksPath(csv: boolean, { from, to }: BooksRange): string {
  const query = new URLSearchParams();
  if (from) query.set("from", from);
  if (to) query.set("to", to);
  return `/business/books${csv ? ".csv" : ""}${query.size ? `?${query.toString()}` : ""}`;
}

export function exportBooks(transport: CoreTransport, range: BooksRange) {
  return readBusiness(transport, booksPath(true, range), z.string());
}

export async function loadBooks(transport: CoreTransport) {
  const { month, taxYear } = bookPeriods();
  const [ledger, monthData, yearData, { jobs }] = await Promise.all([
    readBusiness(transport, booksPath(false, {}), ledgerSchema),
    readBusiness(transport, booksPath(false, month), ledgerSchema),
    readBusiness(transport, booksPath(false, taxYear), ledgerSchema),
    readBusiness(transport, "/business/jobs", z.object({ jobs: z.array(JobSchema) })),
  ]);
  return {
    entries: ledger.entries,
    month: { range: month, summary: monthData.summary },
    taxYear: { range: taxYear, summary: yearData.summary },
    jobs,
  };
}

export function useBusinessRecords<T>(
  transport: CoreTransport | undefined,
  load: (transport: CoreTransport) => Promise<T>,
  version: number,
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [request, setRequest] = useState(0);
  const refresh = () => setRequest((value) => value + 1);
  useEffect(() => {
    if (!transport) return;
    let active = true;
    void load(transport)
      .then((value) => {
        if (!active) return;
        setData(value);
        setError(undefined);
      })
      .catch((problem: unknown) => {
        if (active)
          setError(problem instanceof Error ? problem.message : "The records could not be loaded.");
      });
    return () => {
      active = false;
    };
  }, [transport, load, version, request]);
  return {
    data,
    error: transport ? error : "Connect to the core to load business records.",
    refresh,
  };
}
