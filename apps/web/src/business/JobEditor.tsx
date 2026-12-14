import { JobSchema, UpdateJobCommandSchema, businessDate, type Job } from "@noctis/contracts";
import { useState, type ReactNode } from "react";
import type { CoreTransport } from "../transport/CoreTransport.js";
import { businessCommand, poundsToPence, sources, type JobsData } from "./records.js";
import { formText, Issue, selectedValues, useBusinessAction } from "./ui.js";

type Row<T> = { key: string; initial?: T };
const makeRows = <T,>(items: T[]): Row<T>[] =>
  items.map((initial) => ({ key: crypto.randomUUID(), initial }));
const optional = (form: FormData, name: string) => formText(form, name) || undefined;
const currencyValue = (pence: number | undefined) =>
  pence === undefined ? "" : (pence / 100).toFixed(2);
const amount = (form: FormData, name: string) => poundsToPence(formText(form, name));
const day = (iso?: string) => iso && (iso.includes("T") ? businessDate(new Date(iso)) : iso);

function localTime(iso?: string): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function time(form: FormData, name: string, previous?: string): string | undefined {
  const value = optional(form, name);
  if (!value) return undefined;
  return value === localTime(previous) ? previous : new Date(value).toISOString();
}

function dateField(form: FormData, name: string, previous?: string) {
  const value = optional(form, name);
  return value === day(previous) ? previous : value;
}

function Rows<T>({
  label,
  rows,
  setRows,
  render,
}: {
  label: string;
  rows: Row<T>[];
  setRows: (rows: Row<T>[]) => void;
  render: (key: string, initial: T | undefined) => ReactNode;
}): JSX.Element {
  return (
    <>
      {rows.map(({ key, initial }, index) => (
        <fieldset key={key} className="business-fields">
          <legend>
            {label} {index + 1}
          </legend>
          <div className="business-form-grid">{render(key, initial)}</div>
          <button
            type="button"
            className="business-button business-quiet"
            onClick={() => setRows(rows.filter((row) => row.key !== key))}
          >
            Remove {label.toLowerCase()} {index + 1}
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        className="business-button"
        onClick={() => setRows([...rows, { key: crypto.randomUUID() }])}
      >
        Add {label.toLowerCase()}
      </button>
    </>
  );
}

export function JobEditor({
  job,
  data,
  transport,
  cancel,
  saved,
}: {
  job: Job;
  data: JobsData;
  transport: CoreTransport;
  cancel: () => void;
  saved: () => void;
}): JSX.Element {
  const [revision] = useState(job.revision);
  const [lines, setLines] = useState(() => makeRows(job.quote?.lines ?? []));
  const [visits, setVisits] = useState(() => makeRows(job.visits));
  const [costs, setCosts] = useState(() => makeRows(job.costs));
  const [invoiceNumber, setInvoiceNumber] = useState(job.invoice?.number ?? "");
  const { run, busy, error } = useBusinessAction();
  const tradeOptions = data.tradespeople.map(({ id, name }) => (
    <option key={id} value={id}>
      {name}
    </option>
  ));
  const paid = Boolean(job.invoice?.paidAt);
  const locked = paid || Boolean(job.invoice?.receipts?.length);
  const todoOptions = data.todos.map(({ id, text }) => ({ id, label: text }));
  const conversationOptions = data.conversations.map(({ id, title }) => ({ id, label: title }));

  return (
    <form
      className="business-form"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void run(async () => {
          const quoteLines = lines.map(({ key }) => ({
            description: formText(form, `line-${key}`),
            amount: amount(form, `amount-${key}`),
          }));
          const { invoice } = job;
          const patch = {
            title: formText(form, "title"),
            trade: formText(form, "trade"),
            source: formText(form, "source"),
            customerId: optional(form, "customer") ?? null,
            description: formText(form, "description"),
            photoLinks: formText(form, "photos")
              .split(/\r?\n/)
              .map((url) => url.trim())
              .filter(Boolean),
            tradespersonIds: selectedValues(form, "tradespeople"),
            todoIds: selectedValues(form, "todos"),
            threadIds: selectedValues(form, "conversations"),
            agreement: formText(form, "agreement"),
            quote: quoteLines.length
              ? {
                  lines: quoteLines,
                  total: quoteLines.reduce((total, line) => total + line.amount, 0),
                  validUntil: optional(form, "validUntil"),
                  sentAt: time(form, "sentAt", job.quote?.sentAt),
                  acceptedAt: time(form, "acceptedAt", job.quote?.acceptedAt),
                }
              : null,
            visits: visits.map(({ key, initial }) => ({
              at: time(form, `visit-${key}`, initial?.at),
              tradespersonIds: selectedValues(form, `trade-${key}`),
              note: optional(form, `note-${key}`),
            })),
            invoice: invoiceNumber.trim()
              ? {
                  number: invoiceNumber,
                  amount: amount(form, "invoiceAmount"),
                  issuedAt: dateField(form, "issuedAt", invoice?.issuedAt),
                  dueAt: dateField(form, "dueAt", invoice?.dueAt),
                  paidAt: dateField(form, "paidAt", invoice?.paidAt),
                  method: optional(form, "method"),
                }
              : null,
            costs: costs.map(({ key }) => ({
              kind: formText(form, `kind-${key}`),
              amount: amount(form, `cost-${key}`),
              tradespersonId: optional(form, `cost-trade-${key}`),
              note: optional(form, `cost-note-${key}`),
            })),
          };
          const command = UpdateJobCommandSchema.parse({
            idempotencyKey: crypto.randomUUID(),
            expectedRevision: revision,
            jobId: job.id,
            patch,
          });
          await businessCommand(transport, "job.update", command, JobSchema);
          saved();
        });
      }}
    >
      <section className="business-detail-section">
        <h3>Job details</h3>
        <div className="business-form-grid">
          <label>
            Job title
            <input name="title" defaultValue={job.title} required maxLength={200} />
          </label>
          <label>
            Trade
            <input name="trade" defaultValue={job.trade} required maxLength={200} />
          </label>
          <label>
            Source
            <select name="source" defaultValue={job.source}>
              {Object.entries(sources).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Customer
            <select
              name="customer"
              defaultValue={job.customerId ?? ""}
              required={job.customerId !== null}
            >
              <option value="" disabled={job.customerId !== null}>
                Customer removed
              </option>
              {data.customers.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="business-full">
            Description
            <textarea
              name="description"
              rows={3}
              maxLength={20000}
              defaultValue={job.description}
            />
          </label>
          <label className="business-full">
            Photo links, one per line
            <textarea name="photos" rows={2} defaultValue={job.photoLinks.join("\n")} />
          </label>
          <label className="business-full">
            Tradespeople
            {tradeOptions.length ? (
              <select name="tradespeople" multiple defaultValue={job.tradespersonIds}>
                {tradeOptions}
              </select>
            ) : (
              <span className="business-muted">No tradespeople available.</span>
            )}
          </label>
        </div>
      </section>
      <section className="business-detail-section">
        <h3>Quote</h3>
        <Rows
          label="Quote line"
          rows={lines}
          setRows={setLines}
          render={(key, line) => (
            <>
              <label>
                Description
                <input
                  name={`line-${key}`}
                  defaultValue={line?.description}
                  maxLength={200}
                  required
                />
              </label>
              <label>
                Amount (£)
                <input
                  name={`amount-${key}`}
                  inputMode="decimal"
                  defaultValue={currencyValue(line?.amount)}
                  required
                />
              </label>
            </>
          )}
        />
        {lines.length > 0 && (
          <div className="business-form-grid business-spaced">
            <label>
              Valid until
              <input name="validUntil" type="date" defaultValue={job.quote?.validUntil} />
            </label>
            <label>
              Sent
              <input
                name="sentAt"
                type="datetime-local"
                defaultValue={localTime(job.quote?.sentAt)}
              />
            </label>
            <label>
              Accepted
              <input
                name="acceptedAt"
                type="datetime-local"
                defaultValue={localTime(job.quote?.acceptedAt)}
              />
            </label>
          </div>
        )}
      </section>
      <section className="business-detail-section">
        <h3>Visits</h3>
        <Rows
          label="Visit"
          rows={visits}
          setRows={setVisits}
          render={(key, visit) => (
            <>
              <label>
                Date and time
                <input
                  name={`visit-${key}`}
                  type="datetime-local"
                  defaultValue={localTime(visit?.at)}
                  required
                />
              </label>
              <label>
                Note
                <input name={`note-${key}`} defaultValue={visit?.note} />
              </label>
              {tradeOptions.length > 0 && (
                <label className="business-full">
                  Tradespeople
                  <select name={`trade-${key}`} multiple defaultValue={visit?.tradespersonIds}>
                    {tradeOptions}
                  </select>
                </label>
              )}
            </>
          )}
        />
      </section>
      <section className="business-detail-section">
        <h3>Customer agreement</h3>
        <label>
          Agreement terms
          <textarea
            name="agreement"
            rows={5}
            defaultValue={job.agreement}
            maxLength={20000}
            placeholder="Scope, exclusions, dates, payments and how changes are agreed"
          />
        </label>
        <p className="business-muted">
          The draft uses the saved quote. Review the terms before sharing.
        </p>
      </section>
      <section className="business-detail-section">
        <h3>Invoice</h3>
        <div className="business-form-grid">
          <label className="business-full">
            Number
            <input
              value={invoiceNumber}
              onChange={(event) => setInvoiceNumber(event.target.value)}
              required={locked}
              readOnly={locked}
              maxLength={200}
            />
          </label>
          {invoiceNumber.trim() && (
            <>
              <label>
                Amount (£)
                <input
                  name="invoiceAmount"
                  inputMode="decimal"
                  defaultValue={currencyValue(job.invoice?.amount ?? job.quote?.total)}
                  readOnly={locked}
                  required
                />
              </label>
              <label>
                Issued
                <input
                  name="issuedAt"
                  type="date"
                  defaultValue={day(job.invoice?.issuedAt)}
                  required
                />
              </label>
              <label>
                Due
                <input name="dueAt" type="date" defaultValue={day(job.invoice?.dueAt)} />
              </label>
              <label>
                Payment received
                <input
                  name="paidAt"
                  type="date"
                  defaultValue={day(job.invoice?.paidAt)}
                  readOnly={paid}
                />
              </label>
              <label className="business-full">
                Payment method
                <input name="method" defaultValue={job.invoice?.method} maxLength={200} />
              </label>
            </>
          )}
        </div>
      </section>
      <section className="business-detail-section">
        <h3>Planned costs</h3>
        <p className="business-muted">
          Select a subcontractor on a trade cost to prepare their work order.
        </p>
        <Rows
          label="Cost"
          rows={costs}
          setRows={setCosts}
          render={(key, cost) => (
            <>
              <label>
                Type
                <select name={`kind-${key}`} defaultValue={cost?.kind ?? "materials"}>
                  <option value="materials">Materials</option>
                  <option value="trade">Trade payment</option>
                </select>
              </label>
              <label>
                Amount (£)
                <input
                  name={`cost-${key}`}
                  inputMode="decimal"
                  defaultValue={currencyValue(cost?.amount)}
                  required
                />
              </label>
              {tradeOptions.length > 0 && (
                <label>
                  Tradesperson
                  <select name={`cost-trade-${key}`} defaultValue={cost?.tradespersonId ?? ""}>
                    <option value="">Unassigned</option>
                    {tradeOptions}
                  </select>
                </label>
              )}
              <label>
                Note
                <input name={`cost-note-${key}`} defaultValue={cost?.note} />
              </label>
            </>
          )}
        />
      </section>
      <section className="business-detail-section">
        <h3>To-dos and conversations</h3>
        <div className="business-form-grid">
          {[
            { name: "todos", label: "To-dos", options: todoOptions, ids: job.todoIds },
            {
              name: "conversations",
              label: "Conversations",
              options: conversationOptions,
              ids: job.threadIds,
            },
          ].map(({ name, label, options, ids }) => (
            <label key={name}>
              {label}
              <select name={name} multiple defaultValue={ids}>
                {options.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
                {ids
                  .filter((id) => !options.some((option) => option.id === id))
                  .map((id) => (
                    <option key={id} value={id}>
                      Previously linked record
                    </option>
                  ))}
              </select>
            </label>
          ))}
        </div>
      </section>
      <Issue error={error} />
      <div className="business-actions">
        <button type="button" className="business-button" disabled={busy} onClick={cancel}>
          Cancel editing
        </button>
        <button type="submit" className="business-button business-primary" disabled={busy}>
          {busy ? "Saving…" : "Save job"}
        </button>
      </div>
    </form>
  );
}
