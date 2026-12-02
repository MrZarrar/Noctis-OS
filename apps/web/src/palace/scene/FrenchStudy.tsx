import type { PalaceEntry } from "@noctis/contracts";
import { motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useState } from "react";

import type { PalaceApi } from "../api.js";
import { PalaceRequestError } from "../api.js";
import { newPalaceId } from "../drafts.js";
import type { RepliqueSettings } from "../french.js";
import {
  describeStatus,
  expression,
  FRENCH_BOOK_ID,
  frenchBookContents,
  isPublishedExpression,
  MODEL_USES,
  phraseNoteContents,
  readSettings,
  readStatus,
  REPLIQUE_SETTINGS_ID,
  REPLIQUE_STATUS_ID,
  settingsContents,
  TUTOR_CHOICES,
} from "../french.js";

async function readOptional(api: PalaceApi, id: string): Promise<PalaceEntry | undefined> {
  try {
    return await api.read(id);
  } catch (error) {
    if (error instanceof PalaceRequestError && error.status === 404) return undefined;
    throw error;
  }
}

const message = (error: unknown): string =>
  error instanceof Error ? error.message : "Something went wrong";

/**
 * The French room: a place to drop the phrases from today's chats, the
 * expressions Réplique has turned into cards, and Réplique's own settings.
 * Réplique reads and writes the same Palace entries, so nothing here talks to
 * it directly and it all works from the phone.
 */
export function FrenchStudy({ api, dimmed }: { api: PalaceApi; dimmed: boolean }): JSX.Element {
  const reduced = useReducedMotion() ?? false;
  const [notes, setNotes] = useState("");
  const [sending, setSending] = useState(false);
  const [noteResult, setNoteResult] = useState("");
  const [expressions, setExpressions] = useState<PalaceEntry[]>([]);
  const [recent, setRecent] = useState<PalaceEntry[]>([]);
  const [filter, setFilter] = useState("");
  const [settingsEntry, setSettingsEntry] = useState<PalaceEntry>();
  const [settings, setSettings] = useState<RepliqueSettings>(readSettings(undefined));
  const [statusEntry, setStatusEntry] = useState<PalaceEntry>();
  const [settingsResult, setSettingsResult] = useState("");
  const [savingSettings, setSavingSettings] = useState(false);
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async () => {
    try {
      const [book, settingsValue, statusValue] = await Promise.all([
        api.list({ bookId: FRENCH_BOOK_ID, limit: 200 }),
        readOptional(api, REPLIQUE_SETTINGS_ID),
        readOptional(api, REPLIQUE_STATUS_ID),
      ]);
      setExpressions(book.entries.filter(isPublishedExpression));
      setRecent(
        book.entries.filter((entry) => !isPublishedExpression(entry) && entry.kind === "thought"),
      );
      setSettingsEntry(settingsValue);
      setSettings(readSettings(settingsValue));
      setStatusEntry(statusValue);
      setLoadError("");
    } catch (error) {
      setLoadError(message(error));
    }
  }, [api]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [load]);

  const sendNotes = async (): Promise<void> => {
    if (notes.trim() === "") return;
    setSending(true);
    setNoteResult("");
    try {
      if ((await readOptional(api, FRENCH_BOOK_ID)) === undefined)
        await api.save({
          idempotencyKey: newPalaceId(),
          entryId: FRENCH_BOOK_ID,
          contents: frenchBookContents(),
        });
      await api.save({
        idempotencyKey: newPalaceId(),
        entryId: newPalaceId(),
        contents: phraseNoteContents(notes, new Date()),
      });
      setNotes("");
      setNoteResult("Saved. Réplique turns these into cards within a minute.");
      await load();
    } catch (error) {
      setNoteResult(`${message(error)}. Your phrases are still in the box.`);
    } finally {
      setSending(false);
    }
  };

  const saveSettings = async (): Promise<void> => {
    setSavingSettings(true);
    setSettingsResult("");
    try {
      const current = await readOptional(api, REPLIQUE_SETTINGS_ID);
      await api.save({
        idempotencyKey: newPalaceId(),
        entryId: REPLIQUE_SETTINGS_ID,
        contents: settingsContents(settings),
        ...(current === undefined ? {} : { expectedHash: current.contentHash }),
      });
      setSettingsResult("Saved. Réplique picks this up within a minute.");
      await load();
    } catch (error) {
      setSettingsResult(message(error));
    } finally {
      setSavingSettings(false);
    }
  };

  const query = filter.trim().toLocaleLowerCase("fr");
  const shown = expressions.filter((entry) =>
    `${entry.title ?? ""}\n${entry.body}`.toLocaleLowerCase("fr").includes(query),
  );
  const dirty =
    JSON.stringify(settings) !== JSON.stringify(readSettings(settingsEntry)) ||
    settingsEntry === undefined;

  return (
    <motion.div
      className="palace-french"
      animate={{ opacity: dimmed ? 0 : 1, y: dimmed ? 30 : 0 }}
      transition={{ duration: reduced ? 0 : 0.45, ease: [0.2, 0, 0, 1] }}
      style={{ pointerEvents: dimmed ? "none" : "auto" }}
    >
      <section className="palace-french-main" aria-label="French phrases">
        <form
          className="palace-french-dump"
          onSubmit={(event) => {
            event.preventDefault();
            void sendNotes();
          }}
        >
          <label htmlFor="french-notes">Phrases from today</label>
          <textarea
            id="french-notes"
            lang="fr"
            value={notes}
            onChange={(event) => {
              setNotes(event.target.value);
            }}
            placeholder={"Je te tiens au courant = I'll keep you posted\nÇa te dit ?"}
            rows={4}
          />
          <div className="palace-french-row">
            <span className="palace-french-hint">
              One per line. Add a meaning after an equals sign if you know it.
            </span>
            <button
              type="submit"
              className="palace-french-primary"
              disabled={sending || notes.trim() === ""}
            >
              {sending ? "Saving" : "Save phrases"}
            </button>
          </div>
          {noteResult !== "" && <p className="palace-french-result">{noteResult}</p>}
        </form>

        <div className="palace-french-list-head">
          <h2>
            Expressions <span>{expressions.length}</span>
          </h2>
          <input
            type="search"
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
            }}
            placeholder="Find an expression"
            aria-label="Find an expression"
          />
        </div>
        <ul className="palace-french-list">
          {shown.length === 0 && (
            <li className="palace-french-empty">
              {expressions.length === 0
                ? "Nothing yet. Phrases you save here and subtitles you capture appear once Réplique has made their cards."
                : "No expression matches that."}
            </li>
          )}
          {shown.map((entry) => {
            const { french, meaning } = expression(entry);
            return (
              <li key={entry.id}>
                <span lang="fr">{french}</span>
                <span>{meaning}</span>
              </li>
            );
          })}
        </ul>
        {recent.length > 0 && (
          <p className="palace-french-hint">
            {recent.length} {recent.length === 1 ? "note" : "notes"} saved here, latest{" "}
            {new Date(recent[0]?.createdAt ?? "").toLocaleDateString("en-GB", {
              day: "numeric",
              month: "short",
            })}
            .
          </p>
        )}
      </section>

      <aside className="palace-french-side" aria-label="Réplique">
        <h2>Réplique</h2>
        <div className="palace-french-status" role="status">
          {describeStatus(readStatus(statusEntry), new Date()).map((line) => (
            <p key={line}>{line}</p>
          ))}
          {loadError !== "" && <p>{loadError}</p>}
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void saveSettings();
          }}
        >
          <label>
            Model for cards and rough notes
            <select
              value={settings.tutor}
              onChange={(event) => {
                setSettings({ ...settings, tutor: event.target.value });
              }}
            >
              <option value="">As set on the PC</option>
              {TUTOR_CHOICES.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="palace-french-uses" disabled={settings.tutor === "off"}>
            <legend>Use the model to</legend>
            {MODEL_USES.map((use) => (
              <label key={use.value} className="palace-french-check">
                <input
                  type="checkbox"
                  checked={settings.uses[use.value]}
                  onChange={(event) => {
                    setSettings({
                      ...settings,
                      uses: { ...settings.uses, [use.value]: event.target.checked },
                    });
                  }}
                />
                {use.label}
              </label>
            ))}
          </fieldset>
          <label>
            Anki deck
            <input
              value={settings.deck}
              placeholder="Réplique"
              maxLength={100}
              onChange={(event) => {
                setSettings({ ...settings, deck: event.target.value });
              }}
            />
          </label>
          <p className="palace-french-hint">
            Google Translate answers first. Codex and Claude models run on your subscriptions
            through the PC Réplique runs on.
          </p>
          <button
            type="submit"
            className="palace-french-primary"
            disabled={savingSettings || !dirty}
          >
            {savingSettings ? "Saving" : "Save settings"}
          </button>
          {settingsResult !== "" && <p className="palace-french-result">{settingsResult}</p>}
        </form>
      </aside>
    </motion.div>
  );
}
