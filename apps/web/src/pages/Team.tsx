import { Office, employeeName } from "@noctis/ui";
import type { BusinessRole, ModelRef } from "@noctis/contracts";
import { useId, useRef, useState } from "react";
import {
  deskActivity,
  giveToJarvis,
  loadActivity,
  loadTeam,
  loadOfficeModels,
  roleModel,
  officeModels,
  roleWork,
  runInNoctis,
  storeRoleModel,
  type RoleModel,
} from "../business/dashboard.js";
import { displayDate, displayTime, useBusinessRecords } from "../business/records.js";
import { BusinessPage, formText, Issue, useBusinessAction } from "../business/ui.js";
import type { CoreTransport } from "../transport/CoreTransport.js";
import "../business/records.css";
import "../business/dashboard.css";

export function Team({
  transport,
  roles,
  models,
  initialRole,
  version,
  onOpenThread,
  onOpenTodo,
}: {
  transport: CoreTransport | undefined;
  roles: readonly BusinessRole[];
  models: readonly ModelRef[];
  initialRole: string | undefined;
  version: number;
  onOpenThread: (id: string) => void;
  onOpenTodo: (id: string) => void;
}): JSX.Element {
  const records = useBusinessRecords(transport, loadTeam, version);
  const figures = useBusinessRecords(transport, loadOfficeModels, 0);
  const activity = useBusinessRecords(transport, loadActivity, version);
  const [selected, setSelected] = useState(initialRole ?? roles[0]?.id);
  const data = records.data;
  const desks = new Map(
    roles.map((role) => {
      const work = data && roleWork(role, data);
      return [
        role.id,
        {
          ...deskActivity(
            role,
            records.error ? undefined : work?.todos,
            activity.error ? undefined : activity.data,
          ),
          work,
        },
      ];
    }),
  );
  const refresh = () => {
    records.refresh();
    activity.refresh();
  };
  const choices = officeModels(models);

  return (
    <BusinessPage
      title="The office"
      introduction="Select someone to visit their desk. Select them again to see the whole office."
      actions={
        <button type="button" className="business-button business-quiet" onClick={refresh}>
          Refresh
        </button>
      }
    >
      <Issue error={records.error} retry={records.refresh} />
      {!records.error && activity.error && (
        <Issue error="Desk activity is unavailable." retry={activity.refresh} />
      )}
      {roles.length === 0 && <p className="business-muted">No team roles have been set up.</p>}
      {roles.length > 0 && !records.data && !records.error && (
        <p role="status" className="business-muted">
          Loading team activity…
        </p>
      )}
      <div className="business-dashboard office-layout">
        {roles.length > 0 && (
          <Office
            models={figures.data}
            roles={roles}
            selected={selected}
            activity={desks}
            initialZoom={initialRole === selected && !!selected}
            onSelect={setSelected}
          />
        )}
        {roles
          .filter((r) => r.id === selected)
          .map((role) => {
            const desk = desks.get(role.id);
            const work = desk?.work;
            const current = desk?.current;
            const task = work?.todos[0];
            const latest = work?.conversations[0];
            return (
              <article className="business-role" key={role.id} aria-label={role.name}>
                <header>
                  <h2>
                    {employeeName(role)} {role.character && <span>{role.name}</span>}
                  </h2>
                  <p>{role.summary}</p>
                </header>
                <section
                  className="office-activity"
                  data-state={desk?.state}
                  aria-label="Desk activity"
                  aria-live="polite"
                >
                  <div>
                    <strong>
                      <i className="office-light" />
                      {desk?.state === "Open" ? "Awaiting action" : desk?.state}
                    </strong>
                    {current && (
                      <time dateTime={current.startedAt}>
                        Since {displayTime(current.startedAt)}
                      </time>
                    )}
                  </div>
                  {current ? (
                    <button
                      type="button"
                      className="business-text-button"
                      onClick={() => onOpenThread(current.threadId)}
                    >
                      {current.request || "Open conversation"}
                    </button>
                  ) : desk?.state === "Open" && task ? (
                    <button
                      type="button"
                      className="business-text-button"
                      onClick={() => onOpenTodo(task.id)}
                    >
                      {task.text}
                    </button>
                  ) : desk?.state === "Idle" ? (
                    latest ? (
                      <button
                        className="business-text-button"
                        type="button"
                        onClick={() => onOpenThread(latest.id)}
                      >
                        Last active {displayTime(latest.lastActiveAt)}
                      </button>
                    ) : (
                      <p>Ready for an assignment.</p>
                    )
                  ) : (
                    <p>
                      {records.error || activity.error
                        ? "Refresh to check this desk."
                        : "Checking this desk..."}
                    </p>
                  )}
                </section>
                {transport && (
                  <RoleActions
                    role={role}
                    choices={choices}
                    transport={transport}
                    refresh={refresh}
                    onOpenThread={onOpenThread}
                  />
                )}
                {work && (
                  <div className="business-role-work">
                    <div>
                      <h3>Open to-dos</h3>
                      {work.todos.length ? (
                        <ul className="business-dashboard-list">
                          {work.todos.map(({ id, text }) => (
                            <li key={id}>
                              <button
                                className="business-text-button"
                                type="button"
                                onClick={() => onOpenTodo(id)}
                              >
                                {text}
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p>No open to-dos.</p>
                      )}
                    </div>
                    <div>
                      <h3>Recent conversations</h3>
                      {work.conversations.length ? (
                        <ul className="business-dashboard-list">
                          {work.conversations.map(({ id, title, preview, lastActiveAt }) => (
                            <li key={id} className="business-conversation-link">
                              <button
                                className="business-text-button"
                                type="button"
                                onClick={() => onOpenThread(id)}
                              >
                                {title || "Untitled conversation"}
                              </button>
                              <time dateTime={lastActiveAt}>{displayDate(lastActiveAt)}</time>
                              {preview && <span>{preview}</span>}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p>No recent conversations.</p>
                      )}
                    </div>
                  </div>
                )}
              </article>
            );
          })}
      </div>
    </BusinessPage>
  );
}

function RoleActions({
  role,
  choices,
  transport,
  refresh,
  onOpenThread,
}: {
  role: BusinessRole;
  choices: Record<string, string>;
  transport: CoreTransport;
  refresh: () => void;
  onOpenThread: (id: string) => void;
}): JSX.Element {
  const prompt = useId();
  const [chosen, setModel] = useState<string>();
  const model =
    chosen && Object.hasOwn(choices, chosen) ? chosen : roleModel(role, undefined, choices);
  const [notice, setNotice] = useState("");
  const { run, busy, error } = useBusinessAction();
  const assignment = useRef<{ text: string; key: string }>();
  const conversation = useRef<{ text: string; model: RoleModel; create: string; send: string }>();
  const actions =
    role.runner === "jarvis" ? (["jarvis", "noctis"] as const) : (["noctis", "jarvis"] as const);

  return (
    <form
      aria-label={`Give work to ${role.name}`}
      className="business-form business-role-form"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const action = submitter instanceof HTMLButtonElement ? submitter.value : role.runner;
        const text =
          action === "report"
            ? "Give me a short status report as " +
              role.name +
              ". Use the latest business data, open tasks and recent work. Include what changed, evidence, blockers and the next decision for me. Identify missing information. Read only."
            : formText(new FormData(form), "text");
        if (!text) return;
        void run(async () => {
          setNotice("");
          if (action === "jarvis") {
            if (assignment.current?.text !== text)
              assignment.current = { text, key: crypto.randomUUID() };
            await giveToJarvis(transport, role, text, assignment.current.key);
            assignment.current = undefined;
            form.reset();
            setNotice("Queued for Jarvis as a business to-do.");
            refresh();
            return;
          }
          const previous = conversation.current;
          if (previous?.text !== text || previous.model !== model) {
            conversation.current = {
              text,
              model,
              create: previous?.create ?? crypto.randomUUID(),
              send: crypto.randomUUID(),
            };
          }
          const keys = conversation.current;
          if (!keys) return;
          const id = await runInNoctis(transport, role.id, text, model, keys);
          conversation.current = undefined;
          form.reset();
          onOpenThread(id);
        });
      }}
    >
      <label className="business-form-field" htmlFor={prompt}>
        What should {role.name} do?
        <textarea
          rows={3}
          placeholder="Describe the outcome you need"
          id={prompt}
          name="text"
          required
          maxLength={1998 - role.name.length}
          disabled={busy}
        />
      </label>
      <div className="business-role-controls">
        <label className="business-form-field">
          Noctis model
          <select
            value={model}
            disabled={busy}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setModel(value);
              storeRoleModel(role.id, value);
            }}
          >
            {Object.entries(choices).map(([value, name]) => (
              <option value={value} key={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <div className="business-actions">
          <button
            type="submit"
            formNoValidate
            value="report"
            className="business-button"
            disabled={busy}
          >
            Status report
          </button>
          {actions.map((action) => (
            <button
              key={action}
              value={action}
              type="submit"
              className={`business-button${action === role.runner ? " business-primary" : ""}`}
              disabled={busy}
            >
              {action === "jarvis" ? "Give to Jarvis" : "Wake in Noctis"}
            </button>
          ))}
        </div>
      </div>
      <Issue error={error} />
      {notice && <p role="status">{notice}</p>}
    </form>
  );
}
