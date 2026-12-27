import type { ConversationalIdentityId, RuntimeItem } from "@noctis/contracts";
import {
  ApprovalSurface,
  IDENTITY_PROFILES,
  NavIcon,
  corner,
  depth,
  identityAccent,
  material,
  semantic,
  spacing,
  typography,
} from "@noctis/ui";
import type { MotionStyle } from "motion/react";
import { motion } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { AutoContinue } from "../conversation/AutoContinue.js";
import { Markdown } from "../conversation/Markdown.js";
import { editorRootLabel, visibleEditorMessage } from "../editor/editor-session.js";
import { MarkdownFiles } from "../conversation/MarkdownFiles.js";
import { PromptForm, lastRun, modelLabel } from "../conversation/PromptForm.js";
import { ThreadStatus } from "./ThreadStatus.js";
import type {
  ConversationState,
  RuntimeRootOption,
  Turn,
} from "../conversation/useConversation.js";
import { useIsMobile } from "../layout/useIsMobile.js";
import type { ARRIVE } from "../layout/motion.js";
import { SETTLED, entrance, useArrivals } from "../layout/motion.js";
import { PanelTray, PanelSheet, usePanelSheet } from "./PanelTray.js";
import { ThreadPanels, useThreadPanels, pagePanelContext } from "./ThreadPanels.js";
import { AddPanel } from "./AddPanel.js";
import { CompanionColumn } from "./CompanionColumn.js";
import type { SurfaceContext } from "../surfaces/renderers.js";
import { Page, buttonStyle, glass } from "../layout/Page.js";
import { usePendingAction } from "../layout/ActionButton.js";
import { sentFiles } from "../conversation/last-exchange.js";
import { useBackLayer } from "../navigation/back.js";
import type { CoreTransport } from "../transport/CoreTransport.js";
import { ProductivityReceipt, type OpenProductivity } from "./ProductivityReceipt.js";
import { BeforeNoctis } from "./BeforeNoctis.js";
import { Conversations } from "./Conversations.js";
import { AgentQuestions, questionsOf } from "./AgentQuestions.js";
import { conversationLabel, pinnedTo } from "./conversations-view.js";
import type { FileTarget } from "./files-view.js";
import { locateInRoots } from "./files-view.js";
import { AgentMap } from "./AgentMap.js";
import { ExchangeOutputs } from "./ExchangeOutputs.js";
import {
  activeConversationTurn,
  isTurnRunning,
  messageTime,
  steeringLabel,
  turnActivity,
  turnTiming,
} from "./turn-activity.js";

/** How near the end still counts as being at it: a thumb rarely lands on the last pixel. */
const FOLLOW_SLACK_PX = 80;

/** The box a page scrolls in: the nearest ancestor that scrolls. */
function scrollerOf(element: HTMLElement | null): HTMLElement | undefined {
  for (let box = element?.parentElement; box != null; box = box.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(box).overflowY)) {
      return box;
    }
  }

  return undefined;
}

export interface ThreadsProps {
  onOpenProductivity?: OpenProductivity;
  renderPage?: SurfaceContext["renderPage"];
  onOpenInVault?: (entityId: string) => void;
  identityId: ConversationalIdentityId;
  conversation: ConversationState;
  /** Absent in a browser with no core configured; the prompt is then disabled. */
  connected: boolean;
  /**
   * Whether the free thread is showing instead of the active Objective's.
   * Both absent means there is no active Objective, so there is nothing to
   * switch between and no control is drawn.
   */
  freeThread?: boolean;
  onUseFreeThread?: (free: boolean) => void;
  /** Switches between Vesper and Jester from the composer. */
  onSwitchIdentity?: (identityId: ConversationalIdentityId) => void;
  /** Opens a thread an agent delegated to, or (undefined) goes back to the identity's own. */
  onOpenThread?: (threadId: string | undefined) => void;
  /** Opens a file a turn wrote in Files. Absent, the files are listed but not offered. */
  onOpenFile?: (target: FileTarget<RuntimeRootOption>) => void;
  /** For the conversation list. Absent, there is no list to open. */
  transport?: CoreTransport | undefined;
  /** A one-shot request from the tab (list) or a direct link (conversation). */
  openList?: boolean | undefined;
  onListHandled?: () => void;
  /** Business mode: the conversation list shows the business's conversations only. */
  businessMode?: boolean;
}

/**
 * The files a turn wrote that Files can open: inside a folder its PC shares,
 * once each, in the order they were written.
 */
function writtenFiles(
  turn: Turn,
  roots: readonly RuntimeRootOption[],
): Array<FileTarget<RuntimeRootOption>> {
  const nodeId = turn.nodeId;

  if (nodeId === undefined) {
    return [];
  }

  const seen = new Set<string>();

  return turn.items
    .flatMap((item) =>
      item.kind === "file_change" && item.status === "completed" ? item.paths : [],
    )
    .flatMap((path) => {
      const target = locateInRoots(path, nodeId, roots);
      const key = target === undefined ? "" : `${target.root.grantId}:${target.relativePath}`;

      if (target === undefined || seen.has(key)) {
        return [];
      }

      seen.add(key);
      return [target];
    });
}

const listStyle = { listStyle: "none", margin: 0, padding: 0, display: "grid" } as const;

const mono = {
  fontFamily: typography.monoFamily,
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
} as const;

/** Read by a screen reader, so "You: hello" is announced as one sentence. */
const spoken = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
} as const;

/**
 * One thing the runtime did, in a line. Text says what happened; nothing is
 * inferred. Exported because Missions shows the same items outside the
 * conversation, and two renderings of an item would eventually disagree.
 */
export function ItemRow({
  item,
  outputUrl,
}: {
  item: RuntimeItem;
  outputUrl?: ((attachmentId: string) => string) | undefined;
}): JSX.Element {
  switch (item.kind) {
    case "agent_message":
      // The committed message lists itself under Messages; here only its status.
      return <span>message · {item.status}</span>;
    case "command":
      return (
        <div style={{ minWidth: 0 }}>
          <span>
            {item.description ?? "command"} · {item.status}
            {item.exitCode !== undefined && ` (exit ${String(item.exitCode)})`}
          </span>
          <details style={{ minWidth: 0 }}>
            <summary style={{ cursor: "pointer", color: typography.color.muted }}>
              {item.output === undefined ? "Command" : "Command and output"}
            </summary>
            <pre style={{ ...mono, margin: 0 }}>{item.command}</pre>
            {item.output !== undefined && (
              <pre style={{ ...mono, margin: 0, color: typography.color.muted }}>{item.output}</pre>
            )}
          </details>
        </div>
      );
    case "file_change":
      return (
        <span>
          file change · {item.status} · {item.paths.join(", ")}
          {item.summary === undefined ? "" : ` — ${item.summary}`}
        </span>
      );
    case "tool_call":
      return (
        <span>
          tool · {item.status} · {item.tool}
          {item.output !== undefined && (
            <>
              {" → "}
              <code style={mono}>{item.output}</code>
            </>
          )}
        </span>
      );
    case "proposal":
      return (
        <span>
          proposal · {item.status} · {item.proposal.kind}
          {item.proposal.kind === "objective"
            ? `: ${item.proposal.title}`
            : item.proposal.kind === "preference"
              ? `: ${item.proposal.bullet}`
              : item.proposal.kind === "surface"
                ? `: ${item.proposal.surfaceKind}`
                : item.proposal.kind === "reminder"
                  ? `: ${item.proposal.text}`
                  : item.proposal.kind === "note"
                    ? `: ${item.proposal.title}`
                    : item.proposal.kind === "task"
                      ? `: ${item.proposal.name}`
                      : item.proposal.kind === "task_action"
                        ? `: ${item.proposal.action}`
                        : item.proposal.kind === "inbox_note"
                          ? `: ${item.proposal.title}`
                          : `: ${item.proposal.path}`}
        </span>
      );
    case "sub_agent":
      return (
        <span>
          sub-agent · {item.status} · {item.label}
        </span>
      );
    case "output":
      return (
        <span style={{ display: "grid", gap: spacing.xs }}>
          <span>
            output · {item.mediaType}
            {item.path === undefined ? "" : ` · ${item.path}`}
          </span>
          {item.attachmentId !== undefined && outputUrl !== undefined && (
            <a href={outputUrl(item.attachmentId)} target="_blank" rel="noreferrer">
              {item.mediaType.startsWith("image/") ? (
                <img
                  src={outputUrl(item.attachmentId)}
                  alt={item.path ?? "generated image"}
                  loading="lazy"
                  style={{ maxWidth: "100%", maxHeight: 480, borderRadius: corner.sm }}
                />
              ) : (
                `Open or download ${item.path ?? "output"}`
              )}
            </a>
          )}
        </span>
      );
  }
}

function TurnRow({
  transport,
  onOpenProductivity,
  turn,
  onCancel,
  stopping,
  connected,
  outputUrl,
  written,
  onOpenFile,
  arriving,
  answerable,
  onAnswer,
  now,
}: {
  transport: CoreTransport | undefined;
  onOpenProductivity: OpenProductivity | undefined;
  turn: Turn;
  onCancel: () => void;
  stopping: boolean;
  connected: boolean;
  outputUrl: ((attachmentId: string) => string) | undefined;
  written: ReadonlyArray<FileTarget<RuntimeRootOption>>;
  onOpenFile: ((target: FileTarget<RuntimeRootOption>) => void) | undefined;
  arriving: typeof ARRIVE | false;
  answerable: boolean;
  onAnswer: (text: string) => void;
  now: number;
}): JSX.Element {
  const running = turn.status === "queued" || turn.status === "running";
  const outputs = turn.items.filter((item) => item.kind === "output");
  const rawItems = turn.items.filter((item) => item.kind !== "output");
  const agents = turn.items.filter(
    (item): item is Extract<RuntimeItem, { kind: "sub_agent" }> => item.kind === "sub_agent",
  );
  const activity = running ? turnActivity(turn.items, turn.model.providerId) : undefined;

  return (
    <motion.li
      initial={arriving}
      animate={SETTLED}
      data-entry="turn"
      data-turn-status={turn.status}
      style={{
        border: `1px solid ${material.border}`,
        borderLeft: `2px solid ${running ? identityAccent.vesper.primary : material.highlight}`,
        borderRadius: corner.md,
        padding: `${String(spacing.sm)}px ${String(spacing.md)}px`,
        display: "grid",
        gap: spacing.xs,
        minWidth: 0,
        background: `var(--glass-field, ${material.fill})`,
        font: `${String(typography.scale.xs)}px/1.5 ${typography.family}`,
        color: typography.color.muted,
      }}
    >
      <p
        style={{
          margin: 0,
          display: "flex",
          flexWrap: "wrap",
          gap: spacing.sm,
          alignItems: "center",
        }}
      >
        <span style={{ color: typography.color.muted, minWidth: 0 }}>
          {turnTiming(turn, now)}
          {turn.failureReason === undefined ? "" : ` — ${turn.failureReason}`}
        </span>
        <span style={{ flex: 1 }} />
        {running && turn.jobId !== undefined && (
          <button
            type="button"
            disabled={!connected || stopping}
            aria-busy={stopping}
            onClick={onCancel}
            style={buttonStyle}
          >
            {stopping ? "Stopping..." : "Stop"}
          </button>
        )}
      </p>
      {activity !== undefined && <p style={{ margin: 0, overflowWrap: "anywhere" }}>{activity}</p>}
      {turn.items
        .filter((item) => item.kind === "proposal")
        .map((item) => (
          <ProductivityReceipt
            key={item.itemId}
            item={item}
            transport={transport}
            onOpen={onOpenProductivity}
          />
        ))}
      {turn.items.map((item) => {
        const questions = questionsOf(item);

        return (
          questions !== undefined && (
            <AgentQuestions
              key={item.itemId}
              questions={questions}
              answerable={answerable}
              onAnswer={onAnswer}
            />
          )
        );
      })}
      {agents.length > 0 && (
        <ul aria-label="Sub-agents" style={{ ...listStyle, gap: spacing.xs, minWidth: 0 }}>
          {agents.map((item) => (
            <li
              key={item.itemId}
              data-item-status={item.status}
              style={{ display: "flex", gap: spacing.sm, alignItems: "baseline", minWidth: 0 }}
            >
              <span
                aria-hidden
                style={{
                  width: 8,
                  height: 8,
                  flexShrink: 0,
                  borderRadius: "50%",
                  background:
                    item.status === "in_progress"
                      ? identityAccent.vesper.primary
                      : item.status === "completed"
                        ? semantic.success
                        : semantic.error,
                }}
              />
              <span style={{ color: typography.color.primary }}>{item.label}</span>
              <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>
                {item.status === "in_progress" ? (item.activity ?? "working") : item.status}
              </span>
            </li>
          ))}
        </ul>
      )}
      {outputs.length > 0 && (
        <ul aria-label="Outputs" style={{ ...listStyle, gap: spacing.xs, minWidth: 0 }}>
          {outputs.map((item) => (
            <li key={item.itemId} data-item-kind={item.kind} data-item-status={item.status}>
              <ItemRow item={item} outputUrl={outputUrl} />
            </li>
          ))}
        </ul>
      )}
      {written.length > 0 && onOpenFile !== undefined && (
        <ul
          aria-label="Files written"
          style={{ ...listStyle, gap: spacing.xs, minWidth: 0, gridAutoFlow: "row" }}
        >
          {written.map((target) => (
            <li key={`${target.root.grantId}:${target.relativePath}`}>
              <button
                type="button"
                title={target.relativePath}
                onClick={() => onOpenFile(target)}
                style={{
                  ...buttonStyle,
                  maxWidth: "100%",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                Open {target.relativePath.split("/").at(-1)}
              </button>
            </li>
          ))}
        </ul>
      )}
      <details style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <summary style={{ minHeight: 44, lineHeight: "44px", cursor: "pointer" }}>Details</summary>
        <p style={{ margin: 0 }}>{modelLabel(turn.model)}</p>
        {rawItems.length > 0 && (
          <ul aria-label="Turn items" style={{ ...listStyle, gap: spacing.xs, minWidth: 0 }}>
            {rawItems.map((item) => (
              <li key={item.itemId} data-item-kind={item.kind} data-item-status={item.status}>
                <ItemRow item={item} outputUrl={outputUrl} />
              </li>
            ))}
          </ul>
        )}
      </details>
    </motion.li>
  );
}

type Message = ConversationState["messages"][number];
type Approval = ConversationState["pendingApprovals"][number];

type Entry =
  | { kind: "message"; at: string; message: Message }
  | { kind: "partial"; at: string; message: Message }
  | { kind: "turn"; at: string; turn: Turn }
  | { kind: "approval"; at: string; approval: Approval };

/**
 * One conversation in the order it happened.
 *
 * Messages, turns and approvals were three stacked lists, so the newest reply
 * sat at the top of the page and a turn's raw command output sat at the bottom
 * beside the prompt box — the first live run made that unreadable within three
 * exchanges. Merging on timestamp puts each turn's work between the question
 * that caused it and the answer it produced, and puts the newest thing nearest
 * the input, which is where a conversation belongs.
 */
function timelineOf(
  messages: readonly Message[],
  turns: readonly Turn[],
  approvals: readonly Approval[],
  partialReplies: ReadonlyMap<string, string>,
): Entry[] {
  return [
    ...messages.map((message): Entry => ({ kind: "message", at: message.createdAt, message })),
    ...[...partialReplies].flatMap(([id, body]): Entry[] => {
      const turn = turns.find(
        (turn) => turn.jobId !== undefined && id.startsWith(`${turn.jobId}:`),
      );
      if (turn === undefined) return [];
      const at = turn.completedAt ?? turn.startedAt;
      return [
        {
          kind: "partial",
          at,
          message: { id, body, role: "identity", threadId: turn.threadId, createdAt: at },
        },
      ];
    }),
    ...turns.map((turn): Entry => ({ kind: "turn", at: turn.startedAt, turn })),
    ...approvals.map((approval): Entry => ({
      kind: "approval",
      at: approval.requestedAt,
      approval,
    })),
  ].sort((left, right) => left.at.localeCompare(right.at));
}

/** One key per row across every kind, so a message and a turn never share one. */
function entryKey(entry: Entry): string {
  if (entry.kind === "message" || entry.kind === "partial")
    return `${entry.kind === "partial" ? "partial:" : ""}${entry.message.role}:${entry.message.id}`;
  return entry.kind === "turn" ? `turn:${entry.turn.id}` : `approval:${entry.approval.id}`;
}
const streamKey = (itemId: string): string => `streaming-${itemId}`;
/** A streamed reply arrives once: the message it commits to takes its place without coming in again. */
const STREAM_HANDOFF = {
  from: (key: string) => key.startsWith("streaming-"),
  to: (key: string) => key.startsWith("identity:"),
};

/**
 * Threads: the identity's thread — the current chat, or the active Objective's (0.12).
 *
 * Everything shown is read from the core except the streamed text, which lives
 * only until the message it was streaming commits. Approval cards are the same
 * Surface the canvas uses, so a typed phrase is typed here too.
 */
export function Threads({
  onOpenProductivity,
  identityId,
  conversation,
  connected,
  freeThread,
  onUseFreeThread,
  onSwitchIdentity,
  onOpenThread,
  onOpenFile,
  onOpenInVault,
  transport,
  renderPage,
  openList,
  onListHandled,
  businessMode = false,
}: ThreadsProps): JSX.Element {
  const mobile = useIsMobile();
  const panels = useThreadPanels(transport, conversation, onOpenInVault, onOpenFile, renderPage);
  const panelSheet = usePanelSheet(panels);
  const focused = !mobile && panelSheet.focused !== undefined;
  const pageContext = pagePanelContext(panels, conversation);
  const [listing, setListing] = useState(openList === true);
  const list = useBackLayer("conversations", listing, () => {
    setListing(false);
  });
  // No history entry of its own: opened from the tab, the list is the page, so
  // back leaves Threads rather than landing on a thread nobody asked for.
  useEffect(() => {
    if (openList !== undefined) {
      setListing(openList);
      onListHandled?.();
    }
  }, [openList, onListHandled]);
  const {
    thread,
    messages,
    turns,
    streaming,
    pendingApprovals,
    models,
    defaultModel,
    children,
    outputUrl,
    error,
  } = conversation;
  const delegated = thread?.parentThreadId !== undefined;
  const [now, setNow] = useState(Date.now);
  const running = turns.some(isTurnRunning);
  const activeTurn = activeConversationTurn(turns);
  const stop = usePendingAction();
  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running, thread?.id]);
  const end = useRef<HTMLDivElement>(null);
  const streamedLength = [...streaming.values()].reduce((total, text) => total + text.length, 0);

  /**
   * The page follows the conversation as it grows: on a phone the newest entry
   * is otherwise under the composer, and the reply arrives where nobody is
   * looking. An owner who has scrolled up to read is left where they are. The
   * test is whether they were at the end of the conversation as it stood at
   * the last update, so what arrived since does not count against them.
   * Sending, or opening another thread, follows again.
   */
  const follow = useRef(true);
  const heightBefore = useRef<number>();
  const [atBottom, setAtBottom] = useState(true);

  useEffect(() => {
    follow.current = true;
  }, [thread?.id]);

  useEffect(() => {
    const box = scrollerOf(end.current);

    if (box === undefined) {
      return;
    }

    const before = heightBefore.current ?? box.scrollHeight;

    if (follow.current || before - box.scrollTop - box.clientHeight < FOLLOW_SLACK_PX) {
      end.current?.scrollIntoView({ block: "end" });
    }

    follow.current = false;
    heightBefore.current = box.scrollHeight;
  }, [messages.length, turns.length, pendingApprovals.length, streamedLength]);

  // Opening a thread sometimes lands scrolled to the top (the history loads
  // after the scroller's own first layout), so a button to reach the bottom
  // matters beside the auto-follow above, not instead of it.
  useEffect(() => {
    const box = scrollerOf(end.current);

    if (box === undefined) {
      return;
    }

    const check = (): void => {
      setAtBottom(box.scrollHeight - box.scrollTop - box.clientHeight < FOLLOW_SLACK_PX);
    };

    check();
    box.addEventListener("scroll", check, { passive: true });
    return () => box.removeEventListener("scroll", check);
  }, [thread?.id, messages.length, turns.length, streamedLength]);
  const displayName =
    IDENTITY_PROFILES.find((profile) => profile.id === identityId)?.displayName ?? identityId;
  const roleLabel = (role: string): string =>
    role === "user" ? "You" : role === "identity" ? displayName : "System";
  const timeline = timelineOf(messages, turns, pendingApprovals, conversation.partialReplies);
  const latestTurn = timeline.findLast((entry) => entry.kind === "turn");
  const arrived = useArrivals(
    [...timeline.map(entryKey), ...[...streaming.keys()].map(streamKey)],
    thread?.id,
    STREAM_HANDOFF,
  );

  const pinned =
    editorRootLabel(conversation.roots) ??
    (thread === undefined ? undefined : pinnedTo(thread, conversation.roots));
  const current = activeTurn ?? lastRun(turns);
  const subtitle =
    thread === undefined
      ? `${displayName} · nothing said yet`
      : delegated
        ? `${displayName} · delegated thread`
        : thread.kind === "named"
          ? `${displayName} · ${conversationLabel(thread)}`
          : thread.objectiveId === undefined
            ? `${displayName} · current chat`
            : `${displayName} · Objective thread`;

  const content = (
    <Page
      title="Threads"
      compactHeader
      // Panels float over the page; only a focused one takes a column beside the thread.
      maxWidth={focused ? 1680 : 880}
      subtitle={subtitle}
      actions={
        <>
          <AddPanel
            transport={transport}
            identityId={identityId}
            {...(conversation.thread === undefined
              ? {}
              : { owner: { threadId: conversation.thread.id } })}
            {...pageContext}
            {...(onOpenThread === undefined ? {} : { onOpen: onOpenThread })}
            onAdded={() => panels.sources.forEach((source) => source.composition.refresh())}
          />
          {transport !== undefined && onOpenThread !== undefined && !listing && (
            <button
              type="button"
              aria-label="Conversations"
              title="Conversations"
              onClick={() => {
                setListing(true);
                list.pushed();
              }}
              style={
                mobile
                  ? {
                      ...buttonStyle,
                      width: 44,
                      padding: 0,
                      display: "grid",
                      placeItems: "center",
                      flexShrink: 0,
                    }
                  : buttonStyle
              }
            >
              {mobile ? <NavIcon item="Threads" size={20} /> : "Conversations"}
            </button>
          )}
          <AgentMap
            key={`${identityId}:${thread?.id ?? ""}`}
            identityId={identityId}
            turns={turns}
            children={children}
            now={now}
            onOpenThread={onOpenThread}
            outputUrl={outputUrl}
          />
          {/* An Objective being active used to mean every question went into
              it. A question that has nothing to do with the work in progress
              now has somewhere to go that does not require pausing it. */}
          {delegated && onOpenThread !== undefined && (
            <button
              type="button"
              onClick={() => {
                onOpenThread(thread.parentThreadId);
              }}
              style={buttonStyle}
            >
              Back
            </button>
          )}
          {!delegated && onUseFreeThread !== undefined && (
            <button
              type="button"
              aria-pressed={freeThread === true}
              onClick={() => {
                onUseFreeThread(freeThread !== true);
              }}
              style={buttonStyle}
            >
              {freeThread === true ? "Back to the Objective" : "Ask something else"}
            </button>
          )}
        </>
      }
    >
      {listing && transport !== undefined && onOpenThread !== undefined ? (
        <Conversations
          transport={transport}
          identityId={identityId}
          roots={conversation.roots}
          currentThreadId={thread?.kind === "named" ? thread.id : undefined}
          onOpen={onOpenThread}
          onClose={list.dismiss}
          businessMode={businessMode}
        />
      ) : (
        <div
          data-thread-workspace
          style={{
            display: "grid",
            gridTemplateColumns: focused ? "300px minmax(0, 1fr)" : "minmax(0, 1fr)",
            gap: spacing.lg,
            flex: 1,
            minWidth: 0,
          }}
        >
          <div
            data-conversation-column={focused ? undefined : true}
            style={{ display: "flex", flexDirection: "column", gap: spacing.lg, minWidth: 0 }}
          >
            {focused && (
              <CompanionColumn
                identityId={identityId}
                conversation={conversation}
                onShowConversation={panelSheet.dismiss}
              />
            )}
            {mobile && !panelSheet.open && <ThreadPanels panels={panels} mobile />}
            {mobile && <PanelSheet panels={panels} sheet={panelSheet} />}
            <div hidden={focused || (mobile && panelSheet.open)}>
              {/* Where agents on this thread handed work: each one opens, and the
          prompt below then continues it. */}
              {children.length > 0 && onOpenThread !== undefined && (
                <nav
                  aria-label="Delegated threads"
                  style={{ display: "flex", flexWrap: "wrap", gap: spacing.xs }}
                >
                  {children.map((child, index) => (
                    <button
                      key={child.id}
                      type="button"
                      data-thread={child.id}
                      onClick={() => {
                        onOpenThread(child.id);
                      }}
                      title={`Started ${new Date(child.createdAt).toLocaleString()}`}
                      style={buttonStyle}
                    >
                      Delegated thread {String(index + 1)}
                    </button>
                  ))}
                </nav>
              )}

              {transport !== undefined &&
                thread?.adoptedSessionRef !== undefined &&
                thread.providerId !== undefined && (
                  <BeforeNoctis
                    transport={transport}
                    threadId={thread.id}
                    providerId={thread.providerId}
                  />
                )}

              {messages.length === 0 &&
                turns.length === 0 &&
                streaming.size === 0 &&
                thread?.adoptedSessionRef === undefined && (
                  <p
                    style={{
                      margin: 0,
                      color: typography.color.muted,
                      maxWidth: typography.measurePx,
                    }}
                  >
                    Pick an agent and a PC below, then say what you want done. Follow-ups continue
                    the same thread on the same machine.
                  </p>
                )}

              <ul aria-label="Conversation" style={{ ...listStyle, gap: spacing.md }}>
                {timeline.map((entry) => {
                  if (entry.kind === "message" || entry.kind === "partial") {
                    const time = messageTime(entry.message.createdAt, now);
                    return (
                      <motion.li
                        key={entry.message.id}
                        initial={entrance(arrived, entryKey(entry))}
                        animate={SETTLED}
                        className="glass-card"
                        data-entry="message"
                        data-role={entry.message.role}
                        style={bubbleStyle(entry.message.role === "user")}
                      >
                        <span
                          style={{
                            display: "block",
                            fontSize: typography.scale.xs,
                            letterSpacing: typography.tracking.wide,
                            color:
                              entry.message.role === "user"
                                ? typography.color.muted
                                : identityAccent.vesper.primary,
                            marginBottom: 2,
                          }}
                        >
                          {roleLabel(entry.message.role)}
                          {entry.kind === "partial" && " (partial reply)"}
                          <span style={spoken}>: </span>
                          <time
                            dateTime={entry.message.createdAt}
                            title={time.title}
                            style={{
                              marginLeft: spacing.sm,
                              color: typography.color.muted,
                              letterSpacing: "normal",
                            }}
                          >
                            {time.label}
                          </time>
                        </span>
                        <Markdown
                          text={
                            entry.message.role === "user"
                              ? visibleEditorMessage(entry.message.body)
                              : entry.message.body
                          }
                        />
                        {entry.message.steering !== undefined && (
                          <small role="status" style={{ color: typography.color.muted }}>
                            {steeringLabel(entry.message.steering)}
                          </small>
                        )}
                        {entry.message.role === "user" && (
                          <div style={{ display: "grid", gap: spacing.xs }}>
                            <ExchangeOutputs
                              outputs={sentFiles(
                                turns.find((t) => t.userMessageId === entry.message.id) ?? {},
                              )}
                              outputUrl={outputUrl}
                              mobile={false}
                            />
                          </div>
                        )}
                      </motion.li>
                    );
                  }

                  if (entry.kind === "turn") {
                    return (
                      <TurnRow
                        transport={transport}
                        onOpenProductivity={onOpenProductivity}
                        key={entry.turn.id}
                        arriving={entrance(arrived, entryKey(entry))}
                        turn={entry.turn}
                        now={now}
                        outputUrl={outputUrl}
                        written={writtenFiles(entry.turn, conversation.roots)}
                        onOpenFile={onOpenFile}
                        answerable={entry === latestTurn}
                        onAnswer={(text) => {
                          follow.current = true;
                          // On the model that asked, not the identity's default.
                          void conversation.send(text, { model: entry.turn.model });
                        }}
                        onCancel={() => {
                          if (entry.turn.jobId !== undefined) {
                            const jobId = entry.turn.jobId;
                            void stop.run(() => conversation.cancel(jobId));
                          }
                        }}
                        stopping={stop.pending}
                        connected={connected}
                      />
                    );
                  }

                  const { approval } = entry;

                  return (
                    <motion.li
                      key={approval.id}
                      initial={entrance(arrived, entryKey(entry))}
                      animate={SETTLED}
                      className="glass-card"
                      data-entry="approval"
                      style={{
                        ...glass,
                        borderLeft: `2px solid ${semantic.approval}`,
                        padding: spacing.lg,
                        minWidth: 0,
                      }}
                    >
                      <ApprovalSurface
                        id={approval.id}
                        consequenceSummary={approval.consequenceSummary}
                        {...(approval.consequenceDetail === undefined
                          ? {}
                          : { consequenceDetail: approval.consequenceDetail })}
                        operationClass={approval.operationClass}
                        capability={approval.capability}
                        targetType={approval.target.type}
                        targetId={approval.target.id}
                        reversibility={approval.reversibility}
                        outcome={approval.outcome}
                        reasonCodes={approval.reasonCodes}
                        {...(approval.estimatedCostGbp === undefined
                          ? {}
                          : { estimatedCostGbp: approval.estimatedCostGbp })}
                        {...(approval.confirmationPhrase === undefined
                          ? {}
                          : { confirmationPhrase: approval.confirmationPhrase })}
                        onConfirm={(typedConfirmation) => {
                          void conversation.confirm(approval.id, typedConfirmation);
                        }}
                        onDecline={() => {
                          void conversation.decline(approval.id);
                        }}
                      />
                    </motion.li>
                  );
                })}

                {[...streaming.entries()].map(([itemId, text]) => (
                  <motion.li
                    key={streamKey(itemId)}
                    initial={entrance(arrived, streamKey(itemId))}
                    animate={SETTLED}
                    data-entry="streaming"
                    data-streaming={itemId}
                    aria-live="polite"
                    style={{ ...bubbleStyle(false), color: typography.color.muted }}
                  >
                    <span
                      style={{
                        display: "block",
                        fontSize: typography.scale.xs,
                        color: identityAccent.vesper.primary,
                      }}
                    >
                      {displayName} (typing)
                      <span style={spoken}>: </span>
                    </span>
                    <Markdown text={text} />
                  </motion.li>
                ))}
              </ul>

              {error !== undefined && (
                <p
                  style={{
                    color: semantic.error,
                    margin: 0,
                    display: "flex",
                    gap: spacing.sm,
                    alignItems: "center",
                  }}
                >
                  <span>{error}</span>
                  {/* Task 2.6: a pinned host that is asleep refused the send before
              anything was written, so the offer is real — the same prompt, on
              whichever machine can take it. */}
                  {conversation.offlineRetry !== undefined && (
                    <button
                      type="button"
                      onClick={() => {
                        void conversation.retryElsewhere();
                      }}
                      style={buttonStyle}
                    >
                      Send it elsewhere
                    </button>
                  )}
                </p>
              )}
            </div>
            {/* Pinned to the bottom of the scroll, so the box to type in stays under
          the thumb however long the thread gets. */}
            <div
              data-panel-composer
              style={{
                position: "sticky",
                // Down over the page's bottom padding, which sticky positioning
                // otherwise keeps clear: the thread showed through that strip.
                bottom: -spacing.lg,
                marginTop: "auto",
                padding: spacing.sm,
                borderRadius: corner.lg,
                background: `linear-gradient(180deg, rgba(11, 10, 18, 0.72), ${depth.layers[0]})`,
                backdropFilter: `blur(${String(material.blurPx)}px)`,
                WebkitBackdropFilter: `blur(${String(material.blurPx)}px)`,
                border: `1px solid ${material.border}`,
              }}
            >
              {!atBottom && (
                <button
                  type="button"
                  aria-label="Jump to the latest message"
                  onClick={() => {
                    follow.current = true;
                    end.current?.scrollIntoView({ block: "end", behavior: "smooth" });
                  }}
                  style={{
                    ...buttonStyle,
                    position: "absolute",
                    top: -56,
                    right: spacing.md,
                    width: 40,
                    height: 40,
                    minHeight: 40,
                    padding: 0,
                    borderRadius: "50%",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 18,
                    lineHeight: 1,
                    background: `var(--glass-control, ${material.fillElevated})`,
                  }}
                >
                  ↓
                </button>
              )}
              {mobile && <PanelTray panels={panels} sheet={panelSheet} />}
              {stop.error !== undefined && (
                <p role="alert" style={{ color: semantic.error, margin: 0 }}>
                  {stop.error}
                </p>
              )}
              {thread !== undefined && (
                <AutoContinue thread={thread} onChange={conversation.setAutoContinue} />
              )}
              <PromptForm
                // Per identity, not per thread: the unstarted thread getting its id (first
                // send, first panel) must not discard a draft, file or model in progress.
                key={identityId}
                identityId={identityId}
                models={models}
                defaultModel={defaultModel}
                disabled={!connected}
                canAttach={conversation.canAttach}
                transcribe={conversation.transcribe}
                roots={conversation.roots}
                {...(pinned === undefined ? {} : { lockedTo: pinned })}
                {...(thread?.providerId === undefined ? {} : { pinnedProvider: thread.providerId })}
                {...(thread === undefined ? {} : { threadId: thread.id })}
                {...(current === undefined ? {} : { current })}
                steering={running}
                {...(activeTurn === undefined ? {} : { activeTurn })}
                stopping={stop.pending}
                {...(activeTurn?.jobId === undefined
                  ? {}
                  : {
                      onStop: () => {
                        const jobId = activeTurn.jobId;
                        if (jobId !== undefined) void stop.run(() => conversation.cancel(jobId));
                      },
                    })}
                // The time, and both agents' allowance, where the owner decides
                // whether to send.
                status={() => <ThreadStatus transport={transport} mobile={mobile} />}
                {...(onSwitchIdentity === undefined ? {} : { onSwitchIdentity })}
                // The core beside the composer, which stays put while the thread
                // scrolls, so its state is always in view (owner, 2026-10-09).
                aside={
                  !focused && (
                    <div
                      data-core-slot="composer"
                      style={{
                        width: mobile ? 44 : 76,
                        height: mobile ? 44 : 76,
                        flexShrink: 0,
                        marginBottom: mobile ? 0 : -6,
                      }}
                    />
                  )
                }
                onSend={(text, options) => {
                  follow.current = true;
                  return conversation.send(text, options);
                }}
              />
            </div>
            {/* After the composer, so scrolling it into view reaches the very end
          rather than leaving the last entry under the sticky composer. */}
            <div ref={end} />
          </div>
          {!mobile && <ThreadPanels panels={panels} mobile={false} />}
        </div>
      )}
    </Page>
  );
  return <MarkdownFiles.Provider value={panels.imageUrl}>{content}</MarkdownFiles.Provider>;
}

function bubbleStyle(own: boolean): MotionStyle {
  return {
    justifySelf: own ? "end" : "start",
    minWidth: 0,
    maxWidth: `min(${String(typography.measurePx)}px, ${own ? "88%" : "100%"})`,
    boxSizing: "border-box",
    padding: `${String(spacing.sm)}px ${String(spacing.md)}px`,
    borderRadius: own ? "16px 16px 4px 16px" : "16px 16px 16px 4px",
    border: `1px solid ${own ? identityAccent.vesper.secondary : material.border}`,
    background: own
      ? "var(--glass-message, rgba(91, 79, 224, 0.18))"
      : `var(--glass-face, ${material.fillElevated})`,
    lineHeight: 1.5,
  };
}
