import { useEffect, useRef, useState } from "react";

import type { CoreTransport } from "../transport/CoreTransport.js";
import { ARMED_MS, pickedOf, press, type Choice, type GlanceKey } from "./choice.js";
import type { NeedRow } from "./model.js";

export type ApprovalRow = NeedRow & { approvalId: string; canApprove: boolean; summary: string };

export const approvalsOf = (needs: readonly NeedRow[]): ApprovalRow[] =>
  needs.filter((row): row is ApprovalRow => row.approvalId !== undefined);

/**
 * Approving and declining from the panel. Keys arrive as events from the window
 * (`crates/noctis-window`), which hears them while a game has the focus.
 */
export function useDecide(
  transport: CoreTransport | undefined,
  rows: readonly ApprovalRow[],
  now: number,
) {
  const [choice, setChoice] = useState<Choice>({});
  const [said, setSaid] = useState<string>();
  const latest = useRef({ choice, rows, transport });
  latest.current = { choice, rows, transport };

  const act = useRef((key: GlanceKey, id?: string): void => {
    const { choice: before, rows: open, transport: core } = latest.current;
    const from = id === undefined ? before : { ...before, picked: id };
    const result = press(from, key, open, Date.now());
    latest.current.choice = result.choice;
    setChoice(result.choice);
    setSaid(undefined);
    const send = result.send;
    if (send === undefined || core === undefined) return;
    const name = send.action === "approve" ? "authority.confirm" : "authority.decline";
    const failed = () => setSaid("Noctis did not take that. Open Approvals.");
    core
      .request("POST", `/commands/${name}`, {
        idempotencyKey: `glance-${send.action}-${send.id}-${String(Date.now())}`,
        requestId: send.id,
      })
      .then((response) => {
        if (response.status === 200) {
          setSaid(send.action === "approve" ? "Approved" : "Declined");
        } else failed();
      }, failed);
  }).current;

  useEffect(() => {
    const onKey = (event: Event): void => {
      const key = (event as CustomEvent<unknown>).detail;
      if (key === "next" || key === "approve" || key === "decline") act(key);
    };
    window.addEventListener("noctis-glance-key", onKey);
    return () => window.removeEventListener("noctis-glance-key", onKey);
  }, [act]);

  useEffect(() => {
    if (said === undefined) return;
    const timer = setTimeout(() => setSaid(undefined), 4000);
    return () => clearTimeout(timer);
  }, [said]);

  const picked = pickedOf(choice, rows);
  const armed =
    choice.armed !== undefined &&
    choice.armed.id === picked?.approvalId &&
    now - choice.armed.at <= ARMED_MS
      ? choice.armed.action
      : undefined;
  return { picked, armed, said, act };
}

/** What is about to be decided, in full, over the middle of the panel. */
export function Confirm({ row, action }: { row: ApprovalRow; action: "approve" | "decline" }) {
  return (
    <div className="glance-confirm" role="alertdialog" aria-label={`Confirm ${action}`}>
      <small>{row.detail}</small>
      <strong>{row.summary}</strong>
      <span>{`Press ${action} again`}</span>
    </div>
  );
}
