/** `asleep`: an agent that must load a model before it can answer, not yet woken. */
export type IntelligenceState =
  "asleep" | "idle" | "listening" | "thinking" | "speaking" | "waiting_for_approval";

export interface IntelligenceProfile {
  readonly name: "vesper" | "jester";
  readonly violet: string;
  readonly glass: string;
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
  glass: "#afb9e6",
  approval: "#ffc16c",
};

/**
 * The owner's pick (2026-10-08, `docs/design/assets/jester/core-c-hidden-grin.png`):
 * Vesper's cage cracked along lime fault lines, whose red eye and grin surface
 * only while Jester is thinking or speaking.
 */
export const JESTER_PROFILE: IntelligenceProfile = {
  name: "jester",
  violet: "#8856ff",
  glass: "#afb9e6",
  approval: "#ffc16c",
  jester: { lime: "#b6ff3b", red: "#ff3b5c" },
};

export function profileFor(identityId: "vesper" | "jester"): IntelligenceProfile {
  return identityId === "jester" ? JESTER_PROFILE : VESPER_PROFILE;
}

export type CorePoint = readonly [number, number, number];

const SHARDS = 18;

/** An even spread of directions over a sphere: outward, then the two along its surface. */
export function facing(
  index: number,
  count: number,
  turn: number,
): readonly [CorePoint, CorePoint, CorePoint] {
  const y = 1 - ((index + 0.5) / count) * 2;
  const ring = Math.sqrt(1 - y * y);
  const angle = index * 2.399963 + turn;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  return [
    [cosine * ring, y, sine * ring],
    [-sine, 0, cosine],
    [-cosine * y, ring, -sine * y],
  ];
}

export function buildCoreGeometry(): {
  points: CorePoint[];
  edges: Array<readonly [number, number]>;
  shards: CorePoint[][];
  fragments: CorePoint[][];
} {
  const points: CorePoint[] = [];
  const edges: Array<readonly [number, number]> = [];
  const random = (index: number): number => {
    const value = Math.sin(index * 127.1 + 311.7) * 43758.5453;
    return value - Math.floor(value);
  };

  for (let index = 0; index < 168; index += 1) {
    const y = 1 - (index / 167) * 2;
    const radius = Math.sqrt(1 - y * y);
    const angle = index * 2.399 + random(index) * 0.9;
    const scale = 1.78 * (0.85 + random(index + 200) * 0.23);
    points.push([Math.cos(angle) * radius * scale, y * scale, Math.sin(angle) * radius * scale]);
  }
  const connected = new Set<string>();
  points.forEach((point, index) => {
    const neighbors = points
      .map((other, target) => ({
        target,
        distance: Math.hypot(point[0] - other[0], point[1] - other[1], point[2] - other[2]),
      }))
      .filter(({ target }) => target !== index)
      .sort((a, b) => a.distance - b.distance);
    const targets = neighbors.slice(0, 6).map(({ target }) => target);
    const earlier = neighbors.find(({ target }) => target < index);
    if (earlier !== undefined) targets.push(earlier.target);
    for (const target of targets) {
      const a = Math.min(index, target);
      const b = Math.max(index, target);
      const key = `${a}:${b}`;
      if (!connected.has(key)) {
        connected.add(key);
        edges.push([a, b]);
      }
    }
  });

  // Plates of glass all round the sphere, each lying along its surface.
  const shards: CorePoint[][] = [];
  for (let index = 0; index < SHARDS; index += 1) {
    const [out, across, up] = facing(index, SHARDS, random(index + 500) * 0.5);
    const large = index % 3 !== 1;
    const reach = 1.8 + random(index + 600) * 0.22;
    const size = large ? 0.5 + random(index + 700) * 0.2 : 0.24 + random(index + 700) * 0.1;
    const lean = random(index + 750) * 1.2 - 0.6;
    const corners = large && index % 4 !== 0 ? 4 : 3;
    shards.push(
      Array.from({ length: corners }, (_, corner): CorePoint => {
        const angle =
          ((corner + (random(index * 7 + corner + 900) - 0.5) * 0.8) / corners) * Math.PI * 2;
        const length = size * (0.6 + random(index * 5 + corner + 950) * 0.8);
        const x = Math.cos(angle) * length * 0.72;
        const y = Math.sin(angle) * length * 1.28;
        const u = x * Math.cos(lean) - y * Math.sin(lean);
        const v = x * Math.sin(lean) + y * Math.cos(lean);
        const at = (axis: 0 | 1 | 2): number => out[axis] * reach + across[axis] * u + up[axis] * v;
        return [at(0), at(1), at(2)];
      }),
    );
  }
  const fragments: CorePoint[][] = [];
  for (let index = 0; index < 14; index += 1) {
    const [out] = facing(index, 14, 0);
    const radius = 0.18 + random(index + 800) * 0.27;
    const [x, y, z] = [out[0] * radius, out[1] * radius, out[2] * radius];
    const size = 0.045 + random(index + 1100) * 0.073;
    fragments.push([
      [x, y + size, z],
      [x - size * 0.63, y - size * 0.6, z + size],
      [x + size * 0.74, y - size, z - size * 0.2],
    ]);
  }
  return { points, edges, shards, fragments };
}

export function shouldAnimateCore(reduced: boolean, visible: boolean, hidden: boolean): boolean {
  return !reduced && visible && !hidden;
}

/** How the core carries itself in each state. The scene eases from one to the next. */
export interface CorePose {
  /** Overall liveliness: how hard the heart burns and how often the cage fires. */
  readonly energy: number;
  /** How fast the plates circle, in radians a second. */
  readonly spin: number;
  /** How far the plates stand off from the sphere; negative draws them in. */
  readonly open: number;
  /** Which way the dust runs: inward while it listens, outward while it speaks. */
  readonly flow: number;
}

export const CORE_POSE: Record<IntelligenceState, CorePose> = {
  asleep: { energy: 0.08, spin: 0.03, open: -0.2, flow: 0 },
  idle: { energy: 0.36, spin: 0.09, open: 0, flow: 0 },
  listening: { energy: 0.55, spin: 0.07, open: 0.13, flow: -1 },
  thinking: { energy: 0.8, spin: 0.75, open: -0.1, flow: 0 },
  speaking: { energy: 1, spin: 0.2, open: 0.07, flow: 1 },
  waiting_for_approval: { energy: 0.6, spin: 0.05, open: 0.04, flow: 0 },
};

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
  /** How bright Jester's lime faults and drips run, 0 to 1; always 0 for Vesper. */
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

export interface JesterMarks {
  /** Two chains of point indices along the cage's own edges, lit lime. */
  faults: number[][];
  /** Lit nodes in a smile below the centre, on the cage's front. */
  grin: CorePoint[];
  redEye: CorePoint;
  /** Where the violet heart moves to as the face surfaces. */
  violetEye: CorePoint;
  /** Lime drips: [top, bottom], straight down. */
  drips: Array<readonly [CorePoint, CorePoint]>;
}

/** On the cage's front surface at (x, y), a little proud of it. */
function front(x: number, y: number): CorePoint {
  return [x, y, Math.sqrt(Math.max(0.04, 1.78 * 1.78 - x * x - y * y)) + 0.05];
}

/**
 * Where Jester's marks sit on the shared cage. Deterministic, like the cage,
 * so the static fallback and the WebGL scene draw the same face.
 */
export function buildJesterMarks(core: ReturnType<typeof buildCoreGeometry>): JesterMarks {
  const { points, edges, shards } = core;
  const neighbours = points.map((): number[] => []);
  for (const [a, b] of edges) {
    neighbours[a]!.push(b);
    neighbours[b]!.push(a);
  }
  const distance = (index: number, [x, y]: readonly [number, number]): number =>
    Math.hypot(points[index]![0] - x, points[index]![1] - y);

  // Greedy walk across the front of the cage, along edges it already has.
  const walk = (from: readonly [number, number], to: readonly [number, number]): number[] => {
    const facing = points.map((_, index) => index).filter((index) => points[index]![2] > 0);
    let current = facing.reduce((best, index) =>
      distance(index, from) < distance(best, from) ? index : best,
    );
    const path = [current];
    while (distance(current, to) > 0.3) {
      const next = neighbours[current]!.filter(
        (index) => points[index]![2] > 0 && !path.includes(index),
      ).sort((a, b) => distance(a, to) - distance(b, to))[0];
      if (next === undefined || distance(next, to) >= distance(current, to)) break;
      path.push(next);
      current = next;
    }
    return path;
  };
  const faults = [walk([-1.1, 1.35], [0.85, -1.45]), walk([0.55, 1.6], [1.35, -0.35])];

  const grin: CorePoint[] = [];
  for (let step = 0; step <= 10; step += 1) {
    const t = step / 5 - 1;
    grin.push(front(t * 0.95, -0.62 + 0.42 * t * t));
  }

  const drips: Array<readonly [CorePoint, CorePoint]> = [];
  const drip = (top: CorePoint, index: number): void => {
    const length = 0.15 + ((index * 37) % 10) * 0.03;
    drips.push([top, [top[0], top[1] - length, top[2]]]);
  };
  shards.forEach((shard, index) => {
    const lowest = shard.reduce((low, point) => (point[1] < low[1] ? point : low));
    if (lowest[1] < 0) drip(lowest, index);
  });
  faults
    .flat()
    .filter((index, order) => points[index]![1] < 0 && order % 2 === 0)
    .forEach((index) => drip(points[index]!, index));

  return {
    faults,
    grin,
    redEye: front(-0.62, 0.42),
    violetEye: front(0.62, 0.42),
    drips: drips.slice(0, 24),
  };
}
