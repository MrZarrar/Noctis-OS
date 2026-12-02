import type { PalaceContents, PalaceEntry } from "@noctis/contracts";

/**
 * Réplique (the owner's French companion) owns these ids. The book holds the
 * expressions it publishes and the notes written here; the two archived
 * thoughts carry its settings and its health, so they stay out of every list.
 */
export const FRENCH_BOOK_ID = "019afe8d-e000-7cc0-87c7-94e3a18ba77a";
export const REPLIQUE_SETTINGS_ID = "019afe8d-e000-7cc0-87c7-94e3a18ba77b";
export const REPLIQUE_STATUS_ID = "019afe8d-e000-7cc0-87c7-94e3a18ba77c";
export const MANAGED_TAG = "palace-french-managed";

export const TUTOR_CHOICES = [
  { value: "off", label: "Off" },
  { value: "local", label: "Local model (LM Studio)" },
  { value: "codex:gpt-6-luna", label: "GPT-6 Luna (Codex)" },
  { value: "codex:gpt-6.1-terra", label: "GPT-6.1 Terra (Codex)" },
  { value: "codex:gpt-6.1-sol", label: "GPT-6.1 Sol (Codex)" },
  { value: "claude:claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
] as const;

/** What the model is used for. Google Translate handles everything else first. */
export const MODEL_USES = [
  { value: "context", label: "Explain subtitles in context" },
  { value: "notes", label: "Lines in my notes Google can't handle" },
  { value: "check", label: "Check Google's meanings before cards are made" },
  { value: "cards", label: "Write usage notes, prompts and variants on cards" },
] as const;

export type ModelUse = (typeof MODEL_USES)[number]["value"];
export type ModelUses = Record<ModelUse, boolean>;

export interface RepliqueSettings {
  tutor: string;
  deck: string;
  uses: ModelUses;
}

export interface RepliqueStatus {
  updatedAt?: string;
  tutor?: string;
  anki?: string;
  entries?: number;
  pending?: number;
  failed?: number;
  unresolved?: number;
}

function jsonBody(entry: PalaceEntry | undefined): Record<string, unknown> {
  if (entry === undefined) return {};
  try {
    const value: unknown = JSON.parse(entry.body);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** Unknown values fall back to the defaults Réplique itself uses. */
export function readSettings(entry: PalaceEntry | undefined): RepliqueSettings {
  const body = jsonBody(entry);
  const tutor = text(body.tutor);
  const saved =
    body.uses !== null && typeof body.uses === "object" && !Array.isArray(body.uses)
      ? (body.uses as Record<string, unknown>)
      : {};
  const uses = Object.fromEntries(
    MODEL_USES.map(({ value }) => [value, saved[value] !== false]),
  ) as ModelUses;
  return {
    tutor: TUTOR_CHOICES.some((choice) => choice.value === tutor) ? tutor : "",
    deck: text(body.deck),
    uses,
  };
}

export function readStatus(entry: PalaceEntry | undefined): RepliqueStatus | undefined {
  if (entry === undefined) return undefined;
  const body = jsonBody(entry);
  const status: RepliqueStatus = {};
  const updatedAt = text(body.updatedAt) || entry.updatedAt;
  if (updatedAt !== "") status.updatedAt = updatedAt;
  if (text(body.tutor) !== "") status.tutor = text(body.tutor);
  if (text(body.anki) !== "") status.anki = text(body.anki);
  for (const key of ["entries", "pending", "failed", "unresolved"] as const) {
    const value = count(body[key]);
    if (value !== undefined) status[key] = value;
  }
  return status;
}

export function settingsContents(settings: RepliqueSettings): PalaceContents {
  const body: Record<string, unknown> = { uses: settings.uses };
  if (settings.tutor !== "") body.tutor = settings.tutor;
  if (settings.deck.trim() !== "") body.deck = settings.deck.trim();
  return {
    kind: "thought",
    title: "Réplique settings",
    body: JSON.stringify(body),
    tags: ["replique-settings", MANAGED_TAG],
    sensitive: false,
    archived: true,
    connections: [],
  };
}

/** The same book Réplique creates, so whichever side gets there first is fine. */
export function frenchBookContents(): PalaceContents {
  return {
    kind: "book",
    title: "French",
    body: "Expressions from conversations and subtitles.",
    tags: ["french", MANAGED_TAG],
    sensitive: false,
    archived: false,
    connections: [],
  };
}

export function phraseNoteContents(body: string, now: Date): PalaceContents {
  const day = now.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  return {
    kind: "thought",
    title: `French phrases, ${day}`,
    body: body.trim(),
    tags: ["french"],
    bookId: FRENCH_BOOK_ID,
    sensitive: false,
    archived: false,
    connections: [],
  };
}

/** Réplique writes the French as the quote's title and the meaning as its first line. */
export function expression(entry: PalaceEntry): { french: string; meaning: string } {
  return {
    french: entry.title ?? entry.body.split("\n")[0] ?? "",
    meaning: entry.title === undefined ? "" : (entry.body.split("\n")[0] ?? ""),
  };
}

export function isPublishedExpression(entry: PalaceEntry): boolean {
  return entry.kind === "quote" && entry.tags.includes(MANAGED_TAG);
}

function ago(from: string, now: Date): string {
  const minutes = Math.round((now.getTime() - Date.parse(from)) / 60_000);
  if (!Number.isFinite(minutes)) return "at an unknown time";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${String(minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${String(hours)} h ago`;
  return `${String(Math.round(hours / 24))} days ago`;
}

/** One readable line per fact, for the health block beside the settings. */
export function describeStatus(status: RepliqueStatus | undefined, now: Date): string[] {
  if (status === undefined)
    return [
      "Réplique has not checked in yet. Start it on your PC and connect it to Noctis in its Connections dialog.",
    ];
  const lines: string[] = [];
  if (status.updatedAt !== undefined) {
    const stale = now.getTime() - Date.parse(status.updatedAt) > 15 * 60_000;
    lines.push(
      `Last checked in ${ago(status.updatedAt, now)}${stale ? ". It may not be running." : "."}`,
    );
  }
  if (status.anki !== undefined) lines.push(`Anki: ${status.anki}.`);
  const waiting: string[] = [];
  if (status.entries !== undefined) waiting.push(`${String(status.entries)} expressions`);
  if (status.pending) waiting.push(`${String(status.pending)} waiting to sync`);
  if (status.failed) waiting.push(`${String(status.failed)} failed`);
  if (waiting.length > 0) lines.push(`${waiting.join(", ")}.`);
  if (status.unresolved)
    lines.push(
      `${String(status.unresolved)} ${status.unresolved === 1 ? "note needs" : "notes need"} a meaning in the phrasebook.`,
    );
  return lines;
}
