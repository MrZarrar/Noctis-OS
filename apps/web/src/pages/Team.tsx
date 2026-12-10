import type { BusinessRole } from "@noctis/contracts";
import { useId, useRef, useState } from "react";
import {
  giveToJarvis,
  loadTeam,
  roleModel,
  roleModels,
  roleWork,
  runInNoctis,
  storeRoleModel,
  type RoleModel,
} from "../business/dashboard.js";
import { displayDate, useBusinessRecords } from "../business/records.js";
import { BusinessPage, formText, Issue, useBusinessAction } from "../business/ui.js";
import type { CoreTransport } from "../transport/CoreTransport.js";
import "../business/records.css";
import "../business/dashboard.css";

export function Team({
  transport,
  roles,
  version,
  onOpenThread,
  onOpenTodo,
}: {
  transport: CoreTransport | undefined;
  roles: readonly BusinessRole[];
  version: number;
  onOpenThread: (id: string) => void;
  onOpenTodo: (id: string) => void;
}): JSX.Element {
  const records = useBusinessRecords(transport, loadTeam, version);

  return (
    <BusinessPage
      title="Team"
      introduction="See who handles each part of the business and give them work."
      actions={
        <button type="button" className="business-button business-quiet" onClick={records.refresh}>
          Refresh
        </button>
      }
    >
      <Issue error={records.error} retry={records.refresh} />
      {roles.length === 0 && <p className="business-muted">No team roles have been set up.</p>}
      {roles.length > 0 && !records.data && !records.error && (
        <p role="status" className="business-muted">
          Loading team activity…
        </p>
      )}
      <div className="business-dashboard">
        {roles.map((role) => {
          const work = records.data && roleWork(role, records.data);
          return (
            <article className="business-role" key={role.id} aria-label={role.name}>
              <header>
                <h2>{role.name}</h2>
                <p>{role.summary}</p>
              </header>
              {transport && (
                <RoleActions
                  role={role}
                  transport={transport}
                  refresh={records.refresh}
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
  transport,
  refresh,
  onOpenThread,
}: {
  role: BusinessRole;
  transport: CoreTransport;
  refresh: () => void;
  onOpenThread: (id: string) => void;
}): JSX.Element {
  const prompt = useId();
  const [model, setModel] = useState(() => roleModel(role));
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
        const text = formText(new FormData(form), "text");
        if (!text) return;
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const action = submitter instanceof HTMLButtonElement ? submitter.value : role.runner;
        void run(async () => {
          setNotice("");
          if (action === "jarvis") {
            if (assignment.current?.text !== text)
              assignment.current = { text, key: crypto.randomUUID() };
            await giveToJarvis(transport, role, text, assignment.current.key);
            assignment.current = undefined;
            form.reset();
            setNotice("Assigned to Jarvis.");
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
        <input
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
              const value = event.currentTarget.value as RoleModel;
              setModel(value);
              storeRoleModel(role.id, value);
            }}
          >
            {Object.entries(roleModels).map(([value, name]) => (
              <option value={value} key={value}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <div className="business-actions">
          {actions.map((action) => (
            <button
              key={action}
              value={action}
              type="submit"
              className={`business-button${action === role.runner ? " business-primary" : ""}`}
              disabled={busy}
            >
              {action === "jarvis" ? "Give to Jarvis" : "Run in Noctis"}
            </button>
          ))}
        </div>
      </div>
      <Issue error={error} />
      {notice && <p role="status">{notice}</p>}
    </form>
  );
}
