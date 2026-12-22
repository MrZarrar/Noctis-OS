import type { ConversationalIdentityId, ProtocolId } from "@noctis/contracts";
import { useEffect, useId, useRef, useState } from "react";

import type { IntelligenceProfile, IntelligenceState } from "./core.js";
import { coreAppearance, profileFor } from "./core.js";
import { createScene, type CoreScene } from "./scene.js";

export interface IntelligenceRendererProps {
  identityId: ConversationalIdentityId;
  protocolIds?: readonly ProtocolId[];
  state?: IntelligenceState;
  profile?: IntelligenceProfile;
  /** Draws no more often than this, for a sphere left on screen beside other work. Read once, at mount. */
  maxFps?: number;
  /** Gives it denser liquid and a little shade, to stand out over a see-through window. Read once, at mount. */
  solid?: boolean;
  /** Something outside for it to move to, such as music, 0 to 1. Asked every frame. */
  level?: () => number;
}

const LABEL: Record<IntelligenceState, string> = {
  asleep: "asleep",
  idle: "idle",
  listening: "listening",
  thinking: "thinking",
  speaking: "speaking",
  waiting_for_approval: "waiting for approval",
};

/** How open the still picture's eyes are, as a share of their full height. */
const EYES: Record<IntelligenceState, number> = {
  asleep: 0.06,
  idle: 0.72,
  listening: 0.95,
  thinking: 0.45,
  speaking: 0.82,
  waiting_for_approval: 0.88,
};

/** A few of the flock, spread evenly and thicker towards the middle. */
const MOTES = Array.from({ length: 90 }, (_, index) => {
  const angle = index * 2.399963;
  const far = ((index + 0.5) / 90) ** 0.7 * 96;
  return [
    180 + Math.cos(angle) * far,
    190 + Math.sin(angle) * far,
    0.6 + (index % 5) * 0.25,
  ] as const;
});

function StaticCore({
  state,
  profile,
}: {
  state: IntelligenceState;
  profile: IntelligenceProfile;
}): JSX.Element {
  const id = useId();
  const appearance = coreAppearance(state, profile);
  const jester = profile.jester;
  const lid = 15 * EYES[state];
  const eye = `M-17 5 Q0 ${String(-lid * 1.3)} 25 -7 Q6 ${String(lid)} -17 5Z`;
  return (
    <svg
      viewBox="0 0 360 380"
      aria-hidden="true"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
    >
      <defs>
        <radialGradient id={id} cx="50%" cy="46%" r="52%">
          <stop offset="0" stopColor="#3d2199" />
          <stop offset="0.7" stopColor="#1b0d4a" />
          <stop offset="1" stopColor="#4c2aa8" />
        </radialGradient>
      </defs>
      <circle
        data-core-body="true"
        cx="180"
        cy="190"
        r="112"
        fill={`url(#${id})`}
        stroke={appearance.coreColor}
        strokeWidth="1.6"
      />
      <path
        d="M88 150 A100 100 0 0 0 96 242"
        fill="none"
        stroke="#7cc4ff"
        strokeWidth="2.4"
        strokeLinecap="round"
        opacity="0.7"
      />
      <g opacity={Math.min(1, 0.7 * appearance.light)}>
        {MOTES.map(([x, y, r], index) => (
          <circle
            key={index}
            cx={x}
            cy={y}
            r={r}
            fill={
              jester !== undefined && appearance.fault > 0 && index % 4 === 0
                ? jester.lime
                : appearance.coreColor
            }
          />
        ))}
      </g>
      {jester === undefined ? (
        <g data-core-eyes="true" fill={appearance.approval ? profile.approval : "#dcc8ff"}>
          <path d={eye} transform="translate(214 178)" />
          <path d={eye} transform="translate(146 178) scale(-1 1)" />
        </g>
      ) : (
        appearance.face > 0 && (
          <g opacity={appearance.face}>
            <path d={eye} transform="translate(140 164) scale(-1 1)" fill={jester.red} />
            <path d={eye} transform="translate(220 164)" fill={profile.violet} />
            <polyline
              data-jester-grin="true"
              points="122,212 134,226 142,222 154,236 164,230 178,240 190,232 204,236 214,222 226,220 240,200"
              fill="none"
              stroke={jester.lime}
              strokeWidth="2.4"
              strokeLinejoin="round"
            />
          </g>
        )
      )}
    </svg>
  );
}

export function IntelligenceRenderer({
  identityId,
  protocolIds = [],
  state = "idle",
  profile = profileFor(identityId),
  maxFps,
  solid,
  level,
}: IntelligenceRendererProps): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CoreScene>();
  const [webgl, setWebgl] = useState(false);
  const options = useRef({ maxFps, solid });
  const levelRef = useRef(level);
  levelRef.current = level;

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const scene = createScene(
      host,
      () => {
        setWebgl(false);
      },
      { ...options.current, level: () => levelRef.current?.() ?? 0 },
    );
    sceneRef.current = scene;
    setWebgl(scene !== undefined);
    return () => {
      scene?.dispose();
      sceneRef.current = undefined;
    };
  }, []);

  useEffect(() => {
    sceneRef.current?.update(state, profile);
  }, [state, profile]);

  return (
    <div
      ref={hostRef}
      role="img"
      aria-label={`${identityId} intelligence, ${LABEL[state]}${protocolIds.includes("noir") ? ", NOIR active" : ""}`}
      className="noctis-intelligence"
      data-core-state={state}
      data-core-profile={profile.name}
      data-core-renderer={webgl ? "webgl" : "static"}
      data-core-frames="0"
      data-core-running="false"
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        minHeight: 0,
        overflow: "hidden",
      }}
    >
      {!webgl && <StaticCore state={state} profile={profile} />}
    </div>
  );
}
