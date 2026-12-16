import {
  PALACE_WORK_KINDS,
  PalaceKindSchema,
  PalaceRoomSchema,
  UuidSchema,
} from "@noctis/contracts";
import type { PalaceContents, PalaceEntry, PalaceKind } from "@noctis/contracts";
import { useEffect, useState } from "react";

import { Chrome } from "../palace/scene/Chrome.js";
import type { SearchScope } from "../palace/scene/Chrome.js";
import { Collection } from "../palace/scene/Collection.js";
import { Desk } from "../palace/scene/Desk.js";
import { FrenchStudy } from "../palace/scene/FrenchStudy.js";
import { statusLabel } from "../palace/scene/groups.js";
import type { SaveState } from "../palace/scene/Desk.js";
import { PalaceScene } from "../palace/scene/PalaceScene.js";
import type { RoomId } from "../palace/scene/rooms.js";
import { ROOMS } from "../palace/scene/rooms.js";
import { usePalace } from "../palace/usePalace.js";
import type { CoreTransport } from "../transport/CoreTransport.js";

type Palace = ReturnType<typeof usePalace>;

function saveState(palace: Palace): SaveState {
  if (palace.pending) return { kind: "saving" };
  if (palace.conflict !== undefined) return { kind: "conflict" };
  if (palace.error !== undefined) return { kind: "failed", reason: `${palace.error}. Draft kept.` };
  if (palace.status === "")
    return palace.api.fixture
      ? { kind: "message", text: "LARP sample collection. Changes reset on refresh." }
      : { kind: "idle" };
  if (palace.status.startsWith("Draft saved")) return { kind: "draft" };
  if (palace.status.startsWith("Saved")) return { kind: "saved" };
  return { kind: "message", text: palace.status };
}

export function ThoughtPalace({
  transport,
  focusId,
  onLeave,
}: {
  transport: CoreTransport | undefined;
  focusId?: string;
  /** Absent in a panel, which already has the shell's own way out. */
  onLeave?: () => void;
}): JSX.Element {
  const linked = UuidSchema.safeParse(new URL(window.location.href).searchParams.get("entry"));
  const palace = usePalace(transport, focusId ?? (linked.success ? linked.data : undefined));
  const [room, setRoom] = useState<RoomId>("atrium");
  const [exploring, setExploring] = useState(true);
  const [openRequest, setOpenRequest] = useState(0);
  const [scope, setScope] = useState<SearchScope>("palace");
  const contents = palace.draft.command.contents;

  const french = room === "french";
  const searching = !french && palace.query.trim() !== "";
  const scoped = room !== "atrium" && (!searching || scope === "room");
  const dataRoom = PalaceRoomSchema.safeParse(room);
  const { setRoom: setDataRoom, setThisRoom } = palace;
  useEffect(() => {
    const parsed = PalaceRoomSchema.safeParse(room);
    if (parsed.success) setDataRoom(parsed.data);
    setThisRoom(scoped);
  }, [room, scoped, setDataRoom, setThisRoom]);

  const showCollection = !french && !exploring;
  const travel = (to: RoomId) => {
    palace.setQuery("");
    setScope("palace");
    setRoom(to);
    setExploring(true);
  };
  const open = (id: string) => {
    void palace.open(id);
    setOpenRequest((value) => value + 1);
  };
  const openId =
    palace.draft.command.expectedHash === undefined ? undefined : palace.draft.command.entryId;

  return (
    <section
      aria-label="Thought Palace"
      style={{ position: "relative", flex: 1, minHeight: 0, overflow: "hidden" }}
    >
      <PalaceScene
        room={room}
        onRoomChange={travel}
        entries={palace.entries}
        api={palace.api}
        onOpen={open}
        {...(palace.nextCursor ? { onMore: () => void palace.loadMore() } : {})}
        exploring={french ? false : exploring}
      >
        <Chrome
          roomName={ROOMS[room].name}
          query={palace.query}
          onQuery={palace.setQuery}
          scope={scope}
          onScope={setScope}
          exploring={french ? false : exploring}
          onExplore={setExploring}
          searchable={!french}
          scopable={room !== "atrium"}
          {...(onLeave === undefined ? {} : { onLeave })}
          {...(room === "atrium"
            ? {}
            : {
                onReturnToAtrium: () => {
                  travel("atrium");
                },
              })}
        />

        {showCollection && (
          <Collection
            title={
              searching ? "Search results" : room === "atrium" ? "All entries" : ROOMS[room].name
            }
            entries={palace.entries}
            {...(searching || !dataRoom.success ? {} : { room: dataRoom.data })}
            {...(openId === undefined ? {} : { openId })}
            onOpen={open}
            {...(palace.nextCursor === undefined
              ? {}
              : {
                  onMore: () => {
                    void palace.loadMore();
                  },
                })}
            dimmed={exploring}
            empty={searching ? "Nothing here matches that." : "This room is empty so far."}
          />
        )}

        {french && <FrenchStudy api={palace.api} dimmed={false} />}

        <Desk
          room={room}
          onCreate={palace.startNew}
          value={contents.body}
          onChange={(body) => {
            palace.update({ body });
          }}
          onSave={() => {
            void palace.save();
          }}
          state={saveState(palace)}
          dimmed={french}
          folio={{
            api: palace.api,
            id: palace.draft.command.entryId,
            files: contents.originals ?? [],
            uploads: palace.draft.command.uploads ?? [],
            transcript: contents.transcript ?? "",
            onTranscript: (transcript) => palace.update({ transcript }),
            change: (originals, uploads) =>
              palace.update(
                {
                  originals,
                  ...(originals.some((o) => o.role === "manuscript") &&
                  contents.refined === undefined &&
                  !PALACE_WORK_KINDS.includes(contents.kind)
                    ? { refined: true }
                    : {}),
                },
                false,
                uploads,
              ),
          }}
          disabled={palace.loadingEntry}
          allowEmptyBody={
            PALACE_WORK_KINDS.includes(contents.kind) && Boolean(contents.title?.trim())
          }
          {...(openId === undefined ? {} : { entryId: openId })}
          openRequest={openRequest}
          placeholder={
            contents.title ?? (openId === undefined ? "What is on your mind?" : "Your writing")
          }
          actions={<DeskActions palace={palace} />}
          details={<DeskDetails palace={palace} />}
        />
      </PalaceScene>
    </section>
  );
}

const LINK = {
  font: "400 13px/1 Georgia, 'Times New Roman', serif",
  color: "#6b5b43",
  background: "transparent",
  border: 0,
  cursor: "pointer",
  padding: "6px 2px",
} as const;

function DeskActions({ palace }: { palace: Palace }): JSX.Element {
  const saved = palace.draft.command.expectedHash !== undefined;

  return (
    <>
      {saved && (
        <button
          type="button"
          style={LINK}
          onClick={() => {
            void palace.startNew();
          }}
        >
          New thought
        </button>
      )}
      {saved && (
        <button
          type="button"
          style={LINK}
          disabled={palace.draft.dirty}
          onClick={() => {
            void palace.archiveOrRestore();
          }}
        >
          {palace.draft.command.contents.archived ? "Restore" : "Archive"}
        </button>
      )}
      {palace.conflict !== undefined && (
        <>
          <button type="button" style={LINK} onClick={palace.keepReviewedEdits}>
            Keep my version
          </button>
          <button
            type="button"
            style={LINK}
            onClick={() => {
              void palace.loadSaved();
            }}
          >
            Load the saved one
          </button>
        </>
      )}
      {palace.recoverable.map((value, index) => (
        <button
          key={value.draftId}
          type="button"
          style={LINK}
          onClick={() => {
            void palace.recover(value);
          }}
        >
          Recover draft {index + 1}
        </button>
      ))}
    </>
  );
}

const FIELD = { font: "inherit", padding: "5px 7px", maxWidth: "15rem" } as const;

const KIND_LABEL: Record<PalaceKind, string> = {
  thought: "thought",
  book: "book",
  film: "film",
  show: "show",
  quote: "quote",
  art: "art",
  letter: "letter",
};

function DeskDetails({ palace }: { palace: Palace }): JSX.Element {
  const contents = palace.draft.command.contents;
  const work = PALACE_WORK_KINDS.includes(contents.kind);

  const optional = (
    key: "title" | "author" | "bookId" | "location" | "readingLane",
    value: string,
  ): void => {
    const next = { ...contents };
    if (value === "") delete next[key];
    else next[key] = value;
    palace.update(next, true);
  };

  return (
    <>
      <label>
        Kind{" "}
        <select
          style={FIELD}
          value={contents.kind}
          onChange={(event) => {
            const next: PalaceContents = {
              ...contents,
              kind: PalaceKindSchema.parse(event.target.value),
            };
            if (!PALACE_WORK_KINDS.includes(next.kind)) {
              delete next.author;
              delete next.edition;
              delete next.readingStatus;
              delete next.readingLane;
            } else {
              next.readingStatus ??= "planned";
              delete next.bookId;
              delete next.refined;
            }
            if (next.kind === "quote" && next.bookId === undefined && palace.works[0] !== undefined)
              next.bookId = palace.works[0].id;
            palace.update(next, true);
          }}
        >
          {PalaceKindSchema.options.map((kind) => (
            <option
              key={kind}
              disabled={kind === "quote" && palace.works.length === 0}
              value={kind}
            >
              {KIND_LABEL[kind]}
            </option>
          ))}
        </select>
      </label>

      <label>
        Title{" "}
        <input
          style={FIELD}
          maxLength={200}
          required={work}
          value={contents.title ?? ""}
          onChange={(event) => {
            optional("title", event.target.value);
          }}
        />
      </label>

      <label>
        Tags{" "}
        <input
          style={FIELD}
          value={contents.tags.join(", ")}
          onChange={(event) => {
            palace.update({
              tags: event.target.value
                .split(",")
                .map((tag) => tag.trim())
                .filter(Boolean),
            });
          }}
        />
      </label>

      {work ? (
        <>
          <label>
            {contents.kind === "book"
              ? "Author"
              : contents.kind === "film"
                ? "Director"
                : "Creator"}{" "}
            <input
              style={FIELD}
              maxLength={200}
              value={contents.author ?? ""}
              onChange={(event) => {
                optional("author", event.target.value);
              }}
            />
          </label>
          <label>
            Status{" "}
            <select
              style={FIELD}
              value={contents.readingStatus ?? ""}
              onChange={(event) => {
                const next = { ...contents };
                if (event.target.value === "") delete next.readingStatus;
                else
                  next.readingStatus = event.target.value as NonNullable<
                    PalaceContents["readingStatus"]
                  >;
                palace.update(next, true);
              }}
            >
              <option value="">Unspecified</option>
              {(["planned", "reading", "paused", "finished"] as const).map((value) => (
                <option key={value} value={value}>
                  {statusLabel({ ...contents, readingStatus: value } as PalaceEntry)}
                </option>
              ))}
            </select>
          </label>
          <label>
            List{" "}
            <input
              style={FIELD}
              maxLength={100}
              value={contents.readingLane ?? ""}
              onChange={(event) => {
                optional("readingLane", event.target.value);
              }}
            />
          </label>
        </>
      ) : (
        <label>
          {contents.kind === "quote" ? "Source" : "About"}{" "}
          <select
            style={FIELD}
            required={contents.kind === "quote"}
            value={contents.bookId ?? ""}
            onChange={(event) => {
              optional("bookId", event.target.value);
            }}
          >
            <option value="">None</option>
            {palace.works.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.title} ({entry.kind})
              </option>
            ))}
          </select>
        </label>
      )}

      {contents.kind === "quote" && (
        <label>
          Page or chapter{" "}
          <input
            style={FIELD}
            maxLength={1000}
            value={contents.location ?? ""}
            onChange={(event) => {
              optional("location", event.target.value);
            }}
          />
        </label>
      )}

      {!work && contents.kind !== "quote" && (
        <label title="A polished piece, shown apart from jottings in the gallery">
          <input
            type="checkbox"
            checked={contents.refined === true}
            onChange={(event) => {
              const next = { ...contents };
              if (event.target.checked) next.refined = true;
              else delete next.refined;
              palace.update(next, true);
            }}
          />{" "}
          Refined
        </label>
      )}

      <label title={palace.unlocked ? undefined : "Unlock the Vault to mark writing sensitive"}>
        <input
          type="checkbox"
          disabled={!palace.unlocked}
          checked={contents.sensitive}
          onChange={(event) => {
            palace.update({ sensitive: event.target.checked });
          }}
        />{" "}
        Sensitive
      </label>

      <label>
        <input
          type="checkbox"
          checked={palace.archived}
          onChange={(event) => {
            palace.setArchived(event.target.checked);
          }}
        />{" "}
        Show archived
      </label>
    </>
  );
}
