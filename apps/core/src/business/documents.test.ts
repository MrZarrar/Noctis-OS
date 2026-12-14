import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Customer, Job } from "@noctis/contracts";
import { describe, expect, it } from "vitest";

import { loadBusiness } from "./config.js";
import { documentHtml, formatPounds, renderPdf } from "./documents.js";

function business(template?: string) {
  const dir = mkdtempSync(join(tmpdir(), "noctis-docs-"));
  writeFileSync(join(dir, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  if (template !== undefined) {
    mkdirSync(join(dir, "templates"));
    writeFileSync(join(dir, "templates", "quote.html"), template);
  }
  writeFileSync(
    join(dir, "business.json"),
    JSON.stringify({
      name: "Example Joinery",
      vaultTag: "example-joinery",
      brand: {
        colors: { background: "#101820", surface: "#1b2633", text: "#f4efe6", accent: "#b08d57" },
        logo: "logo.svg",
      },
    }),
  );
  const loaded = loadBusiness({ NOCTIS_BUSINESS_DIR: dir });
  if (loaded === undefined) throw new Error("no business");
  return loaded;
}

const AT = "2026-12-10T12:00:00.000Z";
const job = {
  id: "0199a000-0000-7000-8000-0000000000f1",
  revision: 0,
  createdAt: AT,
  updatedAt: AT,
  customerId: "0199a000-0000-7000-8000-0000000000f2",
  trade: "Joinery",
  title: "Oak door <fit>",
  stage: "quoted",
  visits: [],
  tradespersonIds: [],
  costs: [],
  todoIds: [],
  timeline: [],
  quote: {
    lines: [
      { description: "Door & frame", amount: 123_450 },
      { description: "Labour", amount: 50_000 },
    ],
    total: 173_450,
    validUntil: "2027-01-10",
  },
  invoice: { number: "INV-0001", amount: 173_450, issuedAt: "2026-12-20", dueAt: "2027-01-03" },
} as unknown as Job;
const customer = {
  id: "0199a000-0000-7000-8000-0000000000f2",
  revision: 0,
  createdAt: AT,
  updatedAt: AT,
  name: "Ada <script>",
  address: "1 Oak Lane",
  postcode: "AB1 2CD",
} as unknown as Customer;

describe("documents", () => {
  it("formats pence as pounds", () => {
    expect(formatPounds(173_450)).toBe("£1,734.50");
    expect(formatPounds(5)).toBe("£0.05");
  });

  it("builds a quote from the built-in template, escaping every value", () => {
    const html = documentHtml(business(), "quote", job, customer);
    expect(html).toContain("Example Joinery");
    expect(html).toContain("Door &amp; frame");
    expect(html).toContain("£1,734.50");
    expect(html).toContain("Ada &lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).toContain("2027-01-10");
  });

  it("builds an invoice with its number and due date", () => {
    const html = documentHtml(business(), "invoice", job, customer);
    expect(html).toContain("INV-0001");
    expect(html).toContain("2027-01-03");
  });

  it("uses the business's own template when it has one", () => {
    const html = documentHtml(
      business("<h1>{{businessName}}</h1><p>{{total}}</p>{{lines}}"),
      "quote",
      job,
      customer,
    );
    expect(html.startsWith("<h1>Example Joinery</h1><p>£1,734.50</p>")).toBe(true);
  });

  it("refuses a quote for a job without one", () => {
    expect(() => documentHtml(business(), "quote", { ...job, quote: null }, customer)).toThrow();
    expect(() =>
      documentHtml(business(), "invoice", { ...job, invoice: null }, customer),
    ).toThrow();
  });
});

const edge = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].some((path) => existsSync(path));

it.skipIf(!edge)(
  "renders a quote to a PDF through Edge",
  async () => {
    const pdf = await renderPdf(documentHtml(business(), "quote", job, customer));
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  },
  30_000,
);

it("drafts the customer agreement with escaped terms, without disclosing costs", () => {
  const html = documentHtml(
    business(),
    "contract",
    {
      ...job,
      agreement: "Two visits <check>",
      costs: [{ kind: "trade", amount: 500, note: "Private rate" }],
    },
    customer,
  );
  expect(html).toContain("Draft");
  expect(html).toContain("Two visits &lt;check&gt;");
  expect(html).toContain("Door &amp; frame");
  expect(html).not.toContain("Private rate");
  expect(() => documentHtml(business(), "contract", { ...job, quote: null }, customer)).toThrow(
    /quote/i,
  );
});
it("does not print the full quote lines against a different invoice amount", () => {
  expect(
    documentHtml(
      business(),
      "invoice",
      { ...job, invoice: { number: "D1", issuedAt: "2026-12-01", amount: 5000 } },
      customer,
    ),
  ).not.toContain("Door &amp; frame");
});

it("labels pre-registration paperwork and shows actual registered details only once provided", () => {
  const b = business();
  b.config.company = { status: "pending" };
  expect(documentHtml(b, "invoice", job, customer)).toContain("Registration pending");
  b.config.company = {
    status: "registered",
    legalName: "Example Ltd",
    number: "12345678",
    office: "1 Lane",
    jurisdiction: "England and Wales",
  };
  const html = documentHtml(b, "invoice", job, customer);
  expect(html).toContain("12345678");
  expect(html).toContain("1 Lane");
});

it("limits the draft work order to one subcontractor's agreed costs", () => {
  const builder = { id: job.id, name: "Builder & Son" };
  const order = {
    ...job,
    agreement: "Private terms",
    costs: [
      { kind: "trade" as const, tradespersonId: builder.id, amount: 45000, note: "Internal" },
      { kind: "trade" as const, tradespersonId: customer.id, amount: 60000 },
    ],
  };
  const html = documentHtml(business(), "work-order", order, customer, builder);
  expect(html).toContain("Builder &amp; Son");
  expect(html).toContain("450.00");
  for (const hidden of ["1,734.50", "600.00", "Ada", "Private terms", "Internal", "1 Oak Lane"])
    expect(html).not.toContain(hidden);
  expect(() => documentHtml(business(), "work-order", job, customer, builder)).toThrow(/cost/i);
});
