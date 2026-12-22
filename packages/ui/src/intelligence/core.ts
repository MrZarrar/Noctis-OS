/** `asleep`: an agent that must load a model before it can answer, not yet woken. */
export type IntelligenceState =
  "asleep" | "idle" | "listening" | "thinking" | "speaking" | "waiting_for_approval";

export interface IntelligenceProfile {
  readonly name: "vesper" | "jester";
  readonly violet: string;
  readonly approval: string;
  /**
   * Jester's irregular energy (master plan §6: "lime and red provocation
   * annotations, never merely a colour swap"). Absent for Vesper.
   */
  readonly jester?: { readonly lime: string; readonly red: string };
}

export const VESPER_PROFILE: IntelligenceProfile = {
  name: "vesper",
  violet: "#8856ff",
  approval: "#ffc16c",
};

/**
 * The owner's pick (2026-10-08, `docs/design/assets/jester/core-c-hidden-grin.png`):
 * Vesper's liquid with lime light loose in it, whose red eye and grin surface
 * only while Jester is thinking or speaking.
 */
export const JESTER_PROFILE: IntelligenceProfile = {
  name: "jester",
  violet: "#8856ff",
  approval: "#ffc16c",
  jester: { lime: "#b6ff3b", red: "#ff3b5c" },
};

export function profileFor(identityId: "vesper" | "jester"): IntelligenceProfile {
  return identityId === "jester" ? JESTER_PROFILE : VESPER_PROFILE;
}

export function shouldAnimateCore(reduced: boolean, visible: boolean, hidden: boolean): boolean {
  return !reduced && visible && !hidden;
}

/** The heart's pulse, 0 to 1: a voice while speaking, a double beat for approval, else a breath. */
export function coreBeat(state: IntelligenceState, seconds: number): number {
  if (state === "speaking") {
    const phrase = 0.55 + 0.45 * Math.sin(seconds * 1.3 + Math.sin(seconds * 0.47) * 2);
    return phrase * Math.abs(Math.sin(seconds * 7.1) * 0.6 + Math.sin(seconds * 11.7 + 1) * 0.4);
  }
  if (state === "waiting_for_approval") {
    const beat = (seconds * 0.85) % 1;
    return Math.exp(-((beat - 0.12) ** 2) * 260) + Math.exp(-((beat - 0.36) ** 2) * 200) * 0.6;
  }
  const pace = { asleep: 0.7, idle: 1.15, listening: 1.5, thinking: 3.4 }[state];
  return (0.5 + 0.5 * Math.sin(seconds * pace)) ** 2 * (state === "asleep" ? 0.35 : 0.6);
}

export function coreAppearance(
  state: IntelligenceState,
  profile: IntelligenceProfile,
): {
  light: number;
  expansion: number;
  approval: boolean;
  color: string;
  coreColor: string;
  /** How far Jester's red eye and grin have surfaced, 0 to 1; always 0 for Vesper. */
  face: number;
  /** How much of Jester's flock runs lime, 0 to 1; always 0 for Vesper. */
  fault: number;
} {
  const light = {
    asleep: 0.38,
    idle: 0.72,
    listening: 1.02,
    thinking: 1.18,
    speaking: 1.52,
    waiting_for_approval: 0.92,
  }[state];
  return {
    light,
    expansion: state === "speaking" ? 1.035 : state === "listening" ? 1.02 : 1,
    approval: state === "waiting_for_approval",
    color: profile.violet,
    coreColor: state === "waiting_for_approval" ? profile.approval : profile.violet,
    face: profile.jester === undefined ? 0 : JESTER_FACE[state],
    fault: profile.jester === undefined ? 0 : JESTER_FAULT[state],
  };
}

const JESTER_FACE: Record<IntelligenceState, number> = {
  asleep: 0,
  idle: 0,
  listening: 0,
  thinking: 0.75,
  speaking: 1,
  waiting_for_approval: 0,
};
const JESTER_FAULT: Record<IntelligenceState, number> = {
  asleep: 0.12,
  idle: 0.45,
  listening: 0.6,
  thinking: 0.8,
  speaking: 1,
  waiting_for_approval: 0.25,
};
