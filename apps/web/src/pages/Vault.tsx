import {
  ATTACHMENT_MEDIA_TYPES,
  AttachmentRecordSchema,
  maxAttachmentBytes,
} from "@noctis/contracts";
import type { VaultSphereEdge, VaultSphereNode } from "@noctis/ui";
import { RecallSurface, VaultSphere, semantic, spacing, typography } from "@noctis/ui";
import type { RecallEvidenceView } from "@noctis/ui";
import { useCallback, useEffect, useState } from "react";
import { z } from "zod";

import type { WikiLinkResolver } from "../conversation/Markdown.js";
import { Markdown } from "../conversation/Markdown.js";
import { setBusinessTag } from "../core-client.js";
import { Page, buttonStyle, fieldStyle, glass } from "../layout/Page.js";
import { ActionButton, usePendingAction } from "../layout/ActionButton.js";
import type { CoreTransport } from "../transport/CoreTransport.js";

import type { VaultEdit } from "./VaultEdits.js";
import { VaultEditSchema, VaultEdits } from "./VaultEdits.js";
import type { Brief } from "./MemoryBrief.js";
import {
  BriefSchema,
  COPIED_KEY,
  MemoryBrief,
  coreChangedSinceCopy,
  coreFingerprint,
} from "./MemoryBrief.js";
import { VaultAttachments, attachRefusal, splitAttachments } from "./VaultAttachments.js";
import { VaultLock } from "./VaultLock.js";

/**
 * The dedicated Vault view (Section 7).
 *
 * Threads receives a focused recall Surface,
 * and this is where the whole graph lives. Arriving here from a recall carries
 * `focusId` and a return control, so the handoff is a round trip rather than a
 * one-way navigation that loses the objective.
 */

export const GraphSchema = z.object({
  nodes: z.array(
    z.object({
      id: z.string(),
      key: z.string(),
      name: z.string(),
      type: z.enum(["capture", "project", "person", "reference", "daily", "agent", "note"]),
      itemId: z.string().nullable(),
      path: z.string().nullable(),
      /** The note's frontmatter source, "dot" for notes Dot saved. */
      source: z.string().optional(),
      x: z.number().nullable(),
      y: z.number().nullable(),
      z: z.number().nullable(),
    }),
  ),
  edges: z.array(
    z.object({
      id: z.string(),
      source: z.string(),
      target: z.string(),
      type: z.string(),
      lifecycle: z.enum(["resolved", "unresolved"]),
    }),
  ),
  total: z.number(),
  /** The core says so rather than quietly returning a slice. See MAX_GRAPH_NODES. */
  truncated: z.boolean(),
});

export const StatusSchema = z.object({
  configured: z.boolean(),
  live: z.boolean(),
  writesEnabled: z.boolean(),
});

export const RecallSchema = z.object({
  entityIds: z.array(z.string()),
  evidence: z.array(
    z.object({
      itemId: z.string(),
      entityId: z.string(),
      path: z.string(),
      quote: z.string(),
      freshness: z.enum(["current", "stale", "unavailable", "unknown"]),
    }),
  ),
  freshness: z.enum(["current", "stale", "unavailable", "unknown"]),
});

export const NoteSchema = z.object({
  path: z.string(),
  title: z.string(),
  text: z.string(),
  source: z.string().optional(),
});
export const EditsSchema = z.object({ edits: z.array(VaultEditSchema) });

/** The opened node's note: being read, read, or a name nobody has written a note for. */
export type NoteState =
  | { kind: "reading" }
  | { kind: "note"; path: string; text: string; source?: string }
  | { kind: "none" }
  | { kind: "failed" };

let keySequence = 0;

function nextKey(): string {
  keySequence += 1;

  return `web-vault-${String(keySequence)}-${String(Date.now())}`;
}

export interface VaultProps {
  transport: CoreTransport | undefined;
  businessAvailable?: boolean;
  businessMode?: boolean;
  /** Set when arriving from a recall Surface. */
  focusId?: string;
  onReturn?: () => void;
}

export function firstDrawnHit(
  entityIds: readonly string[],
  nodes: readonly VaultSphereNode[],
): string | undefined {
  return entityIds.find((id) =>
    nodes.some(
      (node) =>
        node.id === id && node.x !== undefined && node.y !== undefined && node.z !== undefined,
    ),
  );
}

/** The entities whose note Dot added, by frontmatter source. */
export function dotNodeIds(
  nodes: ReadonlyArray<{ id: string; source?: string | undefined }>,
): Set<string> {
  return new Set(nodes.filter((node) => node.source === "dot").map((node) => node.id));
}

/** A small label for notes Dot saved. */
export function DotMark(): JSX.Element {
  return (
    <span style={{ fontSize: typography.scale.sm, color: typography.color.muted }}>
      Added by Dot
    </span>
  );
}

/** The notes Dot added, shown while the Dot filter is on. */
export function DotNotes({
  items,
  onOpen,
}: {
  items: ReadonlyArray<{ id: string; name: string }>;
  onOpen: (id: string) => void;
}): JSX.Element {
  return (
    <section aria-label="Notes added by Dot" style={{ ...glass, padding: spacing.lg, minWidth: 0 }}>
      <h2 style={{ margin: 0, fontSize: typography.scale.md }}>Added by Dot</h2>
      {items.length === 0 && (
        <p style={{ margin: 0, color: typography.color.muted }}>Dot has not added any notes yet.</p>
      )}
      {items.map((item) => (
        <div key={item.id} style={{ display: "flex", gap: spacing.sm, alignItems: "center" }}>
          <button type="button" onClick={() => onOpen(item.id)} style={buttonStyle}>
            {item.name}
          </button>
          <DotMark />
        </div>
      ))}
    </section>
  );
}

export function Vault({
  transport,
  businessAvailable = false,
  businessMode = false,
  focusId,
  onReturn,
}: VaultProps): JSX.Element {
  const scope = businessMode ? "?scope=business" : "";
  const [status, setStatus] = useState<z.infer<typeof StatusSchema>>();
  const [nodes, setNodes] = useState<readonly VaultSphereNode[]>([]);
  const [dotIds, setDotIds] = useState<ReadonlySet<string>>(new Set());
  const [onlyDot, setOnlyDot] = useState(false);
  const [edges, setEdges] = useState<readonly VaultSphereEdge[]>([]);
  const [focus, setFocus] = useState<string | undefined>(focusId);
  const [query, setQuery] = useState("");
  const [recall, setRecall] = useState<z.infer<typeof RecallSchema> & { query: string }>();
  const [error, setError] = useState<string>();
  const { pending: changing, error: commandError, run: change } = usePendingAction();
  const { pending: searching, error: searchError, run: find } = usePendingAction();
  const [notice, setNotice] = useState<string>();
  const [edits, setEdits] = useState<readonly VaultEdit[]>([]);
  const [truncated, setTruncated] = useState<{ shown: number; total: number }>();
  const [revision, setRevision] = useState(0);
  const [note, setNote] = useState<NoteState>();
  const [brief, setBrief] = useState<Brief>();
  const [copiedCore, setCopiedCore] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(COPIED_KEY);
    } catch {
      return null;
    }
  });

  useEffect(() => {
    setFocus(focusId);
  }, [focusId]);

  useEffect(() => {
    if (transport === undefined) {
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        const [statusResponse, graphResponse, editsResponse] = await Promise.all([
          transport.request("GET", `/vault${scope}`),
          transport.request("GET", `/vault/graph${scope}`),
          businessMode ? undefined : transport.request("GET", "/vault/edits"),
        ]);

        if (cancelled) {
          return;
        }

        const parsedStatus = StatusSchema.safeParse(statusResponse.body);
        const parsedGraph = GraphSchema.safeParse(graphResponse.body);
        const parsedEdits = EditsSchema.safeParse(editsResponse?.body);
        // Extra as well: no brief yet is a 404, and the page works without one.
        const briefResponse = businessMode
          ? undefined
          : await transport.request("GET", "/vault/brief").catch(() => undefined);
        if (cancelled) return;
        const parsedBrief = BriefSchema.safeParse(briefResponse?.body);
        setBrief(parsedBrief.success ? parsedBrief.data : undefined);

        if (!parsedStatus.success || !parsedGraph.success) {
          setError("The core returned a Vault shape that does not match its contract");
          return;
        }

        setStatus(parsedStatus.data);
        // The filed list is extra: the graph still draws without it.
        setEdits(parsedEdits.success ? parsedEdits.data.edits : []);
        setNodes(
          parsedGraph.data.nodes.map((node) => ({
            id: node.id,
            name: node.name,
            type: node.type,
            ...(node.x === null ? {} : { x: node.x }),
            ...(node.y === null ? {} : { y: node.y }),
            ...(node.z === null ? {} : { z: node.z }),
            path: node.path,
          })),
        );
        setDotIds(dotNodeIds(parsedGraph.data.nodes));
        setEdges(parsedGraph.data.edges);
        setTruncated(
          parsedGraph.data.truncated
            ? { shown: parsedGraph.data.nodes.length, total: parsedGraph.data.total }
            : undefined,
        );
        setError(undefined);
      } catch (failure: unknown) {
        if (!cancelled) {
          setError(failure instanceof Error ? failure.message : "could not read the Vault");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [transport, revision, scope, businessMode]);

  // The note is read from disk by the core each time a node opens, so the page
  // always shows the file as it is now, and nothing of it is stored.
  useEffect(() => {
    if (transport === undefined || focus === undefined) {
      setNote(undefined);
      return;
    }

    let cancelled = false;

    setNote({ kind: "reading" });
    void transport
      .request("GET", `/vault/notes/${encodeURIComponent(focus)}${scope}`)
      .then((response) => {
        const parsed = NoteSchema.safeParse(response.body);

        if (!cancelled) {
          setNote(
            response.status === 200 && parsed.success
              ? {
                  kind: "note",
                  path: parsed.data.path,
                  text: parsed.data.text,
                  ...(parsed.data.source === undefined ? {} : { source: parsed.data.source }),
                }
              : { kind: response.status === 404 ? "none" : "failed" },
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setNote({ kind: "failed" });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [transport, focus, revision, scope]);

  const focusedNode = nodes.find((node) => node.id === focus);

  const editCommand = useCallback(
    async (
      command: "undo_edit" | "apply_revision" | "decline_revision" | "promote_now" | "reindex",
      editId?: string,
    ) => {
      if (transport === undefined) {
        return;
      }

      await change(async () => {
        setNotice(undefined);
        const response = await transport.request("POST", `/commands/vault.${command}`, {
          idempotencyKey: nextKey(),
          ...(editId === undefined ? {} : { editId }),
        });

        if (response.status !== 200) {
          const body = response.body as { error?: { message?: unknown }; message?: unknown } | null;
          const message = body?.error?.message ?? body?.message;
          throw new Error(
            typeof message === "string" ? message : "The core refused the Vault change.",
          );
        }
        if (command === "promote_now") {
          const result = z
            .object({ notes: z.int().nonnegative(), turnId: z.string().optional() })
            .safeParse(response.body);
          if (!result.success || (result.data.notes > 0 && result.data.turnId === undefined)) {
            throw new Error(
              "The core returned a promotion result that does not match its contract.",
            );
          }
          setNotice(
            result.data.notes === 0
              ? "No inbox notes are waiting to be promoted."
              : `Promotion started for ${String(result.data.notes)} inbox ${result.data.notes === 1 ? "note" : "notes"}. Follow its progress in the Vault upkeep conversation.`,
          );
        } else {
          setNotice(
            {
              reindex: "Vault index updated.",
              undo_edit: "Vault edit undone.",
              apply_revision: "Revision applied.",
              decline_revision: "Revision declined.",
            }[command],
          );
        }
        setError(undefined);
        setRevision((current) => current + 1);
      });
    },
    [transport, change],
  );

  // Upload through the existing attachment route, then have the core file it into the Vault
  // and embed it in the open note. Nothing is stored in the browser.
  const attach = useCallback(
    async (file: File, notePath: string) => {
      if (transport?.upload === undefined) {
        return;
      }

      const upload = transport.upload;

      await change(async () => {
        setNotice(undefined);

        if (!(ATTACHMENT_MEDIA_TYPES as readonly string[]).includes(file.type)) {
          throw new Error(`${file.name} is a kind of file that cannot be attached.`);
        }

        if (file.size > maxAttachmentBytes(file.type)) {
          throw new Error(`${file.name} is larger than a file may be.`);
        }

        const uploaded = await upload(file);
        const record = AttachmentRecordSchema.safeParse(uploaded.body);

        if (uploaded.status !== 200 || !record.success) {
          throw new Error(`${file.name} did not upload (${String(uploaded.status)}).`);
        }

        const response = await transport.request("POST", "/commands/vault.attach", {
          idempotencyKey: nextKey(),
          path: notePath,
          attachmentId: record.data.id,
        });
        const edit = VaultEditSchema.safeParse(response.body);

        if (response.status !== 200 || !edit.success) {
          throw new Error("The core would not attach the file to that note.");
        }

        if (edit.data.status !== "applied") {
          throw new Error(attachRefusal(edit.data.reason ?? edit.data.status));
        }

        setNotice(`${file.name} attached.`);
        setRevision((current) => current + 1);
      });
    },
    [transport, change],
  );

  const search = useCallback(async () => {
    if (transport === undefined || query.trim() === "") {
      return;
    }

    await find(async () => {
      const response = await transport.request(
        "GET",
        `/vault/recall?query=${encodeURIComponent(query.trim())}&limit=10${businessMode ? "&scope=business" : ""}`,
      );

      const parsed = RecallSchema.safeParse(response.body);

      if (response.status === 200 && parsed.success) {
        setRecall({ ...parsed.data, query: query.trim() });
        setFocus(firstDrawnHit(parsed.data.entityIds, nodes));
        setError(undefined);
      } else {
        throw new Error("The core returned a recall that does not match its contract");
      }
    });
  }, [transport, query, nodes, find, businessMode]);

  return (
    <Page
      title="Vault"
      subtitle={<VaultStatus status={status} />}
      actions={
        <>
          {onReturn !== undefined && (
            <button type="button" onClick={onReturn} style={buttonStyle}>
              Return to the Objective
            </button>
          )}
          {!businessMode && (
            <ActionButton
              disabled={transport === undefined || changing}
              onAction={() => editCommand("promote_now")}
              pendingLabel="Starting..."
            >
              Promote now
            </ActionButton>
          )}
          <ActionButton
            disabled={transport === undefined || changing}
            onAction={() => editCommand("reindex")}
            pendingLabel="Indexing..."
          >
            Reindex
          </ActionButton>
        </>
      }
    >
      <div role="status" aria-live="polite" style={{ color: typography.color.muted }}>
        {notice}
      </div>
      {commandError !== undefined && (
        <p role="alert" style={{ color: semantic.error, margin: 0 }}>
          {commandError}
        </p>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
        style={{ display: "flex", gap: spacing.sm, alignItems: "center", maxWidth: 560 }}
      >
        <label style={{ display: "flex", alignItems: "center", gap: spacing.sm, flex: 1 }}>
          <span>Recall</span>
          <input
            value={query}
            placeholder="Ask the Vault what it knows"
            onChange={(event) => {
              setQuery(event.target.value);
            }}
            style={fieldStyle}
          />
        </label>
        <button
          type="submit"
          disabled={transport === undefined || searching || query.trim() === ""}
          aria-busy={searching}
          style={buttonStyle}
        >
          {searching ? "Searching..." : "Search"}
        </button>
      </form>
      {searchError !== undefined && (
        <p role="alert" style={{ color: semantic.error, margin: 0 }}>
          {searchError}
        </p>
      )}

      <VaultLock
        transport={transport}
        onChange={() => {
          setRecall(undefined);
          setRevision((current) => current + 1);
        }}
      />

      {recall !== undefined && (
        <div style={{ ...glass, padding: spacing.lg }}>
          <RecallSurface
            query={recall.query}
            freshness={recall.freshness}
            evidence={recall.evidence}
            onOpenInVault={(evidence: RecallEvidenceView) => {
              setFocus(evidence.entityId);
            }}
          />
        </div>
      )}

      {truncated !== undefined && (
        <p style={{ color: semantic.stale, margin: 0 }}>
          Showing {truncated.shown} of {truncated.total} notes — this Vault is larger than one graph
          read. Recall searches all of it.
        </p>
      )}

      <label style={{ display: "flex", alignItems: "center", gap: spacing.sm, minHeight: 44 }}>
        <input
          type="checkbox"
          checked={onlyDot}
          onChange={(event) => {
            setOnlyDot(event.target.checked);
          }}
        />
        Only notes added by Dot
      </label>

      {onlyDot && (
        <DotNotes items={nodes.filter((node) => dotIds.has(node.id))} onOpen={setFocus} />
      )}

      <VaultSphere
        nodes={onlyDot ? nodes.filter((node) => dotIds.has(node.id)) : nodes}
        edges={onlyDot ? edges.filter((e) => dotIds.has(e.source) && dotIds.has(e.target)) : edges}
        {...(focus === undefined ? {} : { focusId: focus })}
        onFocus={setFocus}
      />

      {note !== undefined &&
        focusedNode !== undefined &&
        (note.kind !== "note" || note.path === focusedNode.path) && (
          <VaultNote
            key={focusedNode.id}
            name={focusedNode.name}
            state={note}
            {...(transport?.contentUrl === undefined
              ? {}
              : {
                  fileUrl: (path: string) => transport.contentUrl?.(`/vault/files/${path}`) ?? "",
                })}
            {...(transport?.upload === undefined || note.kind !== "note"
              ? {}
              : {
                  onAttach: (file: File) => {
                    void attach(file, note.path);
                  },
                  attachDisabled: changing,
                })}
            {...(businessAvailable && transport !== undefined
              ? {
                  business: {
                    transport,
                    on: businessMode,
                    disabled: status?.writesEnabled === false || changing,
                    onChanged: (applied) => {
                      setNotice(
                        businessMode
                          ? "Note removed from business."
                          : applied
                            ? "Note added to business."
                            : "This note is already in business.",
                      );
                      if (businessMode) {
                        setFocus((current) => (current === focusedNode.id ? undefined : current));
                        setRecall(undefined);
                      }
                      setRevision((current) => current + 1);
                    },
                  },
                }
              : {})}
            openLink={(target) => {
              const key = target.toLowerCase();
              const node = nodes.find((n) => n.name.toLowerCase() === key);

              return node === undefined
                ? undefined
                : () => {
                    setFocus(node.id);
                  };
            }}
          />
        )}

      {!businessMode && brief !== undefined && (
        <MemoryBrief
          brief={brief}
          changed={coreChangedSinceCopy(brief.core, copiedCore)}
          onCopy={async () => {
            await navigator.clipboard.writeText(brief.core);
            const fingerprint = coreFingerprint(brief.core);
            try {
              window.localStorage.setItem(COPIED_KEY, fingerprint);
            } catch {
              // Private browsing: the copy worked, only the "changed since" marker is lost.
            }
            setCopiedCore(fingerprint);
          }}
        />
      )}

      {!businessMode && (
        <VaultEdits
          edits={edits}
          disabled={transport === undefined || changing}
          onUndo={(editId) => editCommand("undo_edit", editId)}
          onApply={(editId) => editCommand("apply_revision", editId)}
          onDecline={(editId) => editCommand("decline_revision", editId)}
        />
      )}

      {error !== undefined && (
        <p role="alert" style={{ color: semantic.error, margin: 0 }}>
          {error}
        </p>
      )}
    </Page>
  );
}

/** What the opened node's own note says, under the sphere. */
export function VaultNote({
  name,
  state,
  business,
  openLink,
  fileUrl,
  onAttach,
  attachDisabled,
}: {
  name: string;
  state: NoteState;
  business?: {
    transport: CoreTransport;
    on: boolean;
    disabled?: boolean;
    onChanged: (applied: boolean) => void;
  };
  openLink?: WikiLinkResolver;
  /** Where the core serves an attached file; absent when this client cannot show one. */
  fileUrl?: (path: string) => string;
  /** Absent when this client cannot upload, which hides the control. */
  onAttach?: (file: File) => void;
  attachDisabled?: boolean;
}): JSX.Element {
  const attached = state.kind === "note" ? splitAttachments(state.text) : undefined;

  return (
    <section aria-label={`Note: ${name}`} style={{ ...glass, padding: spacing.lg, minWidth: 0 }}>
      <h2 style={{ margin: 0, fontSize: typography.scale.md }}>{name}</h2>
      {state.kind === "note" && (
        <>
          <p style={{ margin: `2px 0 ${String(spacing.sm)}px`, color: typography.color.muted }}>
            {state.path}
            {state.source === "dot" && (
              <>
                {" · "}
                <DotMark />
              </>
            )}
          </p>
          {business !== undefined && (
            <ActionButton
              disabled={business.disabled === true}
              onAction={async () => {
                const response = await setBusinessTag(business.transport, state.path, !business.on);
                if (response.status !== 200) {
                  const body = response.body as { message?: string } | null;
                  throw new Error(body?.message ?? "The core refused the Vault change.");
                }
                const parsed = VaultEditSchema.array().parse(response.body);
                const edit = parsed[0];
                if (edit !== undefined && edit.status !== "applied") {
                  throw new Error(
                    `The business tag could not be changed (${edit.reason ?? edit.status}).`,
                  );
                }
                business.onChanged(edit !== undefined);
              }}
            >
              {business.on ? "Remove from business" : "Add to business"}
            </ActionButton>
          )}
          <div style={{ maxWidth: typography.measurePx, lineHeight: 1.55 }}>
            <Markdown
              text={attached?.text ?? state.text}
              {...(openLink === undefined ? {} : { wikiLinks: openLink })}
            />
          </div>
          <VaultAttachments
            files={attached?.files ?? []}
            {...(fileUrl === undefined ? {} : { fileUrl })}
            {...(onAttach === undefined ? {} : { onAttach })}
            {...(attachDisabled === undefined ? {} : { disabled: attachDisabled })}
          />
        </>
      )}
      {state.kind === "reading" && (
        <p style={{ margin: 0, color: typography.color.muted }}>Reading the note…</p>
      )}
      {state.kind === "none" && (
        <p style={{ margin: 0, color: typography.color.muted }}>
          No note has been written for {name} yet. Other notes link to it.
        </p>
      )}
      {state.kind === "failed" && (
        <p style={{ margin: 0, color: semantic.error }}>The core could not read this note.</p>
      )}
    </section>
  );
}

function VaultStatus({
  status,
}: {
  status: z.infer<typeof StatusSchema> | undefined;
}): JSX.Element {
  if (status === undefined) {
    return <span style={{ color: typography.color.muted }}>reading…</span>;
  }

  if (!status.configured) {
    return (
      <span style={{ color: semantic.stale }}>
        no Vault configured — set NOCTIS_VAULT_ROOT to a test Vault
      </span>
    );
  }

  return (
    <span style={{ color: typography.color.muted }}>
      {/* Both switches are reported, because both are off by default and both
          matter: a live Vault is read-only until Phase 14, and writes are a
          separate grant again. */}
      indexed · {status.live ? "live Vault" : "test Vault"} ·{" "}
      {status.writesEnabled ? "writes enabled" : "writes disabled"}
    </span>
  );
}
