import { readFileSync, realpathSync } from "node:fs";
import { extname, join } from "node:path";

import { invoiceBalance, type Customer, type Job } from "@noctis/contracts";

import { isInsideRoot } from "../vault/root.js";
import type { LoadedBusiness } from "./config.js";
import { LOGO_TYPES } from "./config.js";

export type DocumentKind = "quote" | "invoice" | "contract" | "work-order";

export class DocumentUnavailable extends Error {}

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};
const escape = (value: string): string => value.replace(/[&<>"']/g, (c) => ESCAPES[c] ?? c);
const date = (value: string | undefined): string => (value ?? "").slice(0, 10);

export function formatPounds(pence: number): string {
  return `£${(pence / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The business's own `templates/<kind>.html`, when it has one inside its folder. */
function ownTemplate(business: LoadedBusiness, kind: DocumentKind): string | undefined {
  try {
    const path = realpathSync(join(business.dir, "templates", `${kind}.html`));
    return isInsideRoot(business.dir, path) ? readFileSync(path, "utf8") : undefined;
  } catch {
    return undefined;
  }
}

function logoDataUri(business: LoadedBusiness): string {
  const type = LOGO_TYPES[extname(business.logoPath).toLowerCase()] ?? "image/png";
  return `data:${type};base64,${readFileSync(business.logoPath).toString("base64")}`;
}

const BUILT_IN = `<!doctype html><html><head><meta charset="utf-8"><style>
  @page { size: A4; margin: 18mm; }
  body { font: 11pt/1.5 Georgia, "Times New Roman", serif; color: #1a1a1a; }
  header { display: flex; justify-content: space-between; align-items: center; border-bottom: 2px solid {{accent}}; padding-bottom: 12px; }
  header img { height: 56px; background: {{background}}; padding: 8px; border-radius: 6px; }
  h1 { font-size: 22pt; margin: 24px 0 4px; }
  table { width: 100%; border-collapse: collapse; margin-top: 18px; }
  td, th { padding: 8px 0; border-bottom: 1px solid #ddd; text-align: left; }
  td.amount, th.amount { text-align: right; }
  .total { font-size: 14pt; font-weight: bold; text-align: right; margin-top: 12px; }
  .meta { color: #555; }
</style></head><body>
<header><img src="{{logo}}" alt=""><strong>{{businessName}}</strong></header>
{{company}}
<h1>{{heading}} {{number}}</h1>
<p class="meta">{{date}}{{dueLine}}</p>
<p><strong>{{customerName}}</strong><br>{{customerAddress}}</p>
<p>{{title}}</p>
<table><thead><tr><th>Description</th><th class="amount">Amount</th></tr></thead><tbody>{{lines}}</tbody></table>
<p class="total">Total {{total}}</p>
{{balance}}{{agreement}}</body></html>`;

/**
 * A quote or invoice as HTML, from the business's own template or a plain built-in one.
 * Every value is escaped; only the template itself and the line rows are markup.
 */
export function documentHtml(
  business: LoadedBusiness,
  kind: DocumentKind,
  job: Job,
  customer: Customer | undefined,
  trade?: { id: string; name: string },
): string {
  if (kind === "work-order") {
    if (!trade) throw new DocumentUnavailable("Select a subcontractor.");
    const costs = job.costs.filter((c) => c.kind === "trade" && c.tradespersonId === trade.id);
    if (!costs.length) throw new DocumentUnavailable("Add an agreed cost for this subcontractor.");
    const total = costs.reduce((sum, c) => sum + c.amount, 0);
    const order = {
      ...job,
      title: "Work order " + job.id.slice(-6),
      quote: { lines: [{ description: job.trade, amount: total }], total },
      invoice: null,
      agreement:
        "Confirm the specification, site access, agreed dates and payment arrangements before accepting work.",
    };
    return documentHtml(business, "contract", order, undefined, trade);
  }
  const quote = job.quote ?? undefined;
  const invoice = job.invoice ?? undefined;
  if (kind !== "invoice" && quote === undefined)
    throw new DocumentUnavailable("This job has no quote.");
  if (kind === "invoice" && invoice === undefined)
    throw new DocumentUnavailable("This job has no invoice.");

  const lines = (kind === "invoice" && quote?.total !== invoice?.amount
    ? undefined
    : quote?.lines) ?? [{ description: job.title, amount: invoice?.amount ?? 0 }];
  const total = kind === "invoice" ? (invoice?.amount ?? 0) : (quote?.total ?? 0);
  const company = business.config.company;
  const values: Record<string, string> = {
    company:
      company?.status === "registered"
        ? "<p>" +
          escape(
            [
              company.legalName,
              "Company number " + company.number,
              company.jurisdiction,
              "Registered office " + company.office,
            ].join(" / "),
          ) +
          "</p>"
        : company?.status === "pending"
          ? "<p><strong>Draft / Registration pending</strong></p>"
          : "",
    balance:
      kind === "invoice" && invoice
        ? "<p>Received " +
          formatPounds(invoice.amount - invoiceBalance(invoice)) +
          " / Balance " +
          formatPounds(invoiceBalance(invoice)) +
          "</p>"
        : "",
    businessName: escape(business.config.name),
    logo: logoDataUri(business),
    accent: business.config.brand.colors.accent,
    background: business.config.brand.colors.background,
    heading:
      kind === "contract" && trade
        ? "Draft subcontractor work order"
        : kind === "contract"
          ? "Draft customer agreement"
          : kind === "quote"
            ? "Quote"
            : "Invoice",
    agreement:
      kind === "contract"
        ? `<h2>Scope and terms</h2><div style="white-space:pre-wrap;overflow-wrap:anywhere">${escape(job.agreement || "Add the agreed scope, exclusions, timing, payment schedule and change process.")}</div><p class="meta">Draft for review only. Confirm the contracting parties, terms and cancellation arrangements before signing.</p>`
        : "",
    number: escape(kind === "invoice" ? (invoice?.number ?? "") : ""),
    date: escape(kind === "invoice" ? date(invoice?.issuedAt) : date(job.updatedAt)),
    dueLine: escape(
      kind === "invoice"
        ? invoice?.dueAt === undefined
          ? ""
          : ` · Due ${date(invoice.dueAt)}`
        : quote?.validUntil === undefined
          ? ""
          : ` · Valid until ${quote.validUntil}`,
    ),
    customerName: escape(trade?.name ?? customer?.name ?? ""),
    customerAddress: escape([customer?.address, customer?.postcode].filter(Boolean).join(", ")),
    title: escape(job.title),
    lines: lines
      .map(
        (line) =>
          `<tr><td>${escape(line.description)}</td><td class="amount">${formatPounds(line.amount)}</td></tr>`,
      )
      .join(""),
    total: formatPounds(total),
  };

  return (
    kind === "contract" || company ? BUILT_IN : (ownTemplate(business, kind) ?? BUILT_IN)
  ).replace(/\{\{(\w+)\}\}/g, (match, key: string) => values[key] ?? match);
}

/**
 * HTML to PDF through the Edge that ships with Windows, so no browser is downloaded.
 * ponytail: one browser per document; keep one open if documents are made in bulk.
 */
export async function renderPdf(html: string): Promise<Buffer> {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "msedge", headless: true });
  try {
    const page = await browser.newPage({ javaScriptEnabled: false });
    await page.setContent(html, { waitUntil: "load" });
    return await page.pdf({ format: "A4", printBackground: true });
  } finally {
    await browser.close();
  }
}
