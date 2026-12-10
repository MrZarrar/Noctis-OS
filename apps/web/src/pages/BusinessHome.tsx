import type { BusinessInfo, JobStage } from "@noctis/contracts";
import type { ReactNode } from "react";
import { loadBusinessHome } from "../business/dashboard.js";
import { money, stages, useBusinessRecords } from "../business/records.js";
import { BusinessPage, Issue } from "../business/ui.js";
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
}: {
  business: BusinessInfo;
  transport: CoreTransport | undefined;
  version: number;
  onOpen: (page: "Approvals" | "Jobs" | "Reminders" | "Team") => void;
  onOpenReminder: (id: string) => void;
}): JSX.Element {
  const records = useBusinessRecords(transport, loadBusinessHome, version);
  const agenda = records.data;

  return (
    <BusinessPage
      title={business.name}
      introduction={dateLabel.format(agenda ? new Date(agenda.today) : new Date())}
      actions={
        <button type="button" className="business-button business-quiet" onClick={records.refresh}>
          Refresh
        </button>
      }
    >
      <Issue error={records.error} retry={records.refresh} />
      <div className="business-dashboard business-home">
        {agenda ? (
          <>
            <section className="business-agenda" aria-labelledby="business-agenda-title">
              <h2 id="business-agenda-title">Needs your attention</h2>
              <AgendaGroup
                title="Approvals waiting"
                count={agenda.approvals.length}
                onOpen={() => onOpen("Approvals")}
              >
                {agenda.approvals.slice(0, 3).map(({ id, consequenceSummary }) => (
                  <li key={id}>{consequenceSummary}</li>
                ))}
              </AgendaGroup>
              <AgendaGroup
                title="Today's visits"
                count={agenda.visits.length}
                onOpen={() => onOpen("Jobs")}
              >
                {agenda.visits.map(({ jobId, at, title }, index) => (
                  <li key={`${jobId}/${at}/${String(index)}`}>
                    <time dateTime={at}>{visitTime.format(new Date(at))}</time> {title}
                  </li>
                ))}
              </AgendaGroup>
              <AgendaGroup
                title="New enquiries"
                count={agenda.enquiries.length}
                onOpen={() => onOpen("Jobs")}
              >
                {agenda.enquiries.slice(0, 3).map(({ id, title }) => (
                  <li key={id}>{title}</li>
                ))}
              </AgendaGroup>
              <AgendaGroup
                title="Unpaid invoices"
                count={agenda.invoices.length}
                onOpen={() => onOpen("Jobs")}
              >
                {agenda.invoices.slice(0, 3).map(({ jobId, title, amount }) => (
                  <li key={jobId}>
                    <span className="business-agenda-value">{money(amount)}</span> {title}
                  </li>
                ))}
              </AgendaGroup>
              <AgendaGroup
                title="Reminders due"
                count={agenda.reminders.length}
                onOpen={() => onOpen("Reminders")}
              >
                {agenda.reminders.slice(0, 3).map(({ id, text }) => (
                  <li key={id}>
                    <button
                      className="business-text-button"
                      type="button"
                      onClick={() => onOpenReminder(id)}
                    >
                      {text}
                    </button>
                  </li>
                ))}
              </AgendaGroup>
            </section>

            <section aria-labelledby="business-pipeline-title">
              <h2 id="business-pipeline-title">Jobs pipeline</h2>
              <ul className="business-pipeline-summary">
                {(Object.keys(stages) as JobStage[]).map((stage) => (
                  <li key={stage}>
                    <button type="button" onClick={() => onOpen("Jobs")}>
                      <span>{stages[stage]}</span>
                      <strong>{agenda.pipeline[stage]}</strong>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          </>
        ) : (
          !records.error && (
            <p role="status" className="business-muted">
              Loading business activity…
            </p>
          )
        )}

        <section aria-labelledby="business-team-title">
          <h2 id="business-team-title">Team</h2>
          {business.roles.length ? (
            <ul className="business-home-team business-dashboard-list">
              {business.roles.map((role) => (
                <li key={role.id}>
                  <button
                    className="business-text-button"
                    type="button"
                    onClick={() => onOpen("Team")}
                  >
                    {role.name}
                  </button>
                  <span>{role.summary}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="business-muted">No team roles have been set up.</p>
          )}
        </section>
      </div>
    </BusinessPage>
  );
}

function AgendaGroup({
  title,
  count,
  onOpen,
  children,
}: {
  title: string;
  count: number;
  onOpen: () => void;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="business-agenda-row" data-attention={count > 0}>
      <h3>
        <button type="button" className="business-text-button" onClick={onOpen}>
          {title}
        </button>
      </h3>
      <span className="business-agenda-count">{count}</span>
      {count > 0 && <ul className="business-dashboard-list">{children}</ul>}
    </div>
  );
}
