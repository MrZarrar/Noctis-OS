import type { ConversationalIdentityId, ProtocolId } from "@noctis/contracts";
import { useEffect, useRef, useState } from "react";

import type { CorePoint, IntelligenceProfile, IntelligenceState } from "./core.js";
import { coreAppearance, profileFor } from "./core.js";
import { CORE, createScene, JESTER, JESTER_SLIP, type CoreScene } from "./scene.js";

export interface IntelligenceRendererProps {
  identityId: ConversationalIdentityId;
  protocolIds?: readonly ProtocolId[];
  state?: IntelligenceState;
  profile?: IntelligenceProfile;
  /** Draws no more often than this, for a sphere left on screen beside other work. Read once, at mount. */
  maxFps?: number;
  /** Gives it a dark body and denser glass, to stand out over a see-through window. Read once, at mount. */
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

/** The far side first, so the still picture stacks the way the scene does. */
const SHARDS = CORE.shards
  .map((shard, index) => ({ shard, slip: 1 + JESTER_SLIP[index]! / 1.9 }))
  .sort((a, b) => a.shard[0]![2] - b.shard[0]![2]);

const project = ([x, y, z]: CorePoint): readonly [number, number] => {
  const perspective = 9.2 / (9.2 - z);
  return [180 + x * perspective * 58, 183 - y * perspective * 58];
};

function StaticCore({
  state,
  profile,
}: {
  state: IntelligenceState;
  profile: IntelligenceProfile;
}): JSX.Element {
  const appearance = coreAppearance(state, profile);
  const jester = profile.jester;
  const violetEye = project(JESTER.violetEye);
  const redEye = project(JESTER.redEye);
  const heartTransform =
    appearance.face > 0
      ? `translate(${((violetEye[0] - 180) * appearance.face).toFixed(1)} ${(
          (violetEye[1] - 183) *
          appearance.face
        ).toFixed(1)})`
      : undefined;
  return (
    <svg
      viewBox="0 0 360 380"
      aria-hidden="true"
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }}
    >
      <g stroke={profile.violet} strokeWidth="0.45" opacity={0.32 * appearance.light}>
        {CORE.edges.map(([a, b], index) => {
          const from = project(CORE.points[a]!);
          const to = project(CORE.points[b]!);
          return <line key={index} x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} />;
        })}
      </g>
      {SHARDS.map(({ shard, slip }, index) => (
        <polygon
          key={index}
          points={shard
            .map(([x, y, z]) => {
              const out = jester === undefined ? 1 : slip;
              return project([x * out, y * out, z * out]).join(",");
            })
            .join(" ")}
          opacity={shard[0]![2] < 0 ? 0.4 : 1}
          fill={profile.glass}
          fillOpacity={0.11 + (index % 3) * 0.04}
          stroke={profile.glass}
          strokeWidth="0.65"
          strokeOpacity="0.7"
        />
      ))}
      {jester !== undefined && (
        <>
          {JESTER.faults.map((chain, index) => (
            <polyline
              key={index}
              data-jester-fault="true"
              points={chain.map((point) => project(CORE.points[point]!).join(",")).join(" ")}
              fill="none"
              stroke={jester.lime}
              strokeWidth="1.25"
              opacity={appearance.fault}
            />
          ))}
          {JESTER.faults.flat().map((point, index) => {
            const [x, y] = project(CORE.points[point]!);
            return (
              <g key={index} opacity={appearance.fault}>
                <circle cx={x} cy={y} r="3.2" fill={jester.lime} opacity="0.18" />
                <circle cx={x} cy={y} r="1.1" fill={jester.lime} />
              </g>
            );
          })}
          {JESTER.drips.map(([top, bottom], index) => {
            const from = project(top);
            const to = project(bottom);
            return (
              <line
                key={index}
                data-jester-drip="true"
                x1={from[0]}
                y1={from[1]}
                x2={to[0]}
                y2={to[1]}
                stroke={jester.lime}
                strokeWidth="1"
                opacity={appearance.fault}
              />
            );
          })}
        </>
      )}
      <g data-core-heart="true" transform={heartTransform}>
        {CORE.fragments.map((shard, index) => (
          <polygon
            key={index}
            points={shard.map((point) => project(point).join(",")).join(" ")}
            fill={appearance.coreColor}
            fillOpacity={Math.min(0.95, 0.5 * appearance.light)}
            stroke={appearance.coreColor}
            strokeWidth="0.5"
          />
        ))}
        <polygon
          points="180,165 169,183 180,201 191,183"
          fill={appearance.coreColor}
          stroke={appearance.coreColor}
          strokeWidth="0.7"
        />
      </g>
      {CORE.points
        .filter((_, index) => index % 7 === 0)
        .map((point, index) => {
          const [x, y] = project(point);
          return (
            <g key={index}>
              <circle cx={x} cy={y} r="3.6" fill={profile.violet} opacity="0.15" />
              <circle cx={x} cy={y} r="0.95" fill="#c8abff" />
            </g>
          );
        })}
      {jester !== undefined && appearance.face > 0 && (
        <>
          <polyline
            data-jester-grin="true"
            points={JESTER.grin.map((point) => project(point).join(",")).join(" ")}
            fill="none"
            stroke={jester.lime}
            strokeWidth="1.8"
            opacity={appearance.face}
          />
          {JESTER.grin.map((point, index) => {
            const [x, y] = project(point);
            return (
              <g key={index} opacity={appearance.face}>
                <circle cx={x} cy={y} r="3.5" fill={jester.lime} opacity="0.2" />
                <circle cx={x} cy={y} r="1.3" fill={jester.lime} />
              </g>
            );
          })}
          <circle
            cx={redEye[0]}
            cy={redEye[1]}
            r="14"
            fill={jester.red}
            opacity={appearance.face * 0.2}
          />
          <circle
            cx={redEye[0]}
            cy={redEye[1]}
            r="5.8"
            fill={jester.red}
            opacity={appearance.face}
          />
        </>
      )}
      <path d="M160 343h40 M180 339v8" stroke={profile.violet} strokeWidth="1.2" />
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
