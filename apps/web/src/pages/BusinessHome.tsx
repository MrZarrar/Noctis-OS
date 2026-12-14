import { invoiceBalance, type BusinessInfo, type JobStage } from "@noctis/contracts";
import { Office } from "@noctis/ui";
import { useState } from "react";
import {
  deskActivity,
  loadActivity,
  loadBusinessHome,
  loadOfficeModels,
  roleTodos,
} from "../business/dashboard.js";
import { money, stages, useBusinessRecords } from "../business/records.js";
import { BusinessPage, Issue } from "../business/ui.js";
import { Subcontractors } from "../business/Subcontractors.js";
import type { CoreTransport } from "../transport/CoreTransport.js";
import "../business/records.css";
import "../business/dashboard.css";

const dateLabel = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "full",
  timeZone: "Europe/London",
});
const visitTime = new Intl.DateTimeFormat("en-GB", {
  timeStyle: "short",
  timeZone: "Europe/London",
});

export function BusinessHome({
  business,
  transport,
  version,
  onOpen,
  onOpenReminder,
  onEmployee,
  onJob,
}: {
  business: BusinessInfo;
  transport: CoreTransport | undefined;
  version: number;
  onOpen: (page: "Approvals" | "Jobs" | "Reminders" | "Team" | "Books") => void;
  onOpenReminder: (id: string) => void;
  onEmployee: (id: string) => void;
  onJob: (id: string) => void;
}): JSX.Element {
  const records = useBusinessRecords(transport, loadBusinessHome, version);
  const figures = useBusinessRecords(transport, loadOfficeModels, 0);
  const activity = useBusinessRecords(transport, loadActivity, version);
  const agenda = records.data;
  const [directory, showDirectory] = useState(false);
  const [filter, setFilter] = useState<JobStage | "unpaid" | "quotedWork" | "next">("next");
  const rows =
    agenda?.jobs.filter((j) =>
      filter === "unpaid"
        ? j.invoice && !j.invoice.paidAt
        : filter === "quotedWork"
          ? j.quote && j.stage !== "lost" && !j.invoice
          : j.stage === filter,
    ) ?? [];
  return (
    <BusinessPage
      title={business.name}
      introduction={dateLabel.format(agenda ? new Date(agenda.today) : new Date())}
      actions={
        <>
          {business.companyStatus === "pending" && (
            <span className="business-muted">Registration pending</span>
          )}
          <button
            type="button"
            className="business-button business-quiet"
            onClick={() => {
              records.refresh();
              activity.refresh();
            }}
          >
            Refresh
          </button>
          <button
            type="button"
            className="business-button"
            onClick={() => showDirectory(true)}
            disabled={!agenda}
          >
            Subcontractors
          </button>
          <button type="button" className="business-button" onClick={() => onOpen("Books")}>
            Open books
          </button>
          <button
            type="button"
            className="business-button business-primary"
            onClick={() => onJob("new")}
          >
            Add enquiry
          </button>
        </>
      }
    >
      <Issue error={records.error} retry={records.refresh} />
      <div className="business-dashboard business-home">
        {agenda ? (
          <div className="office-board">
            <section className="office-dispatch">
              <div className="business-toolbar">
                <h2>Job desk</h2>
                <button
                  type="button"
                  className="business-text-button"
                  onClick={() => onOpen("Jobs")}
                >
                  Full board
                </button>
              </div>
              <ul className="business-pipeline-summary">
                {(Object.keys(stages) as JobStage[]).map((stage) => (
                  <li key={stage}>
                    <button
                      type="button"
                      aria-pressed={filter === stage}
                      onClick={() => setFilter(stage)}
                    >
                      <span>{stages[stage]}</span>
                      <strong>{agenda.pipeline[stage]}</strong>
                    </button>
                  </li>
                ))}
              </ul>
              <div className="office-filters">
                <button
                  type="button"
                  aria-pressed={filter === "next"}
                  onClick={() => setFilter("next")}
                >
                  Next actions · {agenda.queue.length}
                </button>
                <button
                  type="button"
                  aria-pressed={filter === "quotedWork"}
                  onClick={() => setFilter("quotedWork")}
                >
                  Unbilled quotes ·{" "}
                  {money(
                    agenda.jobs.reduce(
                      (sum, j) =>
                        sum + (j.stage !== "lost" && !j.invoice ? (j.quote?.total ?? 0) : 0),
                      0,
                    ),
                  )}
                </button>
                <button
                  type="button"
                  aria-pressed={filter === "unpaid"}
                  onClick={() => setFilter("unpaid")}
                >
                  Unpaid · {money(agenda.invoices.reduce((sum, i) => sum + i.amount, 0))}
                </button>
              </div>
              <div className="office-queue">
                {filter === "next" ? (
                  agenda.queue.length ? (
                    agenda.queue.map(({ job, action }) => (
                      <button type="button" key={job.id} onClick={() => onJob(job.id)}>
                        <span>{job.title}</span>
                        <b>{action}</b>
                      </button>
                    ))
                  ) : (
                    <p>
                      {agenda.jobs.length
                        ? "No job actions due."
                        : "Add your first enquiry to start a quote."}
                    </p>
                  )
                ) : rows.length ? (
                  rows.map((j) => (
                    <button type="button" key={j.id} onClick={() => onJob(j.id)}>
                      <span>{j.title}</span>
                      <b>
                        {j.invoice || j.quote
                          ? money(
                              j.invoice && !j.invoice.paidAt
                                ? invoiceBalance(j.invoice)
                                : (j.invoice?.amount ?? j.quote?.total ?? 0),
                            )
                          : j.trade}
                      </b>
                    </button>
                  ))
                ) : (
                  <p>No matching jobs.</p>
                )}
              </div>
            </section>
            <aside className="business-agenda office-today">
              <h2>Today</h2>
              <div className="office-queue">
                <button type="button" onClick={() => onOpen("Approvals")}>
                  <span>Approvals</span>
                  <b>{agenda.approvals.length}</b>
                </button>
                {agenda.approvals.slice(0, 2).map((a) => (
                  <button type="button" key={a.id} onClick={() => onOpen("Approvals")}>
                    {a.consequenceSummary}
                  </button>
                ))}
                <button type="button" onClick={() => onOpen("Jobs")}>
                  <span>Site visits</span>
                  <b>{agenda.visits.length}</b>
                </button>
                {agenda.visits.map((v, i) => (
                  <button type="button" key={i} onClick={() => onJob(v.jobId)}>
                    <time>{visitTime.format(new Date(v.at))}</time>
                    {v.title}
                  </button>
                ))}
                <button type="button" onClick={() => onOpen("Reminders")}>
                  <span>Reminders due</span>
                  <b>{agenda.reminders.length}</b>
                </button>
                {agenda.reminders.map((r) => (
                  <button type="button" key={r.id} onClick={() => onOpenReminder(r.id)}>
                    {r.text}
                  </button>
                ))}
              </div>
            </aside>
          </div>
        ) : (
          !records.error && <p role="status">Loading business activity...</p>
        )}
        {business.roles.length > 0 && (
          <section>
            <div className="business-toolbar">
              <h2>The office</h2>
              <button type="button" className="business-button" onClick={() => onOpen("Team")}>
                Open office
              </button>
            </div>
            <Office
              models={figures.data}
              roles={business.roles}
              onSelect={onEmployee}
              activity={
                new Map(
                  business.roles.map((role) => [
                    role.id,
                    deskActivity(
                      role,
                      agenda && !records.error ? roleTodos(role, agenda.todos) : undefined,
                      activity.error ? undefined : activity.data,
                    ),
                  ]),
                )
              }
            />
          </section>
        )}
      </div>
      {directory && transport && agenda && (
        <Subcontractors
          version={version}
          transport={transport}
          jobs={agenda.jobs}
          close={() => showDirectory(false)}
          onJob={onJob}
        />
      )}
    </BusinessPage>
  );
}
