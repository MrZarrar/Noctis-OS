import {
  AddBooksEntryCommandSchema,
  AttachmentRecordSchema,
  BooksEntrySchema,
  businessDate,
  type BooksPeriod,
  type BooksSummary,
  type Job,
} from "@noctis/contracts";
import { useId, useState } from "react";
import type { CoreTransport } from "../transport/CoreTransport.js";
import {
  businessCommand,
  displayDate,
  exportBooks,
  loadBooks,
  money,
  poundsToPence,
  useBusinessRecords,
} from "../business/records.js";
import {
  BusinessDialog,
  BusinessPage,
  formText,
  Issue,
  useBusinessAction,
} from "../business/ui.js";
import "../business/records.css";

const kinds = { income: "Income", expense: "Expense", trade_payment: "Trade payment" };
const views = { all: "All entries", month: "This month", taxYear: "This tax year" };

export function Books({
  transport,
  version,
}: {
  transport: CoreTransport | undefined;
  version: number;
}): JSX.Element {
  const { data, error: loadError, refresh } = useBusinessRecords(transport, loadBooks, version);
  const { run, busy, error } = useBusinessAction();
  const [view, setView] = useState<keyof typeof views>("all");
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const range = view === "all" ? undefined : data?.[view].range;
  const entries = data?.entries.filter(
    ({ date }) => !range || (date >= range.from && date <= range.to),
  );

  function download(): void {
    if (!transport) return;
    void run(async () => {
      const csv = await exportBooks(transport, range ?? {});
      const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "books.csv";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice("Books CSV downloaded.");
    });
  }

  return (
    <BusinessPage
      title="Books"
      introduction="Cash received and paid. Exports use the selected dates."
      actions={
        <>
          <button
            type="button"
            className="business-button"
            disabled={!data || busy}
            onClick={download}
          >
            Export CSV
          </button>
          <button
            type="button"
            className="business-button business-primary"
            disabled={!data}
            onClick={() => setAdding(true)}
          >
            Add expense
          </button>
        </>
      }
    >
      <Issue error={loadError} retry={refresh} />
      <Issue error={error} />
      <span className="business-sr" role="status">
        {notice}
      </span>
      {data && entries ? (
        <>
          <div className="business-periods">
            <Period title="This month" {...data.month} />
            <Period title="This tax year" {...data.taxYear} />
          </div>
          <section className="business-ledger" aria-labelledby="business-ledger-heading">
            <div className="business-toolbar">
              <h2 id="business-ledger-heading">
                Transactions <span>{entries.length}</span>
              </h2>
              <div className="business-segment" aria-label="Transaction period" role="group">
                {(Object.keys(views) as (keyof typeof views)[]).map((filter) => (
                  <button
                    type="button"
                    key={filter}
                    aria-pressed={view === filter}
                    onClick={() => setView(filter)}
                  >
                    {views[filter]}
                  </button>
                ))}
              </div>
            </div>
            {entries.length > 0 ? (
              <div
                className="business-table-wrap"
                tabIndex={0}
                role="region"
                aria-label="Books transactions"
              >
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Date</th>
                      <th scope="col">Category</th>
                      <th scope="col">Type</th>
                      <th scope="col">Job</th>
                      <th scope="col">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {entries.map((entry) => {
                      const job = data.jobs.find(({ id }) => id === entry.jobId);
                      const receipt =
                        entry.attachmentId &&
                        transport?.contentUrl?.(`/attachments/${entry.attachmentId}/content`);
                      return (
                        <tr key={entry.id}>
                          <td>
                            <time dateTime={entry.date}>{displayDate(entry.date)}</time>
                          </td>
                          <td>
                            <strong>{entry.category}</strong>
                            {entry.note && <small>{entry.note}</small>}
                            {receipt ? (
                              <small>
                                <a href={receipt} target="_blank" rel="noreferrer">
                                  View receipt
                                </a>
                              </small>
                            ) : (
                              entry.attachmentId && <small>Receipt attached</small>
                            )}
                          </td>
                          <td>{kinds[entry.kind]}</td>
                          <td>{job?.title ?? (entry.jobId ? "Deleted job" : "None")}</td>
                          <td>{money(entry.kind === "income" ? entry.amount : -entry.amount)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="business-empty">
                <strong>No transactions in this period.</strong>
                <p>Paid invoices appear here automatically. Add an expense to record money out.</p>
              </div>
            )}
          </section>
        </>
      ) : (
        !loadError && (
          <p role="status" className="business-muted">
            Loading the books…
          </p>
        )
      )}
      {transport && data && adding && (
        <AddExpense
          transport={transport}
          jobs={data.jobs}
          close={() => setAdding(false)}
          saved={() => {
            setAdding(false);
            setView("all");
            setNotice("Expense saved.");
            refresh();
          }}
        />
      )}
    </BusinessPage>
  );
}

function Period({
  title,
  range,
  summary,
}: {
  title: string;
  range: BooksPeriod;
  summary: BooksSummary;
}): JSX.Element {
  return (
    <section className="business-period">
      <div>
        <h2>{title}</h2>
        <p>
          {displayDate(range.from)} to {displayDate(range.to)}
        </p>
        <p className="business-profit-label">Net cash movement</p>
        <strong className="business-profit" data-negative={summary.profit < 0}>
          {money(summary.profit)}
        </strong>
      </div>
      <dl>
        <div>
          <dt>Income</dt>
          <dd>{money(summary.income)}</dd>
        </div>
        <div>
          <dt>Expenses</dt>
          <dd>{money(summary.expenses)}</dd>
        </div>
        <div>
          <dt>Trade payments</dt>
          <dd>{money(summary.tradePayments)}</dd>
        </div>
      </dl>
    </section>
  );
}

function AddExpense({
  transport,
  jobs,
  close,
  saved,
}: {
  transport: CoreTransport;
  jobs: Job[];
  close: () => void;
  saved: () => void;
}): JSX.Element {
  const { run, busy, error } = useBusinessAction();
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  const jobField = useId();

  return (
    <BusinessDialog
      title="Add expense"
      subtitle="Record a purchase or payment you have already made."
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        className="business-form"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void run(async () => {
            const command = AddBooksEntryCommandSchema.parse({
              idempotencyKey,
              date: formText(form, "date"),
              kind: formText(form, "kind"),
              amount: poundsToPence(formText(form, "amount")),
              category: formText(form, "category"),
              jobId: formText(form, "job") || undefined,
              note: formText(form, "note") || undefined,
            });
            const file = form.get("receipt");
            if (file instanceof File && file.size > 0 && transport.upload) {
              const response = await transport.upload(file);
              const parsed = AttachmentRecordSchema.safeParse(response.body);
              if ((response.status !== 200 && response.status !== 201) || !parsed.success)
                throw new Error(
                  "The receipt could not be uploaded. Choose a supported image or PDF and try again.",
                );
              command.attachmentId = parsed.data.id;
            }
            await businessCommand(transport, "books.add", command, BooksEntrySchema);
            saved();
          });
        }}
      >
        <div className="business-form-grid">
          <label>
            Date
            <input name="date" type="date" defaultValue={businessDate(new Date())} required />
          </label>
          <label>
            Type
            <select name="kind">
              <option value="expense">Expense</option>
              <option value="trade_payment">Trade payment</option>
            </select>
          </label>
          <label>
            Amount (£)
            <input name="amount" inputMode="decimal" placeholder="0.00" required />
          </label>
          <label>
            Category
            <input name="category" maxLength={200} required placeholder="e.g. Materials" />
          </label>
          <div className="business-full business-form-field">
            <label htmlFor={jobField}>Job</label>
            <select name="job" id={jobField}>
              <option value="">None</option>
              {jobs.map(({ id, title }) => (
                <option key={id} value={id}>
                  {title}
                </option>
              ))}
            </select>
          </div>
          <label className="business-full">
            Note
            <textarea name="note" rows={3} maxLength={20000} />
          </label>
          {transport.upload && (
            <label className="business-full">
              Receipt
              <input
                name="receipt"
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,application/pdf"
              />
            </label>
          )}
        </div>
        <Issue error={error} />
        <div className="business-actions">
          <button type="submit" className="business-button business-primary" disabled={busy}>
            {busy ? "Saving…" : "Save expense"}
          </button>
        </div>
      </form>
    </BusinessDialog>
  );
}
