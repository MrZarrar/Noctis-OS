import {
  CreateCustomerCommandSchema,
  CreateJobCommandSchema,
  CustomerSchema,
  JobSchema,
  JobStageSchema,
  type Job,
  type JobStage,
} from "@noctis/contracts";
import { motion } from "motion/react";
import { useState } from "react";
import { entrance, SETTLED, useArrivals } from "../layout/motion.js";
import { JobDetails } from "../business/JobDetails.js";
import {
  businessCommand,
  displayDate,
  loadJobs,
  money,
  sources,
  stages,
  useBusinessRecords,
  type JobsData,
} from "../business/records.js";
import {
  BusinessDialog,
  BusinessPage,
  formText,
  Issue,
  useBusinessAction,
} from "../business/ui.js";
import type { CoreTransport } from "../transport/CoreTransport.js";
import "../business/records.css";

const pipeline = ["enquiry", "quoted", "booked", "done", "paid"] as const;
const DRAG_TYPE = "application/x-noctis-job";

export function Jobs({
  focus,
  transport,
  version,
  onOpenTodo,
  onOpenThread,
}: {
  focus: string | undefined;
  transport: CoreTransport | undefined;
  version: number;
  onOpenTodo: (id: string) => void;
  onOpenThread: (id: string) => void;
}): JSX.Element {
  const records = useBusinessRecords(transport, loadJobs, version);
  const [view, setView] = useState<"pipeline" | "lost">(focus === "lost" ? "lost" : "pipeline");
  const [chosen, setChosen] = useState<string | undefined>(focus === "new" ? undefined : focus);
  const [adding, setAdding] = useState(focus === "new");
  const [dropTarget, setDropTarget] = useState<JobStage>();
  const [announcement, setAnnouncement] = useState("");
  const { run, busy, error } = useBusinessAction();
  const jobs = records.data?.jobs ?? [];
  const fresh = useArrivals(
    jobs.map(({ id, stage }) => `${id}/${stage}`),
    view,
  );
  const current = jobs.find((job) => job.id === chosen);
  const columns = view === "pipeline" ? pipeline : (["lost"] as const);
  const move = async (job: Job, stage: JobStage) => {
    if (!transport || job.stage === stage) return;
    await businessCommand(
      transport,
      "job.move",
      { idempotencyKey: crypto.randomUUID(), jobId: job.id, expectedRevision: job.revision, stage },
      JobSchema,
    );
    setAnnouncement(`${job.title} moved to ${stages[stage]}.`);
    records.refresh();
  };

  return (
    <BusinessPage
      title="Jobs board"
      introduction="Drag a job to another column, or open it and choose Move job."
      actions={
        <button
          type="button"
          className="business-button business-primary"
          disabled={!records.data}
          onClick={() => setAdding(true)}
        >
          Add enquiry
        </button>
      }
    >
      <Issue error={records.error} retry={records.refresh} />
      <Issue error={error} />
      <span className="business-sr" role="status">
        {announcement}
      </span>
      {records.data ? (
        <>
          <div className="business-toolbar">
            <div className="business-segment" aria-label="Jobs filter" role="group">
              <button
                type="button"
                aria-pressed={view === "pipeline"}
                onClick={() => setView("pipeline")}
              >
                Pipeline <span>{jobs.filter((job) => job.stage !== "lost").length}</span>
              </button>
              <button type="button" aria-pressed={view === "lost"} onClick={() => setView("lost")}>
                Lost <span>{jobs.filter((job) => job.stage === "lost").length}</span>
              </button>
            </div>
            <button
              type="button"
              className="business-button business-quiet"
              onClick={records.refresh}
            >
              Refresh
            </button>
          </div>
          <div className="business-board" data-view={view}>
            {columns.map((stage) => {
              const inStage = jobs.filter((job) => job.stage === stage);
              return (
                <section
                  key={stage}
                  className="business-column"
                  data-stage={stage}
                  data-drop={dropTarget === stage}
                  aria-label={stages[stage]}
                  onDragOver={(event) => {
                    if (busy || !event.dataTransfer.types.includes(DRAG_TYPE)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDropTarget(stage);
                  }}
                  onDragLeave={(event) => {
                    if (
                      !(event.relatedTarget instanceof Node) ||
                      !event.currentTarget.contains(event.relatedTarget)
                    )
                      setDropTarget(undefined);
                  }}
                  onDrop={(event) => {
                    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
                    event.preventDefault();
                    setDropTarget(undefined);
                    const job = jobs.find(({ id }) => id === event.dataTransfer.getData(DRAG_TYPE));
                    if (job) void run(() => move(job, stage));
                  }}
                >
                  <h2>
                    {stages[stage]} <span>{inStage.length}</span>
                  </h2>
                  {inStage.length === 0 && (
                    <p className="business-column-empty">
                      {stage === "lost" ? "No lost jobs" : "No jobs here"}
                    </p>
                  )}
                  {inStage.map((job) => {
                    const key = `${job.id}/${job.stage}`;
                    const customer = records.data?.customers.find(
                      (record) => record.id === job.customerId,
                    );
                    const value = job.invoice?.amount ?? job.quote?.total;
                    const visit = job.visits.find((item) => Date.parse(item.at) >= Date.now());
                    return (
                      <motion.div
                        className="business-card-wrap"
                        key={job.id}
                        initial={entrance(fresh, key)}
                        animate={SETTLED}
                      >
                        <button
                          type="button"
                          className="business-job-card"
                          aria-label={`Open ${job.title}`}
                          draggable={!busy}
                          onClick={() => setChosen(job.id)}
                          onDragStart={(event) => {
                            event.dataTransfer.setData(DRAG_TYPE, job.id);
                            event.dataTransfer.effectAllowed = "move";
                          }}
                          onDragEnd={() => setDropTarget(undefined)}
                        >
                          <strong>{job.title}</strong>
                          <span>{customer?.name ?? "Customer removed"}</span>
                          <span className="business-card-foot">
                            <span>{visit ? displayDate(visit.at) : job.trade}</span>
                            {value !== undefined && <b>{money(value)}</b>}
                          </span>
                        </button>
                      </motion.div>
                    );
                  })}
                </section>
              );
            })}
          </div>
        </>
      ) : (
        !records.error && (
          <p role="status" className="business-muted">
            Loading jobs…
          </p>
        )
      )}
      {transport && records.data && adding && (
        <AddEnquiry
          transport={transport}
          data={records.data}
          close={() => setAdding(false)}
          saved={(job) => {
            setAnnouncement(`${job.title} added to Enquiry.`);
            setView("pipeline");
            setAdding(false);
            records.refresh();
          }}
        />
      )}
      {transport && records.data && current && (
        <JobDetails
          key={current.id}
          job={current}
          data={records.data}
          transport={transport}
          close={() => setChosen(undefined)}
          move={move}
          saved={records.refresh}
          onOpenTodo={onOpenTodo}
          onOpenThread={onOpenThread}
        />
      )}
    </BusinessPage>
  );
}

function AddEnquiry({
  data,
  close,
  saved,
  transport,
}: {
  data: JobsData;
  close: () => void;
  saved: (job: Job) => void;
  transport: CoreTransport;
}): JSX.Element {
  const [customer, setCustomer] = useState("");
  const [jobKey] = useState(() => crypto.randomUUID());
  const [customerKey] = useState(() => crypto.randomUUID());
  const { run, busy, error } = useBusinessAction();
  const requestClose = () => {
    if (!busy) close();
  };
  return (
    <BusinessDialog title="Add enquiry" close={requestClose}>
      <form
        className="business-form"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void run(async () => {
            const fields = {
              title: formText(form, "title"),
              trade: formText(form, "trade"),
              source: formText(form, "source"),
              description: formText(form, "description") || undefined,
            };
            if (!fields.title || !fields.trade) throw new Error("Enter a job title and trade.");
            let customerId = customer;
            if (!customerId) {
              const details = CreateCustomerCommandSchema.parse({
                idempotencyKey: customerKey,
                name: formText(form, "name"),
                phone: formText(form, "phone") || undefined,
                email: formText(form, "email") || undefined,
                address: formText(form, "address") || undefined,
                postcode: formText(form, "postcode") || undefined,
                source: fields.source,
              });
              customerId = (
                await businessCommand(transport, "customer.create", details, CustomerSchema)
              ).id;
            }
            const command = CreateJobCommandSchema.parse({
              ...fields,
              idempotencyKey: jobKey,
              customerId,
              stage: JobStageSchema.enum.enquiry,
            });
            saved(await businessCommand(transport, "job.create", command, JobSchema));
          });
        }}
      >
        <div className="business-form-grid">
          <label>
            Job title
            <input name="title" required maxLength={200} />
          </label>
          <label>
            Trade
            <input name="trade" required maxLength={200} />
          </label>
          <label>
            Source
            <select name="source" defaultValue="phone">
              {Object.entries(sources).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Customer
            <select value={customer} onChange={(event) => setCustomer(event.target.value)}>
              <option value="">New customer</option>
              {data.customers.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {!customer && (
            <>
              <label>
                Customer name
                <input name="name" required maxLength={200} />
              </label>
              <label>
                Phone
                <input name="phone" type="tel" maxLength={100} />
              </label>
              <label>
                Email
                <input name="email" type="email" maxLength={254} />
              </label>
              <label>
                Postcode
                <input name="postcode" maxLength={20} />
              </label>
              <label className="business-full">
                Address
                <input name="address" maxLength={1000} />
              </label>
            </>
          )}
          <label className="business-full">
            Description
            <textarea name="description" rows={3} maxLength={20000} />
          </label>
        </div>
        <Issue error={error} />
        <div className="business-actions">
          <button className="business-button business-primary" disabled={busy} type="submit">
            {busy ? "Saving…" : "Save enquiry"}
          </button>
        </div>
      </form>
    </BusinessDialog>
  );
}
