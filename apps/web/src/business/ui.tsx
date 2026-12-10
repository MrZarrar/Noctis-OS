import { motion } from "motion/react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ARRIVE, SETTLED } from "../layout/motion.js";

export function BusinessPage({
  title,
  introduction,
  actions,
  children,
}: {
  title: string;
  introduction: string;
  actions: ReactNode;
  children: ReactNode;
}): JSX.Element {
  return (
    <motion.section className="business-page" initial={ARRIVE} animate={SETTLED}>
      <header className="business-page-heading">
        <div>
          <h1>{title}</h1>
          <p>{introduction}</p>
        </div>
        <div className="business-actions">{actions}</div>
      </header>
      {children}
    </motion.section>
  );
}

export function BusinessDialog({
  title,
  subtitle,
  close,
  children,
  wide = false,
}: {
  title: string;
  subtitle?: string | undefined;
  close: () => void;
  children: ReactNode;
  wide?: boolean;
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={heading}
      className={`business-dialog${wide ? " business-drawer" : ""}`}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <motion.div initial={ARRIVE} animate={SETTLED} className="business-dialog-content">
        <header className="business-dialog-heading">
          <div>
            <h2 id={heading}>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button className="business-button" type="button" onClick={close}>
            Close
          </button>
        </header>
        {children}
      </motion.div>
    </dialog>
  );
}

export function Issue({
  error,
  retry,
}: {
  error: string | undefined;
  retry?: () => void;
}): JSX.Element | null {
  if (!error) return null;
  return (
    <div className="business-issue" role="alert">
      {error}
      {retry && (
        <button type="button" className="business-button" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function useBusinessAction() {
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function run(work: () => Promise<void>): Promise<void> {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The change could not be saved.");
    } finally {
      active.current = false;
      setBusy(false);
    }
  }
  return { run, busy, error };
}

export function formText(form: FormData, key: string): string {
  const value = form.get(key);
  return typeof value === "string" ? value.trim() : "";
}

export function selectedValues(form: FormData, key: string): string[] {
  return form.getAll(key).filter((value): value is string => typeof value === "string");
}
