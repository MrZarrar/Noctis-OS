import { UpdateJobCommandSchema } from "@noctis/contracts";
import { expect, it } from "vitest";
import { searchSetup } from "../vault/search-fixture.js";
import {
  addBooksEntry,
  booksCsv,
  booksSummary,
  createCustomer,
  createJob,
  createTradesperson,
  deleteBooksEntry,
  deleteCustomer,
  getJob,
  listBooksEntries,
  moveJob,
  recordPayment,
  taxYearOf,
  updateJob,
} from "./jobs.js";

const actor = {
  correlationId: "01941f29-7c00-7000-8000-0000000000ff",
  actorType: "user",
  actorId: "owner",
} as const;
const invoice = { number: "INV-01", amount: 42000, issuedAt: "2026-12-01" };

function setup() {
  const { kernel } = searchSetup([]);
  const customer = createCustomer(kernel, actor, {
    idempotencyKey: "customer",
    name: "Sam Example",
  });
  if (!customer.ok) throw new Error("Could not add customer");
  const job = createJob(kernel, actor, {
    idempotencyKey: "job",
    customerId: customer.value.id,
    title: "Fit oak door",
    trade: "Joinery",
    source: "referral",
    invoice,
  });
  if (!job.ok) throw new Error("Could not add job");
  return { kernel, customer: customer.value, job: job.value };
}

it.each(["move", "invoice"])(
  "posts one income entry when paid by %s and records the stage change",
  (via) => {
    const { kernel, job } = setup();
    const jobId = job.id;
    const move = { idempotencyKey: "pay", expectedRevision: 0, jobId, stage: "paid" } as const;
    const paid =
      via === "move"
        ? moveJob(kernel, actor, move)
        : updateJob(kernel, actor, {
            idempotencyKey: "record-payment",
            expectedRevision: 0,
            jobId,
            patch: { invoice: { ...invoice, paidAt: "2026-12-08", method: "Bank transfer" } },
          });
    expect(paid).toMatchObject({ ok: true, value: { stage: "paid", revision: 1 } });
    expect(moveJob(kernel, actor, { ...move, idempotencyKey: "stale" })).toMatchObject({
      ok: false,
      conflict: { kind: "revision_conflict" },
    });
    moveJob(kernel, actor, { ...move, idempotencyKey: "retry-new-key", expectedRevision: 1 });
    const last = getJob(kernel.db, jobId)?.timeline.at(-1);
    expect(last?.actor).toBe("owner");
    expect(last?.change).toContain("Paid");
    expect(listBooksEntries(kernel.db)).toEqual([
      expect.objectContaining({ kind: "income", jobId, amount: 42000 }),
    ]);
    expect(booksSummary(kernel.db, {})).toEqual({
      income: 42000,
      expenses: 0,
      tradePayments: 0,
      profit: 42000,
    });
  },
);

it("requires explicit confirmation to remove a referenced customer and retains the job", () => {
  const { kernel, job, customer } = setup();
  const command = { idempotencyKey: "remove", expectedRevision: 0, customerId: customer.id };
  expect(deleteCustomer(kernel, actor, command)).toMatchObject({ ok: false });
  expect(deleteCustomer(kernel, actor, { ...command, detachJobs: true })).toMatchObject({
    ok: true,
  });
  expect(getJob(kernel.db, job.id)).toMatchObject({ customerId: null, revision: 1 });
});

it("keeps visits and tradespeople when a job patch only changes the title", () => {
  const { kernel, job } = setup();
  const made = createTradesperson(kernel, actor, {
    idempotencyKey: "trade",
    name: "Pat Example",
    trades: ["Joinery"],
  });
  if (!made.ok) throw new Error("Could not add tradesperson");
  const tradespersonIds = [made.value.id];
  const visits = [{ at: "2026-12-09T09:00:00Z", tradespersonIds }];
  expect(
    updateJob(kernel, actor, {
      idempotencyKey: "visits",
      expectedRevision: 0,
      jobId: job.id,
      patch: { tradespersonIds, visits },
    }).ok,
  ).toBe(true);
  const patch = UpdateJobCommandSchema.parse({
    idempotencyKey: "title",
    expectedRevision: 1,
    jobId: job.id,
    patch: { title: "Fit oak doors" },
  });
  expect(updateJob(kernel, actor, patch)).toMatchObject({
    ok: true,
    value: { tradespersonIds, visits, title: "Fit oak doors" },
  });
  expect(getJob(kernel.db, job.id)?.timeline.at(-1)?.change).toBe("Updated title");
});

it("requires an invoice for Paid and preserves the resulting income entry", () => {
  const { kernel, job } = setup();
  expect(
    updateJob(kernel, actor, {
      idempotencyKey: "remove-invoice",
      expectedRevision: 0,
      jobId: job.id,
      patch: { invoice: null },
    }).ok,
  ).toBe(true);
  const pay = { idempotencyKey: "pay", expectedRevision: 1, jobId: job.id, stage: "paid" } as const;
  expect(moveJob(kernel, actor, pay)).toMatchObject({
    ok: false,
    conflict: { kind: "unavailable" },
  });
  expect(listBooksEntries(kernel.db)).toEqual([]);
  expect(
    updateJob(kernel, actor, {
      idempotencyKey: "add-invoice",
      expectedRevision: 1,
      jobId: job.id,
      patch: { invoice },
    }).ok,
  ).toBe(true);
  expect(moveJob(kernel, actor, { ...pay, expectedRevision: 2 }).ok).toBe(true);
  expect(
    deleteBooksEntry(kernel, actor, {
      idempotencyKey: "delete-income",
      expectedRevision: 0,
      entryId: job.id,
    }),
  ).toMatchObject({ ok: false, conflict: { kind: "unavailable" } });
  expect(booksSummary(kernel.db, {}).income).toBe(42000);
});

it("uses inclusive UK tax year dates and treats trade payments as outgoings", () => {
  const { kernel } = setup();
  expect(taxYearOf("2026-04-05")).toEqual({ from: "2025-04-06", to: "2026-04-05" });
  expect(taxYearOf("2026-04-06")).toEqual({ from: "2026-04-06", to: "2027-04-05" });
  for (const [kind, date, amount] of [
    ["income", "2026-04-05", 1000],
    ["income", "2026-04-06", 5000],
    ["expense", "2026-06-01", 1000],
    ["trade_payment", "2027-04-05", 1500],
  ] as const) {
    expect(
      addBooksEntry(kernel, actor, {
        idempotencyKey: date,
        kind,
        date,
        amount,
        category: "Joinery",
      }).ok,
    ).toBe(true);
  }
  expect(booksSummary(kernel.db, taxYearOf("2026-06-01"))).toEqual({
    income: 5000,
    expenses: 1000,
    tradePayments: 1500,
    profit: 2500,
  });
});

it("escapes CSV delimiters and neutralises spreadsheet formulas", () => {
  const { kernel } = setup();
  addBooksEntry(kernel, actor, {
    idempotencyKey: "expense",
    kind: "expense",
    date: "2026-12-01",
    amount: 1299,
    category: "Timber, fixings",
    note: '=HYPERLINK("example")',
  });
  expect(booksCsv(listBooksEntries(kernel.db))).toContain(
    '1299,"Timber, fixings",,"\'=HYPERLINK(""example"")",',
  );
});

it("posts a deposit once, protects it and records only the balance on settlement", () => {
  const { kernel, job } = setup();
  const command = {
    jobId: job.id,
    expectedRevision: 0,
    idempotencyKey: "first",
    amount: 12000,
    paidAt: "2026-12-02",
  };
  const first = recordPayment(kernel, actor, command);
  expect(first).toMatchObject({
    ok: true,
    value: { stage: "enquiry", invoice: { receipts: [{ amount: 12000 }] } },
  });
  recordPayment(kernel, actor, command);
  expect(booksSummary(kernel.db, {}).income).toBe(12000);
  expect(
    updateJob(kernel, actor, {
      ...command,
      expectedRevision: 1,
      idempotencyKey: "erase",
      patch: { invoice: null },
    }).ok,
  ).toBe(false);
  expect(
    recordPayment(kernel, actor, {
      ...command,
      expectedRevision: 1,
      idempotencyKey: "excess",
      amount: 31000,
    }).ok,
  ).toBe(false);
  const receipt = listBooksEntries(kernel.db, {})[0];
  if (!receipt) throw new Error("No receipt");
  expect(
    deleteBooksEntry(kernel, actor, {
      entryId: receipt.id,
      expectedRevision: 0,
      idempotencyKey: "erase-deposit",
    }).ok,
  ).toBe(false);
  expect(
    recordPayment(kernel, actor, {
      jobId: job.id,
      expectedRevision: 1,
      idempotencyKey: "balance",
      paidAt: "2026-12-10",
    }),
  ).toMatchObject({ ok: true, value: { stage: "paid" } });
  expect(listBooksEntries(kernel.db, {}).map((e) => e.amount)).toEqual([30000, 12000]);
  expect(booksSummary(kernel.db, {}).income).toBe(42000);
});
it("refuses a second job with the same invoice number", () => {
  const { kernel, customer } = setup();
  expect(
    createJob(kernel, actor, {
      idempotencyKey: "duplicate",
      customerId: customer.id,
      trade: "Joinery",
      title: "Door",
      source: "phone",
      invoice,
    }).ok,
  ).toBe(false);
});
