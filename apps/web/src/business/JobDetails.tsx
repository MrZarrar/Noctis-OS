import type { Job, JobStage } from "@noctis/contracts";
import { JobStageSchema, JobSchema, invoiceBalance, businessDate } from "@noctis/contracts";
import { useState } from "react";
import type { CoreTransport } from "../transport/CoreTransport.js";
import {
  businessCommand,
  poundsToPence,
  displayDate,
  displayTime,
  money,
  sources,
  stages,
  type JobsData,
} from "./records.js";
import { BusinessDialog, formText, Issue, useBusinessAction } from "./ui.js";
import { JobEditor } from "./JobEditor.js";

export function JobDetails({
  job,
  data,
  transport,
  move,
  saved,
  close,
  onOpenTodo,
  onOpenThread,
}: {
  job: Job;
  data: JobsData;
  transport: CoreTransport;
  move: (job: Job, stage: JobStage) => Promise<void>;
  saved: () => void;
  close: () => void;
  onOpenTodo: (id: string) => void;
  onOpenThread: (id: string) => void;
}): JSX.Element {
  const [editing, setEditing] = useState(false);
  const { run, busy, error } = useBusinessAction();
  const customer = data.customers.find(({ id }) => id === job.customerId);
  const tradeNames = (ids: string[]) =>
    data.tradespeople
      .filter(({ id }) => ids.includes(id))
      .map(({ name }) => name)
      .join(", ");
  const invoice = job.invoice;
  const quote = job.quote;
  // The branded PDF, rendered on the PC that runs Noctis. Absent where the transport cannot link files.
  const pdf = (kind: "quote" | "invoice" | "contract") =>
    transport.contentUrl?.(`/business/jobs/${encodeURIComponent(job.id)}/${kind}.pdf`);

  return (
    <BusinessDialog
      title={job.title}
      subtitle={`${job.trade} · ${stages[job.stage]}`}
      wide
      close={close}
    >
      {editing ? (
        <JobEditor
          job={job}
          data={data}
          transport={transport}
          cancel={() => setEditing(false)}
          saved={() => {
            setEditing(false);
            saved();
          }}
        />
      ) : (
        <>
          <div className="business-detail-tools">
            <form
              className="business-inline-form"
              key={job.stage}
              onSubmit={(event) => {
                event.preventDefault();
                const stage = JobStageSchema.parse(
                  formText(new FormData(event.currentTarget), "stage"),
                );
                void run(() => move(job, stage));
              }}
            >
              <label>
                Move to
                <select name="stage" defaultValue={job.stage}>
                  {Object.entries(stages).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <button className="business-button" type="submit" disabled={busy}>
                {busy ? "Moving…" : "Move job"}
              </button>
            </form>
            <button
              className="business-button business-primary"
              type="button"
              disabled={busy}
              onClick={() => setEditing(true)}
            >
              Edit job
            </button>
          </div>
          <Issue error={error} />
          <section className="business-detail-section">
            <h3>Customer</h3>
            {customer ? (
              <dl className="business-details-grid">
                <div>
                  <dt>Name</dt>
                  <dd>{customer.name}</dd>
                </div>
                {customer.phone && (
                  <div>
                    <dt>Phone</dt>
                    <dd>{customer.phone}</dd>
                  </div>
                )}
                {customer.email && (
                  <div>
                    <dt>Email</dt>
                    <dd>{customer.email}</dd>
                  </div>
                )}
                {(customer.address || customer.postcode) && (
                  <div>
                    <dt>Address</dt>
                    <dd>{[customer.address, customer.postcode].filter(Boolean).join(", ")}</dd>
                  </div>
                )}
                {customer.notes && (
                  <div>
                    <dt>Notes</dt>
                    <dd>{customer.notes}</dd>
                  </div>
                )}
              </dl>
            ) : (
              <p className="business-muted">Customer removed.</p>
            )}
          </section>
          <section className="business-detail-section">
            <h3>Job details</h3>
            <dl className="business-details-grid">
              <div>
                <dt>Enquiry source</dt>
                <dd>{sources[job.source]}</dd>
              </div>
              <div>
                <dt>Tradespeople</dt>
                <dd>{tradeNames(job.tradespersonIds) || "Unassigned"}</dd>
              </div>
            </dl>
            {job.description && <p className="business-preserve">{job.description}</p>}
            {job.photoLinks.length > 0 && (
              <ul className="business-link-list" aria-label="Job photos">
                {job.photoLinks.map((url, index) => (
                  <li key={`${String(index)}/${url}`}>
                    <a href={url} target="_blank" rel="noreferrer">
                      Photo {index + 1}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="business-detail-section">
            <h3>Quote{quote && <strong>{money(quote.total)}</strong>}</h3>
            {quote ? (
              <>
                <ul className="business-line-list">
                  {quote.lines.map((line, index) => (
                    <li key={`${String(index)}/${line.description}`}>
                      <span>{line.description}</span>
                      <strong>{money(line.amount)}</strong>
                    </li>
                  ))}
                </ul>
                <dl className="business-details-grid">
                  {quote.validUntil && (
                    <div>
                      <dt>Valid until</dt>
                      <dd>{displayDate(quote.validUntil)}</dd>
                    </div>
                  )}
                  {quote.sentAt && (
                    <div>
                      <dt>Sent</dt>
                      <dd>{displayTime(quote.sentAt)}</dd>
                    </div>
                  )}
                  {quote.acceptedAt && (
                    <div>
                      <dt>Accepted</dt>
                      <dd>{displayTime(quote.acceptedAt)}</dd>
                    </div>
                  )}
                </dl>
                {pdf("contract") && (
                  <p>
                    <a
                      className="business-link"
                      href={pdf("contract")}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Draft contract PDF
                    </a>
                    {!job.agreement && " (add terms in Edit job)"}
                  </p>
                )}
                {pdf("quote") && (
                  <a className="business-link" href={pdf("quote")} target="_blank" rel="noreferrer">
                    Open quote PDF
                  </a>
                )}
              </>
            ) : (
              <p className="business-muted">No quote yet.</p>
            )}
          </section>
          <section className="business-detail-section">
            <h3>Visits</h3>
            {job.visits.length ? (
              <ul className="business-line-list">
                {[...job.visits]
                  .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
                  .map((visit, index) => (
                    <li key={`${visit.at}/${String(index)}`}>
                      <div>
                        <strong>{displayTime(visit.at)}</strong>
                        {visit.note && <p>{visit.note}</p>}
                      </div>
                      <span>{tradeNames(visit.tradespersonIds) || "Unassigned"}</span>
                    </li>
                  ))}
              </ul>
            ) : (
              <p className="business-muted">No visits booked.</p>
            )}
          </section>
          <section className="business-detail-section">
            <h3>Invoice{invoice && <strong>{money(invoice.amount)}</strong>}</h3>
            {invoice ? (
              <dl className="business-details-grid">
                <div>
                  <dt>Number</dt>
                  <dd>{invoice.number}</dd>
                </div>
                <div>
                  <dt>Issued</dt>
                  <dd>{displayDate(invoice.issuedAt)}</dd>
                </div>
                {invoice.dueAt && (
                  <div>
                    <dt>Due</dt>
                    <dd>{displayDate(invoice.dueAt)}</dd>
                  </div>
                )}
                <div>
                  <dt>Payment</dt>
                  <dd>{invoice.paidAt ? displayDate(invoice.paidAt) : "Awaiting payment"}</dd>
                </div>
                {invoice.method && (
                  <div>
                    <dt>Method</dt>
                    <dd>{invoice.method}</dd>
                  </div>
                )}
              </dl>
            ) : (
              <p className="business-muted">No invoice yet.</p>
            )}
            {invoice?.receipts?.map((r) => (
              <p key={r.id}>
                Received {money(r.amount)} on {displayDate(r.date)} {r.method}
              </p>
            ))}
            {invoice && !invoice.paidAt && (
              <form
                key={job.revision}
                className="business-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  const form = new FormData(event.currentTarget);
                  void run(async () => {
                    await businessCommand(
                      transport,
                      "job.record_payment",
                      {
                        jobId: job.id,
                        expectedRevision: job.revision,
                        idempotencyKey: crypto.randomUUID(),
                        amount: poundsToPence(formText(form, "receipt")),
                        paidAt: formText(form, "day"),
                        method: formText(form, "method") || undefined,
                      },
                      JobSchema,
                    );
                    saved();
                  });
                }}
              >
                <h3>Outstanding {money(invoiceBalance(invoice))}</h3>
                <div className="business-form-grid">
                  <label>
                    Amount received (GBP)
                    <input name="receipt" inputMode="decimal" required />
                  </label>
                  <label>
                    Date received
                    <input
                      name="day"
                      type="date"
                      required
                      defaultValue={businessDate(new Date())}
                      max={businessDate(new Date())}
                    />
                  </label>
                  <label>
                    Method
                    <input name="method" maxLength={200} />
                  </label>
                </div>
                <p className="business-muted">
                  Record money already received. This adds income to Books.
                </p>
                <button className="business-button" disabled={busy}>
                  Record payment
                </button>
                <Issue error={error} />
              </form>
            )}
            {invoice && pdf("invoice") && (
              <a className="business-link" href={pdf("invoice")} target="_blank" rel="noreferrer">
                Open invoice PDF
              </a>
            )}
          </section>
          <section className="business-detail-section">
            <h3>
              Costs
              {job.costs.length > 0 && (
                <strong>{money(job.costs.reduce((total, cost) => total + cost.amount, 0))}</strong>
              )}
            </h3>
            <p className="business-muted">
              Planned costs stay on this job. Record purchases and subcontractor payments in Books
              when paid.
            </p>
            {data.tradespeople
              .filter((t) => job.costs.some((c) => c.kind === "trade" && c.tradespersonId === t.id))
              .map((t) => {
                const url = transport.contentUrl?.(
                  `/business/jobs/${job.id}/work-order.pdf?trade=${t.id}`,
                );
                return url ? (
                  <p key={t.id}>
                    <a href={url} target="_blank" rel="noreferrer" className="business-link">
                      Draft work order for {t.name}
                    </a>
                  </p>
                ) : null;
              })}
            {job.costs.length ? (
              <ul className="business-line-list">
                {job.costs.map((cost, index) => (
                  <li key={`${cost.kind}/${String(index)}`}>
                    <div>
                      <strong>{cost.kind === "trade" ? "Trade payment" : "Materials"}</strong>
                      {cost.tradespersonId && <p>{tradeNames([cost.tradespersonId])}</p>}
                      {cost.note && <p>{cost.note}</p>}
                    </div>
                    <strong>{money(cost.amount)}</strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="business-muted">No costs recorded.</p>
            )}
          </section>
          <section className="business-detail-section">
            <h3>To-dos and conversations</h3>
            {job.todoIds.length + job.threadIds.length === 0 ? (
              <p className="business-muted">No records linked.</p>
            ) : (
              <ul className="business-link-list">
                {job.todoIds.map((id) => (
                  <li key={id}>
                    <button
                      className="business-button"
                      type="button"
                      onClick={() => onOpenTodo(id)}
                    >
                      {data.todos.find((todo) => todo.id === id)?.text ?? "Open to-do"}
                    </button>
                  </li>
                ))}
                {job.threadIds.map((id) => (
                  <li key={id}>
                    <button
                      className="business-button"
                      type="button"
                      onClick={() => onOpenThread(id)}
                    >
                      {data.conversations.find((thread) => thread.id === id)?.title ??
                        "Open conversation"}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="business-detail-section">
            <h3>Timeline</h3>
            <ol className="business-timeline">
              {[...job.timeline].reverse().map(({ at, actor, change }, index) => (
                <li key={`${at}/${String(index)}`}>
                  <strong>{change}</strong>
                  <span>
                    {displayTime(at)} · {actor}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </>
      )}
    </BusinessDialog>
  );
}
