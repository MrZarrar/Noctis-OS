/**
 * Which approval the panel's keys and buttons act on. Deciding takes two
 * presses, so a paddle knocked mid-game never approves anything by itself.
 */

export type GlanceKey = "next" | "approve" | "decline";
export type Verdict = Exclude<GlanceKey, "next">;

export interface Choice {
  picked?: string;
  armed?: { id: string; action: Verdict; at: number };
}

export interface Choosable {
  approvalId: string;
  canApprove: boolean;
}

/** Sooner than this is a bounce or a double click, not a second thought. */
const BOUNCE_MS = 400;
export const ARMED_MS = 6000;

export function pickedOf<Row extends Choosable>(
  choice: Choice,
  rows: readonly Row[],
): Row | undefined {
  return rows.find((row) => row.approvalId === choice.picked) ?? rows[0];
}

export function press(
  choice: Choice,
  key: GlanceKey,
  rows: readonly Choosable[],
  now: number,
): { choice: Choice; send?: { id: string; action: Verdict } } {
  const row = pickedOf(choice, rows);
  if (row === undefined) return { choice: {} };
  const picked = row.approvalId;
  if (key === "next") {
    return { choice: { picked: rows[(rows.indexOf(row) + 1) % rows.length]!.approvalId } };
  }
  if (key === "approve" && !row.canApprove) return { choice: { picked } };
  const armed = choice.armed;
  const waited = armed === undefined ? 0 : now - armed.at;
  if (armed?.id === picked && armed.action === key && waited >= BOUNCE_MS && waited <= ARMED_MS) {
    return { choice: { picked }, send: { id: picked, action: key } };
  }
  return { choice: { picked, armed: { id: picked, action: key, at: now } } };
}
