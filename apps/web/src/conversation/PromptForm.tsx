import type { ConversationalIdentityId, ModelRef } from "@noctis/contracts";
import { ATTACHMENT_MEDIA_TYPES } from "@noctis/contracts";
import {
  IDENTITY_PROFILES,
  JesterGlyph,
  activationFor,
  corner,
  identityAccent,
  material,
  promptPlaceholder,
  spacing,
  typography,
} from "@noctis/ui";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";

import { buttonStyle } from "../layout/Page.js";
import type { PickerOption } from "../layout/Picker.js";
import { Picker } from "../layout/Picker.js";
import { useIsMobile } from "../layout/useIsMobile.js";
import { useBackLayer } from "../navigation/back.js";
import { AttachmentPreview } from "./AttachmentPreview.js";
import { startDictation } from "./dictation.js";
import { carriesFiles } from "./file-drops.js";
import { createWakeGuard } from "./wake.js";
import type { RuntimeRootOption, SendOptions } from "./useConversation.js";

export interface PromptFormProps {
  identityId: ConversationalIdentityId;
  /** What connected nodes offer right now (`GET /models`). */
  models: readonly ModelRef[];
  /** The identity's Settings default; preselected, and sent implicitly when kept. */
  defaultModel: ModelRef | undefined;
  disabled: boolean;
  /**
   * Whether this transport can upload at all. False in the packaged shell,
   * which proxies through a Rust command that takes JSON — so the control is
   * hidden rather than offered and then failing (`CoreTransport.upload`).
   */
  canAttach?: boolean;
  /**
   * Speech to text on the core's PC. Offered, a Talk button records the microphone and puts
   * the words in the box for the owner to check and send.
   */
  transcribe?: ((audio: Blob) => Promise<string>) | undefined;
  /**
   * The global talk key was pressed. The first press records; the next one sends what was
   * said without a check, after `beforeSpoken`. `onTalkTaken` clears it, so it acts once.
   */
  talkPressed?: boolean;
  onTalkTaken?: (() => void) | undefined;
  beforeSpoken?: () => Promise<void>;
  /**
   * The granted folders this turn could be pinned to. Empty means the core
   * chooses, which is what every send did before Slice 2 Part 2 — the page had
   * no way to name a root at all.
   */
  roots?: readonly RuntimeRootOption[];
  /**
   * Where a pinned thread always runs ("Claude · hyperframes on home"). Set,
   * the folder picker gives way to saying so, and the model picker offers
   * only `pinnedProvider`'s models: the thread holds one agent's session in
   * one folder, and another agent or folder would start afresh.
   */
  lockedTo?: string;
  pinnedProvider?: string;
  /** The open thread. Another one brings its own model and folder with it. */
  threadId?: string;
  /** What the thread's latest turn ran on, shown until the owner picks otherwise. */
  current?: { model?: ModelRef; rootGrantId?: string | undefined };
  /** A turn is still working: what is sent now joins it, so the box says so. */
  steering?: boolean;
  onStop?: () => void;
  activeTurn?: { jobId: string; model: ModelRef; rootGrantId?: string | undefined };
  stopping?: boolean;
  /** Under the identity switch: the clock, and the usage of the agent the picker is set to. */
  status?: (providerId: string | undefined) => ReactNode;
  /**
   * A promise of false means the prompt went nowhere (an upload failed, the
   * core refused it), and the box takes the text and files back.
   */
  onSend: (text: string, options: SendOptions) => void | Promise<boolean>;
  /**
   * Offered, the Vesper/Jester switch shows above the box, and typing exactly
   * `JESTER` or `VESPER` switches instead of sending (master plan §6).
   */
  onSwitchIdentity?: (identityId: ConversationalIdentityId) => void;
  /** At the right of the switch row, which never scrolls away: Threads puts the core here. */
  aside?: ReactNode;
  /** The agent loads a model before it can answer, and has not been woken. */
  asleep?: boolean;
  /** Wakes it: offered as a button while asleep, and on the first keystroke when allowed. */
  onWake?: () => void;
  /** The Settings toggle: wake as the owner starts typing. */
  wakeWhileTyping?: boolean;
}

/** `SendConversationMessageCommandSchema.attachmentIds` caps the array at eight. */
const MAX_FILES = 8;

/** The core rejects empty text, so files sent alone carry this. */
export const ATTACHMENT_ONLY_TEXT = "(attached files)";

/** What a send carries as its text, or undefined when there is nothing to send. */
/**
 * Whether Enter sends. A phone's on-screen keyboard has no Shift+Enter, so
 * there Enter is a new line and the Send button sends. Enter that confirms a
 * word still being composed (predictive text, IME) never sends.
 */
export function enterSends(
  event: { key: string; shiftKey: boolean; isComposing: boolean },
  touch: boolean,
): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.isComposing && !touch;
}

/** A finger rather than a mouse is the main pointer, so the keyboard is likely on screen. */
function touchKeyboard(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

export function sendableText(text: string, fileCount: number): string | undefined {
  if (text.trim() !== "") {
    return text;
  }

  return fileCount > 0 ? ATTACHMENT_ONLY_TEXT : undefined;
}

const ALLOWED_TYPES: readonly string[] = ATTACHMENT_MEDIA_TYPES;

/**
 * The images on a clipboard, named for when they were pasted: the browser calls
 * every one of them `image.png`, which says nothing in the attached list and
 * collides on a second paste. A file type the core would refuse is left out.
 */
export function pastedFiles(
  items: ReadonlyArray<{ kind: string; type: string; getAsFile(): File | null }>,
  now: Date,
  firstNumber = 1,
): File[] {
  const two = (value: number): string => String(value).padStart(2, "0");
  const stamp =
    `${String(now.getFullYear())}${two(now.getMonth() + 1)}${two(now.getDate())}` +
    `-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;

  return items
    .filter(
      (item) =>
        item.kind === "file" && item.type.startsWith("image/") && ALLOWED_TYPES.includes(item.type),
    )
    .flatMap((item) => {
      const file = item.getAsFile();
      return file === null ? [] : [{ file, type: item.type }];
    })
    .map(({ file, type }, index) => {
      const number = firstNumber + index;
      const extension = type.slice("image/".length).replace("jpeg", "jpg");
      const name = `screenshot-${stamp}${number === 1 ? "" : `-${String(number)}`}.${extension}`;
      return new File([file], name, { type, lastModified: now.getTime() });
    });
}

/** A small preview of an attached image; the object URL goes with the file. */
function Thumbnail({ file }: { file: File }): JSX.Element | null {
  const [url, setUrl] = useState<string>();

  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => {
      URL.revokeObjectURL(made);
    };
  }, [file]);

  return url === undefined ? null : (
    <img
      src={url}
      alt=""
      style={{ width: 32, height: 32, objectFit: "cover", borderRadius: corner.sm }}
    />
  );
}

const attachedListStyle = {
  listStyle: "none",
  margin: 0,
  padding: 0,
  display: "flex",
  flexWrap: "wrap",
  gap: spacing.xs,
} as const;

const attachedItemStyle = {
  display: "flex",
  alignItems: "center",
  gap: spacing.xs,
  padding: `0 ${String(spacing.xs)}px`,
  background: material.fill,
  border: `1px solid ${material.border}`,
  borderRadius: corner.sm,
  fontSize: typography.scale.sm,
} as const;

const pickerStyle = {
  display: "grid",
  gap: 2,
  minWidth: 0,
  fontSize: typography.scale.xs,
  letterSpacing: typography.tracking.wide,
  color: typography.color.muted,
} as const;

const sendStyle = {
  vesper: {
    ...buttonStyle,
    background: identityAccent.vesper.secondary,
    borderColor: identityAccent.vesper.primary,
  },
  // Lime on dark rather than a lime fill: white type does not read on lime.
  jester: {
    ...buttonStyle,
    background: "rgba(182, 255, 59, 0.12)",
    borderColor: identityAccent.jester.primary,
    color: identityAccent.jester.primary,
  },
} as const;

const switchStyle = {
  display: "inline-flex",
  alignItems: "center",
  gap: spacing.xs,
  // The phone gate's touch floor.
  minHeight: 44,
  padding: `0 ${String(spacing.sm)}px`,
  background: "transparent",
  border: `1px solid ${material.border}`,
  borderRadius: corner.sm,
  color: typography.color.muted,
  fontFamily: typography.family,
  fontSize: typography.scale.xs,
  letterSpacing: typography.tracking.wide,
  cursor: "pointer",
} as const;

/** The last segment of a granted folder's path: the name the owner knows it by. */
export function folderName(path: string): string {
  return (
    path
      .split(/[\\/]+/)
      .filter((part) => part !== "")
      .at(-1) ?? path
  );
}

/**
 * A folder named the way the owner thinks of it: the machine, the last path
 * segment, and whether that machine is awake.
 *
 * The offline ones are listed rather than hidden (task 2.6). Picking one is
 * how the owner finds out the machine is asleep — the core refuses the send
 * with `node_offline` and writes nothing — and hiding it would leave them
 * looking for the only root they wanted.
 */
export function rootOption(root: RuntimeRootOption): PickerOption<string> {
  const notes = [
    ...(root.connected ? [] : ["offline"]),
    ...(root.mode === "read" ? ["read only"] : []),
  ];

  return {
    value: root.grantId,
    label: `${folderName(root.path)} on ${root.hostId}`,
    ...(notes.length === 0 ? {} : { detail: notes.join(" · ") }),
  };
}

/** What the identity may run on: Jester is Hermes (ADR-0030), and the core refuses anything else. */
export function offeredModels(
  identityId: ConversationalIdentityId,
  models: readonly ModelRef[],
): readonly ModelRef[] {
  return identityId === "jester" ? models.filter((model) => model.providerId === "hermes") : models;
}

export function modelKey(model: ModelRef): string {
  return `${model.providerId}:${model.model}`;
}

/**
 * The models the picker offers and the one it shows: the owner's pick, else
 * what the thread last ran on, else the Settings default. What it shows is what
 * is sent, so the core never has to guess. A pinned thread with nothing to go
 * on shows the first of its agent's models, as the core would choose.
 */
export function modelChoice({
  identityId,
  models,
  defaultModel,
  current,
  pinnedProvider,
  chosenKey,
}: {
  identityId: ConversationalIdentityId;
  models: readonly ModelRef[];
  defaultModel: ModelRef | undefined;
  current?: ModelRef | undefined;
  pinnedProvider?: string | undefined;
  chosenKey?: string | undefined;
}): { options: readonly ModelRef[]; selected: ModelRef | undefined } {
  const fits = (model: ModelRef | undefined): model is ModelRef =>
    model !== undefined &&
    offeredModels(identityId, [model]).length === 1 &&
    (pinnedProvider === undefined || model.providerId === pinnedProvider);
  const offered = offeredModels(identityId, models).filter((model) => fits(model));
  // The default and the thread's own model belong in the list even when no
  // node offers them right now, so the picker never shows an empty choice.
  const options = [current, defaultModel]
    .filter(fits)
    .reduce<ModelRef[]>(
      (list, extra) =>
        list.some((model) => modelKey(model) === modelKey(extra)) ? list : [extra, ...list],
      [...offered],
    );
  const byKey = (key: string | undefined) => options.find((model) => modelKey(model) === key);
  const fallback = pinnedProvider === undefined ? undefined : offered[0];
  const selected =
    byKey(chosenKey) ??
    (fits(current) ? current : undefined) ??
    (fits(defaultModel) ? defaultModel : undefined) ??
    fallback;
  const advertised = offered.find(
    (model) => modelKey(model) === (selected === undefined ? "" : modelKey(selected)),
  );

  return {
    options,
    selected:
      selected === undefined || advertised?.supportedEfforts === undefined
        ? selected
        : { ...selected, supportedEfforts: advertised.supportedEfforts },
  };
}

/** What a thread's latest turn ran on: the `current` a composer shows. */
export function lastRun(
  turns: ReadonlyArray<{ model: ModelRef; rootGrantId?: string | undefined }>,
): { model: ModelRef; rootGrantId?: string } | undefined {
  const turn = turns.at(-1);

  return turn === undefined
    ? undefined
    : {
        model: turn.model,
        ...(turn.rootGrantId === undefined ? {} : { rootGrantId: turn.rootGrantId }),
      };
}

/**
 * The folder the picker shows. A thread that has run somewhere stays there,
 * so "wherever Noctis chooses" is only offered before its first turn.
 */
export function rootChoice({ current, chosen }: { current?: string; chosen?: string }): {
  selected: string;
  offerAnywhere: boolean;
} {
  return { selected: chosen ?? current ?? "", offerAnywhere: current === undefined };
}

export function modelLabel(model: ModelRef): string {
  return `${model.label ?? model.model} (${model.providerId})`;
}

export function effortLevels(model: ModelRef | undefined): NonNullable<ModelRef["effort"]>[] {
  if (model === undefined || !["codex", "claude"].includes(model.providerId)) return [];
  return model.supportedEfforts ?? ["low", "medium", "high", "xhigh"];
}

/**
 * Claude Code's own /compact: the conversation so far is replaced by a summary, so every later
 * step re-reads the summary instead of the whole thread. Only Claude Code has the command.
 */
export function offersCompact(thread: {
  threadId: string | undefined;
  providerId: string | undefined;
  steering: boolean;
}): boolean {
  return thread.threadId !== undefined && thread.providerId === "claude" && !thread.steering;
}

export function withEffort(model: ModelRef, effort: ModelRef["effort"]): ModelRef {
  const base = { ...model };
  delete base.effort;
  return effort === undefined || !effortLevels(model).includes(effort) ? base : { ...base, effort };
}

/**
 * The prompt and its model selector, shared by Presence and Chat (0.3: a
 * per-turn override beside the per-identity default). With a hardware keyboard
 * Enter sends and Shift+Enter breaks a line; on a phone Enter breaks a line.
 */
export function PromptForm({
  identityId,
  models,
  defaultModel,
  disabled,
  canAttach = false,
  transcribe,
  talkPressed = false,
  onTalkTaken,
  beforeSpoken,
  roots = [],
  lockedTo,
  pinnedProvider,
  threadId,
  current,
  steering = false,
  onStop,
  activeTurn,
  stopping = false,
  status,
  onSend,
  onSwitchIdentity,
  aside,
  asleep = false,
  onWake,
  wakeWhileTyping = true,
}: PromptFormProps): JSX.Element {
  const mobile = useIsMobile();
  const [expanded, setExpanded] = useState(false);
  const [text, setText] = useState("");
  const wakeGuard = useRef(createWakeGuard());
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const resizeDrag = useRef<{ startY: number; startHeight: number } | null>(null);
  const minTextareaHeight = mobile ? 44 : 52;
  const maxTextareaHeight = mobile ? 240 : 400;

  // Grows with the text so a long prompt stays visible while typing, like
  // ChatGPT's and Claude's composers; a manual drag still wins until the box
  // is emptied, which resets it to its resting size.
  useEffect(() => {
    if (text === "" && textareaRef.current !== null) {
      textareaRef.current.style.height = "";
    }
  }, [text]);

  // Re-armed whenever the agent is awake, so the next sleep wakes on typing again.
  useEffect(() => {
    if (!asleep) {
      wakeGuard.current.typed({ asleep: false, enabled: wakeWhileTyping });
    }
  }, [asleep, wakeWhileTyping]);
  const [chosen, setChosen] = useState<string>();
  const [chosenEfforts, setChosenEfforts] = useState<Record<string, ModelRef["effort"]>>({});
  const [files, setFiles] = useState<readonly File[]>([]);
  // How many files the send in flight carries: a phone video takes minutes.
  const [uploading, setUploading] = useState(0);
  const [talk, setTalk] = useState<"idle" | "listening" | "transcribing">("idle");
  const [talkError, setTalkError] = useState<string>();
  const recording = useRef<Awaited<ReturnType<typeof startDictation>>>();
  useEffect(() => () => recording.current?.cancel(), []);
  const opening = useRef(false);
  /** Spoken with the talk key and written into the box, waiting to be sent. */
  const [spoken, setSpoken] = useState(false);
  const toggleTalk = async (send = false) => {
    // A second press while the microphone opens must not start a second recording.
    if (opening.current) return;
    setTalkError(undefined);
    if (talk === "idle") {
      opening.current = true;
      try {
        recording.current = await startDictation();
        setTalk("listening");
      } catch {
        setTalkError("The microphone isn't available here. Check the browser's permission.");
      } finally {
        opening.current = false;
      }
      return;
    }
    if (talk !== "listening" || recording.current === undefined || transcribe === undefined) return;
    const current = recording.current;
    recording.current = undefined;
    setTalk("transcribing");
    try {
      const words = await transcribe(await current.stop());
      if (words === "") setTalkError("Didn't catch anything. Try again a little closer.");
      else {
        setText((now) => (now.trim() === "" ? words : `${now.trimEnd()} ${words}`));
        setSpoken(send);
      }
      textareaRef.current?.focus();
    } catch (error) {
      setTalkError(error instanceof Error ? error.message : "Couldn't transcribe that");
    } finally {
      setTalk("idle");
    }
  };
  const [preview, setPreview] = useState<File>();
  const previewLayer = useBackLayer("attachment", preview !== undefined, () => {
    setPreview(undefined);
  });
  const [chosenRoot, setChosenRoot] = useState<string>();
  // Screenshots pasted so far, so two in the same second never share a name.
  const pasted = useRef(0);

  // Opening another thread shows that thread's own model and folder. A new
  // thread getting its id from its first send keeps what was picked for it.
  const [shownThread, setShownThread] = useState(threadId);
  const sentUnstarted = useRef(false);
  if (threadId !== shownThread) {
    setShownThread(threadId);
    if (shownThread !== undefined || !sentUnstarted.current) {
      setChosen(undefined);
      setChosenEfforts({});
      setChosenRoot(undefined);
    }
    sentUnstarted.current = false;
  }

  const displayName =
    IDENTITY_PROFILES.find((profile) => profile.id === identityId)?.displayName ?? identityId;
  const { options, selected } = modelChoice({
    identityId,
    models,
    defaultModel,
    current: current?.model,
    pinnedProvider,
    chosenKey: chosen,
  });
  const selectedKey = selected === undefined ? "" : modelKey(selected);
  const levels = effortLevels(selected);
  const effort = Object.hasOwn(chosenEfforts, selectedKey)
    ? chosenEfforts[selectedKey]
    : selected?.effort;
  const effortIndex = effort === undefined ? 0 : Math.max(0, levels.indexOf(effort) + 1);
  const effortLabel = effortIndex === 0 ? "Default" : levels[effortIndex - 1];
  const root = rootChoice({
    ...(current?.rootGrantId === undefined ? {} : { current: current.rootGrantId }),
    ...(chosenRoot === undefined ? {} : { chosen: chosenRoot }),
  });
  const rootGrantId = root.selected;

  const attach = (incoming: readonly File[]): void => {
    setFiles((current) => [...current, ...incoming].slice(0, MAX_FILES));
  };

  const submit = (interrupt = false): void => {
    const trimmed = text.trim();
    const body = sendableText(text, files.length);

    if (disabled || stopping || uploading > 0 || body === undefined) {
      return;
    }

    const activates =
      interrupt || onSwitchIdentity === undefined ? undefined : activationFor(trimmed);

    if (activates !== undefined) {
      onSwitchIdentity?.(activates);
      setText("");
      setChosen(undefined);
      return;
    }

    sentUnstarted.current = threadId === undefined;
    // What the picker shows is what is sent, the default included, so the
    // thread keeps it for the next message.
    const model = selected === undefined ? undefined : withEffort(selected, effort);
    const targetRoot = rootGrantId === "" || lockedTo !== undefined ? undefined : rootGrantId;
    const canSteer =
      activeTurn !== undefined &&
      files.length === 0 &&
      (model === undefined ||
        (modelKey(model) === modelKey(activeTurn.model) &&
          model.effort === activeTurn.model.effort)) &&
      (targetRoot === undefined || targetRoot === activeTurn.rootGrantId);
    const duringTurn =
      activeTurn === undefined || (!interrupt && !canSteer)
        ? undefined
        : {
            jobId: activeTurn.jobId,
            mode: interrupt ? ("interrupt" as const) : ("steer" as const),
          };
    const outcome = onSend(body, {
      ...(model === undefined ? {} : { model }),
      ...(files.length === 0 ? {} : { files }),
      ...(targetRoot === undefined ? {} : { rootGrantId: targetRoot }),
      ...(duringTurn === undefined ? {} : { duringTurn }),
      ...(duringTurn === undefined || threadId === undefined ? {} : { threadId }),
    });
    setText("");
    setFiles([]);

    if (outcome === undefined) {
      return;
    }

    setUploading(files.length);
    void outcome.then((sent) => {
      setUploading(0);

      if (!sent) {
        // Handed back, unless something else was typed or attached meanwhile.
        setText((now) => (now === "" ? text : now));
        setFiles((now) => (now.length === 0 ? files : now));
      }
    });
  };

  useEffect(() => {
    if (!talkPressed || disabled || transcribe === undefined) return;
    onTalkTaken?.();
    void toggleTalk(true);
  }, [talkPressed, disabled, transcribe]);
  useEffect(() => {
    if (!spoken) return;
    setSpoken(false);
    void (beforeSpoken?.() ?? Promise.resolve()).then(() => submit());
  }, [spoken]);

  const cannotSend =
    disabled || stopping || uploading > 0 || sendableText(text, files.length) === undefined;

  return (
    <form
      className="noctis-prompt"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onDragOver={(event) => {
        // A drop only lands where the dragover said it may.
        if (canAttach && !disabled && carriesFiles(event.dataTransfer)) {
          event.preventDefault();
        }
      }}
      onDrop={(event) => {
        // Text dragged into the box is the browser's to insert.
        if (!canAttach || disabled || !carriesFiles(event.dataTransfer)) {
          return;
        }

        event.preventDefault();
        attach(
          Array.from(event.dataTransfer.files).filter((file) => ALLOWED_TYPES.includes(file.type)),
        );
      }}
      style={{ display: "grid", gap: spacing.sm, width: "100%", minWidth: 0 }}
    >
      {(mobile ||
        (onSwitchIdentity !== undefined && lockedTo === undefined) ||
        aside !== undefined ||
        status !== undefined) && (
        <div
          style={{
            display: "flex",
            alignItems: "flex-end",
            justifyContent: "space-between",
            gap: spacing.sm,
          }}
        >
          <div
            style={{
              display: "grid",
              gap: spacing.sm,
              minWidth: 0,
              flex: mobile ? "1 1 auto" : "0 1 auto",
            }}
          >
            {mobile && (
              <button
                type="button"
                aria-label={expanded ? "Hide composer details" : "Show composer details"}
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
                style={{
                  ...buttonStyle,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: spacing.sm,
                  minWidth: 0,
                  paddingInline: spacing.sm,
                }}
              >
                <span
                  style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  {displayName} · {selected?.label ?? selected?.model ?? "Choose agent"}
                </span>
                <span>{expanded ? "Hide" : "Details"}</span>
              </button>
            )}
            <div
              style={{
                display: mobile && !expanded ? "none" : "grid",
                gap: spacing.sm,
                minWidth: 0,
              }}
            >
              {onSwitchIdentity !== undefined && lockedTo === undefined && (
                <div
                  role="group"
                  aria-label="Who to talk to"
                  style={{ display: "flex", gap: spacing.xs }}
                >
                  {IDENTITY_PROFILES.map((profile) => {
                    const active = profile.id === identityId;
                    const accent = identityAccent[profile.id].primary;

                    return (
                      <button
                        key={profile.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          if (!active) {
                            setChosen(undefined);
                            onSwitchIdentity(profile.id);
                          }
                        }}
                        style={{
                          ...switchStyle,
                          ...(active ? { borderColor: accent, color: accent } : {}),
                        }}
                      >
                        {profile.id === "jester" ? (
                          <JesterGlyph size={14} />
                        ) : (
                          <span aria-hidden="true">✦</span>
                        )}
                        {profile.displayName}
                      </button>
                    );
                  })}
                </div>
              )}
              {status?.(selected?.providerId)}
            </div>
          </div>
          {aside}
        </div>
      )}
      <div
        className="noctis-prompt-row"
        style={{ display: "flex", gap: spacing.sm, alignItems: "stretch" }}
      >
        <div style={{ position: "relative", flex: "1 1 auto", minWidth: 0 }}>
          <textarea
            ref={textareaRef}
            aria-label={`Message ${displayName}`}
            placeholder={
              steering ? `Add to what ${displayName} is doing...` : promptPlaceholder(identityId)
            }
            value={text}
            disabled={disabled}
            rows={mobile && !expanded ? 1 : 2}
            enterKeyHint={touchKeyboard() ? "enter" : "send"}
            onChange={(event) => {
              setText(event.target.value);

              const el = event.currentTarget;
              if (el.scrollHeight > el.clientHeight) {
                el.style.height = `${String(Math.min(el.scrollHeight, maxTextareaHeight))}px`;
              }

              if (
                onWake !== undefined &&
                wakeGuard.current.typed({ asleep, enabled: wakeWhileTyping })
              ) {
                onWake();
              }
            }}
            onPaste={(event) => {
              const images = canAttach
                ? pastedFiles(Array.from(event.clipboardData.items), new Date(), pasted.current + 1)
                : [];

              if (images.length === 0) {
                return;
              }

              pasted.current += images.length;
              attach(images);

              // Text copied along with the image still pastes as text.
              if (event.clipboardData.getData("text/plain") === "") {
                event.preventDefault();
              }
            }}
            onKeyDown={(event) => {
              if (
                enterSends(
                  {
                    key: event.key,
                    shiftKey: event.shiftKey,
                    isComposing: event.nativeEvent.isComposing,
                  },
                  touchKeyboard(),
                )
              ) {
                event.preventDefault();
                submit();
              }
            }}
            style={{
              width: "100%",
              minWidth: 0,
              minHeight: minTextareaHeight,
              maxHeight: maxTextareaHeight,
              boxSizing: "border-box",
              padding: `${String(spacing.sm)}px ${String(spacing.md)}px`,
              paddingRight: 28,
              background: material.fill,
              border: `1px solid ${material.border}`,
              borderRadius: corner.lg,
              color: "inherit",
              fontFamily: typography.family,
              // 16px or more, or iOS zooms the page in when the box takes focus.
              fontSize: 16,
              lineHeight: 1.45,
              resize: "none",
              overflowY: "auto",
            }}
          />
          {/* Bottom-right is where a native resize handle would sit, but the
            composer hugs the bottom of the screen, so dragging up (growing
            the box upward, anchored at the bottom) is what actually works. */}
          <div
            role="presentation"
            title="Drag to resize"
            onPointerDown={(event) => {
              const el = textareaRef.current;
              if (el === null) {
                return;
              }
              resizeDrag.current = {
                startY: event.clientY,
                startHeight: el.getBoundingClientRect().height,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const drag = resizeDrag.current;
              const el = textareaRef.current;
              if (drag === null || el === null) {
                return;
              }
              const next = drag.startHeight + (drag.startY - event.clientY);
              el.style.height = `${String(
                Math.min(Math.max(next, minTextareaHeight), maxTextareaHeight),
              )}px`;
            }}
            onPointerUp={(event) => {
              resizeDrag.current = null;
              event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            style={{
              position: "absolute",
              top: 4,
              right: 4,
              width: 22,
              height: 12,
              cursor: "ns-resize",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              touchAction: "none",
            }}
          >
            <div
              aria-hidden="true"
              style={{ width: 16, height: 3, borderRadius: 2, background: material.border }}
            />
          </div>
        </div>
        {asleep && onWake !== undefined && (
          <button type="button" onClick={onWake} style={buttonStyle}>
            Wake
          </button>
        )}
        {steering && onStop !== undefined && (
          <button
            type="button"
            disabled={disabled || stopping}
            aria-busy={stopping}
            onClick={onStop}
            style={buttonStyle}
          >
            {stopping ? "Stopping..." : "Stop"}
          </button>
        )}
        {steering && activeTurn !== undefined && (
          <button
            type="button"
            disabled={cannotSend}
            onClick={() => submit(true)}
            style={buttonStyle}
          >
            Stop and send
          </button>
        )}
        {offersCompact({ threadId, providerId: selected?.providerId, steering }) && (
          <button
            type="button"
            disabled={disabled || stopping}
            title="Replace this conversation with a summary, so later messages use less"
            onClick={() => {
              void onSend(
                "/compact",
                selected === undefined ? {} : { model: withEffort(selected, effort) },
              );
            }}
            style={buttonStyle}
          >
            Compact
          </button>
        )}
        {transcribe !== undefined && (
          <button
            type="button"
            disabled={disabled || talk === "transcribing"}
            aria-pressed={talk === "listening"}
            title="Speak your message. It's written down on your PC, never sent anywhere else."
            onClick={() => void toggleTalk()}
            style={{
              ...buttonStyle,
              ...(talk === "listening" ? { borderColor: "currentColor" } : {}),
            }}
          >
            {talk === "listening" ? "Done" : talk === "transcribing" ? "Writing..." : "Talk"}
          </button>
        )}
        <button
          type="submit"
          disabled={cannotSend}
          style={{
            ...sendStyle[identityId],
            opacity: cannotSend ? 0.55 : 1,
            cursor: disabled ? "default" : "pointer",
          }}
        >
          Send
        </button>
      </div>
      {levels.length > 0 && (
        <label
          style={{
            display: "flex",
            alignItems: "center",
            gap: spacing.sm,
            fontSize: 13,
            color: typography.color.muted,
          }}
        >
          <span>Effort</span>
          <input
            type="range"
            aria-label="Reasoning effort"
            aria-valuetext={effortLabel}
            min={0}
            max={levels.length}
            step={1}
            value={effortIndex}
            disabled={disabled}
            onChange={(event) => {
              const value = Number(event.currentTarget.value);
              setChosenEfforts((previous) => ({
                ...previous,
                [selectedKey]: value === 0 ? undefined : levels[value - 1],
              }));
            }}
            style={{
              flex: 1,
              minWidth: 70,
              maxWidth: 200,
              minHeight: 32,
              accentColor: identityAccent[identityId].primary,
              ...{ "--effort": `${(effortIndex / levels.length) * 100}%` },
            }}
          />
          <span style={{ minWidth: 52, textTransform: "capitalize" }}>
            {effortLabel === "xhigh" ? "Extra high" : effortLabel}
          </span>
        </label>
      )}
      {(talk !== "idle" || talkError !== undefined) && (
        <p role="status" style={{ margin: 0, fontSize: 13, color: typography.color.muted }}>
          {talk === "listening"
            ? "Listening. Press Done when you've finished."
            : talk === "transcribing"
              ? "Writing down what you said..."
              : talkError}
        </p>
      )}
      {uploading > 0 && (
        <p role="status" style={{ margin: 0, fontSize: 13, color: typography.color.muted }}>
          Uploading {uploading === 1 ? "1 file" : `${String(uploading)} files`}. Keep this page
          open.
        </p>
      )}
      {files.length > 0 && (
        // Named and removable before the send, because an attachment the owner
        // cannot see is one they cannot take back — and the upload only happens
        // on submit, so removing one here costs nothing.
        <ul aria-label="Attached files" style={{ ...attachedListStyle }}>
          {files.map((file) => (
            <li key={`${file.name}:${String(file.size)}`} style={attachedItemStyle}>
              <button
                type="button"
                aria-label={`Preview ${file.name}`}
                onClick={() => {
                  setPreview(file);
                  previewLayer.pushed();
                }}
                style={{
                  ...buttonStyle,
                  display: "flex",
                  alignItems: "center",
                  gap: spacing.xs,
                  background: "transparent",
                  border: "none",
                  overflowWrap: "anywhere",
                }}
              >
                {file.type.startsWith("image/") && <Thumbnail file={file} />}
                <span>{file.name}</span>
              </button>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                onClick={() => {
                  setFiles(files.filter((candidate) => candidate !== file));
                }}
                style={{
                  minWidth: 44,
                  minHeight: 44,
                  background: "transparent",
                  border: "none",
                  color: typography.color.muted,
                  cursor: "pointer",
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      {preview !== undefined && (
        <AttachmentPreview
          file={preview}
          onDismiss={previewLayer.dismiss}
          onRemove={() => {
            setFiles((attached) => attached.filter((file) => file !== preview));
            previewLayer.dismiss();
          }}
        />
      )}

      {/* Which agent, and which PC it runs on: the two choices a thread is
          started with. */}
      <div
        style={{
          display: mobile && !expanded ? "none" : "grid",
          gridTemplateColumns: canAttach
            ? "minmax(0, 1fr) minmax(0, 1fr) auto"
            : "minmax(0, 1fr) minmax(0, 1fr)",
          alignItems: "end",
          gap: spacing.sm,
        }}
      >
        <div style={pickerStyle}>
          <span aria-hidden="true">Agent</span>
          <Picker
            label="Agent"
            value={selectedKey}
            disabled={disabled || options.length === 0}
            onChange={setChosen}
            options={
              options.length === 0
                ? [
                    {
                      value: "",
                      label:
                        identityId === "jester"
                          ? "Jester needs Hermes and LM Studio on a connected PC"
                          : "No agent offered by any PC",
                    },
                  ]
                : options.map((model) => ({ value: modelKey(model), label: modelLabel(model) }))
            }
          />
        </div>
        {lockedTo !== undefined ? (
          <p style={{ ...pickerStyle, margin: 0, alignSelf: "center" }}>Continuing in {lockedTo}</p>
        ) : (
          <>
            {roots.length > 0 && (
              <div style={pickerStyle}>
                <span aria-hidden="true">PC and folder</span>
                <Picker
                  label="PC and folder"
                  value={rootGrantId}
                  disabled={disabled}
                  onChange={setChosenRoot}
                  // The core's own rule when nothing is named: the chosen node's
                  // first writable root. Said out loud rather than left blank,
                  // and only before the thread has run somewhere.
                  options={[
                    ...(root.offerAnywhere
                      ? [{ value: "", label: "Wherever Noctis chooses" }]
                      : []),
                    ...roots.map(rootOption),
                  ]}
                />
              </div>
            )}
          </>
        )}
        {canAttach && (
          // The native picker, invisible and stretched over a button-shaped
          // label: it keeps the keyboard and the file dialog without the
          // browser's own control, which no two platforms draw alike.
          <label
            className="noctis-file-pick"
            style={{
              ...buttonStyle,
              position: "relative",
              display: "inline-flex",
              alignItems: "center",
              color: typography.color.muted,
              cursor: disabled ? "default" : "pointer",
            }}
          >
            Attach
            <input
              type="file"
              multiple
              // The same allowlist the core enforces, so the picker does not
              // offer a file the upload would refuse. It is a convenience, not
              // the check: `accept` is a hint a browser is free to ignore.
              accept={ATTACHMENT_MEDIA_TYPES.join(",")}
              disabled={disabled}
              onChange={(event) => {
                attach(Array.from(event.target.files ?? []));
                // Cleared so picking the same file twice in a row still fires.
                event.target.value = "";
              }}
              style={{
                position: "absolute",
                // Over the border too, so the input is the whole button.
                inset: -1,
                opacity: 0,
                cursor: "inherit",
              }}
            />
          </label>
        )}
      </div>
    </form>
  );
}
