import {
  businessDate,
  TradespersonSchema,
  CreateTradespersonCommandSchema,
  UpdateTradespersonCommandSchema,
  type Job,
  type Tradesperson,
} from "@noctis/contracts";
import { useState } from "react";
import { z } from "zod";
import type { CoreTransport } from "../transport/CoreTransport.js";
import { businessCommand, readBusiness, useBusinessRecords, displayDate } from "./records.js";
import { BusinessDialog, formText, Issue, useBusinessAction } from "./ui.js";

const directory = (transport: CoreTransport) =>
  readBusiness(
    transport,
    "/business/tradespeople",
    z.object({ tradespeople: z.array(TradespersonSchema) }),
  );

export function Subcontractors({
  transport,
  version,
  close,
  jobs,
  onJob,
}: {
  transport: CoreTransport;
  version: number;
  close: () => void;
  jobs: Job[];
  onJob: (id: string) => void;
}) {
  const records = useBusinessRecords(transport, directory, version);
  const [person, choose] = useState<Tradesperson>();
  const [key, reset] = useState(() => crypto.randomUUID());
  const { run, busy, error } = useBusinessAction();
  function edit(next?: Tradesperson) {
    choose(next);
    reset(crypto.randomUUID());
  }
  const today = businessDate(new Date());
  return (
    <BusinessDialog wide title="Subcontractors" close={close}>
      <Issue error={records.error} retry={records.refresh} />
      <div className="office-directory">
        {records.data?.tradespeople.map((t) => (
          <div key={t.id}>
            <button
              type="button"
              className="business-text-button"
              disabled={busy}
              onClick={() => edit(t)}
            >
              {t.name}
            </button>
            <p>
              {t.trades.join(", ")} ·{" "}
              {t.insuranceExpiry
                ? (t.insuranceExpiry < today ? "Insurance expired " : "Insurance to ") +
                  displayDate(t.insuranceExpiry)
                : "Check insurance"}
            </p>
            {jobs
              .filter(
                (j) =>
                  j.tradespersonIds.includes(t.id) ||
                  j.visits.some((v) => v.tradespersonIds.includes(t.id)),
              )
              .map((j) => (
                <button
                  type="button"
                  className="business-text-button"
                  key={j.id}
                  onClick={() => onJob(j.id)}
                >
                  {j.title} · {j.stage}
                </button>
              ))}
          </div>
        ))}
      </div>
      <form
        className="business-form"
        key={key}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void run(async () => {
            const value = (field: string) => formText(form, field);
            const fields = {
              name: value("name"),
              trades: value("trades")
                .split(",")
                .map((x) => x.trim())
                .filter(Boolean),
              phone: value("phone") || undefined,
              insuranceExpiry: value("expiry") || undefined,
              rateNotes: value("rates") || undefined,
              certificateNumbers: value("certs")
                .split("\n")
                .filter((x) => x.trim())
                .map((line) => {
                  const cut = line.indexOf(":");
                  if (cut < 1) throw new Error("Enter each certificate as scheme: number.");
                  return { scheme: line.slice(0, cut).trim(), number: line.slice(cut + 1).trim() };
                }),
            };
            const command = person
              ? UpdateTradespersonCommandSchema.parse({
                  idempotencyKey: key,
                  expectedRevision: person.revision,
                  tradespersonId: person.id,
                  patch: {
                    ...fields,
                    phone: fields.phone ?? null,
                    insuranceExpiry: fields.insuranceExpiry ?? null,
                    rateNotes: fields.rateNotes ?? null,
                  },
                })
              : CreateTradespersonCommandSchema.parse({ ...fields, idempotencyKey: key });
            await businessCommand(
              transport,
              person ? "tradesperson.update" : "tradesperson.create",
              command,
              TradespersonSchema,
            );
            edit();
            records.refresh();
          });
        }}
      >
        <h3>{person ? "Edit " + person.name : "Add a subcontractor"}</h3>
        <div className="business-form-grid">
          <label>
            Name
            <input name="name" required defaultValue={person?.name} />
          </label>
          <label>
            Trades
            <input
              name="trades"
              placeholder="Plumbing, tiling"
              required
              defaultValue={person?.trades.join(", ")}
            />
          </label>
          <label>
            Phone
            <input name="phone" type="tel" defaultValue={person?.phone} />
          </label>
          <label>
            Insurance expiry
            <input name="expiry" type="date" defaultValue={person?.insuranceExpiry} />
          </label>
          <label>
            Certificates
            <textarea
              name="certs"
              defaultValue={person?.certificateNumbers
                .map((c) => c.scheme + ": " + c.number)
                .join("\n")}
              placeholder="Scheme: number, one per line"
            />
          </label>
          <label>
            Rates and terms
            <textarea name="rates" defaultValue={person?.rateNotes} />
          </label>
        </div>
        <Issue error={error} />
        <div className="business-actions">
          {person && (
            <button
              type="button"
              className="business-button"
              disabled={busy}
              onClick={() => edit()}
            >
              Cancel edit
            </button>
          )}
          <button className="business-button business-primary" disabled={busy}>
            Save subcontractor
          </button>
        </div>
      </form>
    </BusinessDialog>
  );
}
