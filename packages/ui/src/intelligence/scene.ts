import * as THREE from "three";

import type { CorePoint, IntelligenceProfile, IntelligenceState } from "./core.js";
import {
  buildCoreGeometry,
  buildJesterMarks,
  CORE_POSE,
  coreAppearance,
  coreBeat,
  JESTER_PROFILE,
  shouldAnimateCore,
  VESPER_PROFILE,
} from "./core.js";
import {
  body,
  crystals,
  dust,
  floor,
  glass,
  halo,
  lights,
  paint,
  plate,
  strands,
  type Shared,
} from "./materials.js";

/**
 * The intelligence core in three dimensions: a burning crystal heart, a cage of
 * nerves that fire round it, and plates of thick glass circling both. Every
 * surface is lit by the heart, and whatever is behind it is dimmer, so it reads
 * as a solid thing with a far side.
 */

export const CORE = buildCoreGeometry();
export const JESTER = buildJesterMarks(CORE);

const middleOf = (points: readonly CorePoint[]): CorePoint => {
  const mean = (axis: 0 | 1 | 2): number =>
    points.reduce((total, point) => total + point[axis], 0) / points.length;
  return [mean(0), mean(1), mean(2)];
};

/** Jester's cage is broken: a few plates have slipped outward and hang askew. */
export const JESTER_SLIP = CORE.shards.map((_, index) =>
  index === 2 || index === 7 || index === 11 ? 0.12 : 0,
);
const JESTER_TILT = CORE.shards.map((_, index) =>
  JESTER_SLIP[index] === 0 ? 0 : index % 2 === 0 ? 0.3 : -0.34,
);

export interface CoreOptions {
  maxFps?: number | undefined;
  /** For a core over glass or a bright desktop: a dark body behind it and denser plates. */
  solid?: boolean | undefined;
  /** Something outside to move to, such as music, 0 to 1. Read every frame. */
  level?: (() => number) | undefined;
}

export interface CoreScene {
  update: (state: IntelligenceState, profile: IntelligenceProfile) => void;
  dispose: () => void;
}

/** Where the camera stands; the plates at full stretch just fit. */
const CAMERA = 8.6;
/** At rest it moves slowly, so half the frames look the same. */
const RESTING_FPS = 30;

/** Points every `1 / steps` of the way along each segment, ends included once. */
function along(
  segments: ReadonlyArray<readonly [CorePoint, CorePoint]>,
  steps: number,
): CorePoint[] {
  return segments.flatMap(([from, to], segment) =>
    Array.from({ length: steps + (segment === segments.length - 1 ? 1 : 0) }, (_, step) => {
      const t = step / steps;
      return [
        from[0] + (to[0] - from[0]) * t,
        from[1] + (to[1] - from[1]) * t,
        from[2] + (to[2] - from[2]) * t,
      ] as CorePoint;
    }),
  );
}

/** Points per grin segment: the grin jitters a whole segment at a time, so it reads jagged. */
const GRIN_STEPS = 5;
const GRIN = along(
  JESTER.grin.slice(1).map((point, index) => [JESTER.grin[index]!, point] as const),
  GRIN_STEPS,
);

/** Follows a target with a little overshoot, so a change of state has weight. */
class Spring {
  private speed = 0;
  constructor(
    public value: number,
    private readonly stiffness: number,
    private readonly damping: number,
  ) {}
  /** No time passing means there is nothing to animate, so it goes straight there. */
  to(target: number, delta: number, moving: boolean): number {
    if (!moving) {
      this.value = target;
      this.speed = 0;
    } else {
      this.speed += ((target - this.value) * this.stiffness - this.speed * this.damping) * delta;
      this.value += this.speed * delta;
    }
    return this.value;
  }
}

export function createScene(
  host: HTMLDivElement,
  onUnavailable: () => void,
  { maxFps, solid = false, level }: CoreOptions,
): CoreScene | undefined {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: "low-power",
    });
  } catch {
    return undefined;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.domElement.setAttribute("aria-hidden", "true");
  renderer.domElement.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";
  host.appendChild(renderer.domElement);

  const heartColor = new THREE.Color(VESPER_PROFILE.violet);
  const shared: Shared = {
    time: { value: 0 },
    energy: { value: 0 },
    beat: { value: 0 },
    light: { value: 1 },
    heart: { value: heartColor },
    scale: { value: 1 },
    away: { value: CAMERA },
    solid: { value: solid ? 1 : 0 },
    drift: { value: 0 },
  };

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 40);
  /** Turns to look about; everything but the floor and the halo is in it. */
  const world = new THREE.Group();
  scene.add(world);

  const air = body(shared);
  air.renderOrder = -2;
  scene.add(air);
  const pool = floor(shared);
  pool.visible = !solid;
  scene.add(pool);

  const cage = new THREE.Group();
  const nerves = strands(
    shared,
    CORE.edges.map(([a, b]) => [CORE.points[a]!, CORE.points[b]!] as const),
    VESPER_PROFILE.violet,
    1,
  );
  const nodes = lights(shared, CORE.points, 9, "#b9a0ff", 1);
  const junctions = lights(
    shared,
    CORE.points.filter((_, index) => index % 6 === 0),
    34,
    VESPER_PROFILE.violet,
    1,
  );
  cage.add(nerves, nodes, junctions);
  world.add(cage);

  // A finer cage close round the heart, turning the other way.
  const lattice = new THREE.IcosahedronGeometry(0.92, 2);
  const wires = new THREE.WireframeGeometry(lattice);
  const wireEnds = wires.getAttribute("position");
  const wire = (index: number): CorePoint => [
    wireEnds.getX(index),
    wireEnds.getY(index),
    wireEnds.getZ(index),
  ];
  const inner = strands(
    shared,
    Array.from({ length: wireEnds.count / 2 }, (_, index) => [
      wire(index * 2),
      wire(index * 2 + 1),
    ]),
    VESPER_PROFILE.violet,
    1.6,
  );
  lattice.dispose();
  wires.dispose();
  world.add(inner);

  const heart = crystals(shared);
  heart.renderOrder = -1;
  world.add(heart);
  const glow = halo(shared);
  glow.renderOrder = 1;
  scene.add(glow);
  world.add(dust(shared));

  const glassMaterial = glass(shared, VESPER_PROFILE.glass);
  const plates = CORE.shards.map((shard, index) => {
    const middle = middleOf(shard);
    const pivot = new THREE.Group();
    const mesh = new THREE.Mesh(
      plate(shard, middle, shard.length === 3 ? 0.035 : 0.055),
      glassMaterial,
    );
    pivot.add(mesh);
    world.add(pivot);
    return {
      pivot,
      mesh,
      home: new THREE.Vector3(...middle),
      out: new THREE.Vector3(...middle).normalize(),
      // Neighbouring heights pass one another, so the shell never turns as one piece.
      pace: (index % 2 === 0 ? 1 : -0.7) * (0.75 + ((index * 0.37) % 1) * 0.6),
      open: new Spring(0, 34 + (index % 5) * 9, 5.5),
    };
  });

  const jesterColors = JESTER_PROFILE.jester!;
  const faultEdges = JESTER.faults.flatMap((chain) =>
    chain
      .slice(1)
      .map((point, index) => [CORE.points[chain[index]!]!, CORE.points[point]!] as const),
  );
  const faultLines = strands(shared, faultEdges, jesterColors.lime, 1);
  const faultLights = lights(shared, along(faultEdges, 6), 13, jesterColors.lime, 1);
  const redSparks = lights(
    shared,
    Array.from({ length: 6 }, () => [0, 0, 0] as CorePoint),
    26,
    jesterColors.red,
    1,
  );
  const redSparkPositions = redSparks.geometry.getAttribute("position") as THREE.BufferAttribute;
  const faults = new THREE.Group();
  faults.add(faultLines, faultLights, redSparks);
  cage.add(faults);
  const limeMarks = [faultLines, faultLights];
  const jesterOnly: THREE.Object3D[] = [faults];
  // A drip hangs from a plate or from a fault, and has to move with it.
  for (const drip of JESTER.drips) {
    const owner = CORE.shards.findIndex((shard) => shard.includes(drip[0]));
    const line = strands(shared, [drip], jesterColors.lime, owner < 0 ? 1 : 0);
    const bead = lights(shared, along([drip], 4), 11, jesterColors.lime, owner < 0 ? 1 : 0);
    const hang = new THREE.Group();
    hang.add(line, bead);
    limeMarks.push(line, bead);
    if (owner < 0) faults.add(hang);
    else {
      hang.position.copy(plates[owner]!.home).negate();
      plates[owner]!.mesh.add(hang);
      jesterOnly.push(hang);
    }
  }

  const redEye = lights(shared, [JESTER.redEye], 190, jesterColors.red);
  const redEyeCore = lights(shared, [JESTER.redEye], 52, jesterColors.red);
  const grin = lights(shared, GRIN, 24, jesterColors.lime);
  const grinPositions = grin.geometry.getAttribute("position") as THREE.BufferAttribute;
  const faceMarks = new THREE.Group();
  for (const mark of [redEye, redEyeCore, grin]) mark.renderOrder = 2;
  faceMarks.add(redEye, redEyeCore, grin);
  world.add(faceMarks);

  let state: IntelligenceState = "idle";
  let profile = VESPER_PROFILE;
  let visible = false;
  let disposed = false;
  let lost = false;
  let frame = 0;
  let frames = 0;
  let totalDraw = 0;
  let maxDraw = 0;
  let lastTime = 0;
  let elapsed = 0;
  let turned = 0;
  let spin = 0;
  let flow = 0;
  let light = 0;
  let beat = 0;
  let face = 0;
  let fault = 0;
  const yaw = new Spring(0, 16, 5.5);
  const pitch = new Spring(0, 16, 5.5);
  const lean = new Spring(0, 22, 6);
  const energy = new Spring(0.35, 14, 6);
  /** Where the pointer is from the core, each way from -1 to 1, and when it last moved. */
  const pointer = { x: 0, y: 0, at: -Infinity };
  const targetHeartColor = new THREE.Color(VESPER_PROFILE.violet);
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

  const canDraw = (): boolean => !disposed && !lost && visible && !document.hidden;
  const animate = (): boolean =>
    canDraw() && shouldAnimateCore(motion.matches, visible, document.hidden);

  /** Looks at the pointer while it moves, and otherwise about the room, a few seconds a glance. */
  const gaze = (now: number): readonly [number, number] => {
    if (state !== "asleep" && now - pointer.at < 2500) return [pointer.x * 0.5, pointer.y * 0.32];
    const glance = Math.floor(elapsed / 3.7);
    const pick = (salt: number): number => {
      const value = Math.sin(glance * 12.9898 + salt) * 43758.5453;
      return (value - Math.floor(value)) * 2 - 1;
    };
    const room = state === "asleep" ? 0.15 : state === "waiting_for_approval" ? 0.3 : 1;
    return [pick(1) * 0.42 * room, pick(2) * 0.2 * room];
  };

  const drawJester = (
    jester: NonNullable<IntelligenceProfile["jester"]>,
    moving: boolean,
  ): void => {
    for (const mark of limeMarks) {
      paint(mark, jester.lime);
      mark.material.uniforms.intensity!.value = fault * 1.3;
    }
    for (const mark of [redEye, redEyeCore, redSparks]) {
      paint(mark, jester.red);
      mark.material.uniforms.intensity!.value = mark === redSparks ? fault * 1.4 : face * 1.4;
    }
    redSparks.visible = moving;
    const nervous = moving && state === "thinking";
    paint(grin, jester.lime);
    grin.material.uniforms.intensity!.value =
      face *
      (state === "speaking"
        ? 1.2 + beat * 0.8
        : nervous
          ? 1.1 + Math.sin(elapsed * 31) * 0.2
          : 1.3);
    GRIN.forEach((point, index) => {
      const segment = Math.round(index / GRIN_STEPS);
      const jitter =
        nervous && segment % 2 === 1 ? Math.sin(elapsed * 27 + segment * 2.3) * 0.035 : 0;
      grinPositions.setXYZ(index, point[0], point[1] + jitter, point[2]);
    });
    grinPositions.needsUpdate = true;
    for (let index = 0; index < redSparkPositions.count; index += 1) {
      const [from, to] = faultEdges[(index * 3) % faultEdges.length]!;
      const travel = (elapsed * 1.6 + index * 0.217) % 1;
      redSparkPositions.setXYZ(
        index,
        THREE.MathUtils.lerp(from[0], to[0], travel),
        THREE.MathUtils.lerp(from[1], to[1], travel),
        THREE.MathUtils.lerp(from[2], to[2], travel),
      );
    }
    redSparkPositions.needsUpdate = true;
  };

  const render = (now: number): void => {
    const started = performance.now();
    const appearance = coreAppearance(state, profile);
    const pose = CORE_POSE[state];
    const jester = profile.jester;
    const moving = animate();
    const delta = moving ? Math.min(0.05, Math.max(0, (now - lastTime) / 1000)) : 0;
    lastTime = now;
    const ease = (from: number, to: number, rate: number): number =>
      moving ? THREE.MathUtils.lerp(from, to, 1 - Math.exp(-delta * rate)) : to;

    elapsed += delta;
    const outside = moving ? Math.min(1, Math.max(0, level?.() ?? 0)) : 0;
    energy.to(pose.energy, delta, moving);
    light = ease(light, appearance.light, 5);
    spin = ease(spin, pose.spin, 2);
    flow = ease(flow, pose.flow, 3);
    beat = ease(beat, moving ? Math.min(1.3, coreBeat(state, elapsed) + outside) : 0, 22);
    face = ease(face, appearance.face, 5);
    fault = ease(fault, appearance.fault, 5);
    turned += delta * spin;
    targetHeartColor.set(appearance.coreColor);
    heartColor.lerp(targetHeartColor, moving ? 1 - Math.exp(-delta * 8) : 1);

    shared.time.value = elapsed;
    shared.energy.value = Math.min(1.2, Math.max(0, energy.value + outside * 0.4));
    shared.beat.value = beat;
    shared.light.value = light * (solid ? 1.18 : 1);
    shared.drift.value = (shared.drift.value + delta * (0.012 + flow * 0.22) + 1) % 1;

    const [lookX, lookY] = moving ? gaze(now) : [0.3, 0.12];
    world.rotation.set(
      pitch.to(lookY, delta, moving) + Math.sin(elapsed * 0.4) * 0.05,
      yaw.to(lookX, delta, moving),
      Math.sin(elapsed * 0.31) * 0.05,
    );
    // Leans in to listen.
    world.position.set(
      0,
      Math.sin(elapsed * 0.6) * 0.05,
      lean.to(state === "listening" ? 0.35 : state === "asleep" ? -0.3 : 0, delta, moving),
    );
    world.scale.setScalar(appearance.expansion + beat * 0.02);
    air.position.copy(world.position);
    air.scale.copy(world.scale);
    cage.rotation.y = elapsed * 0.08 + turned * 0.35;
    inner.rotation.set(elapsed * 0.11, -elapsed * 0.17 - turned * 0.8, 0);

    const sway = 0.1 + pose.energy * 0.07;
    plates.forEach(({ pivot, mesh, home, out, pace, open }, index) => {
      const slip = jester === undefined ? 0 : JESTER_SLIP[index]!;
      const tremor =
        jester === undefined
          ? 0
          : Math.sin(elapsed * (3.7 + index * 0.13) + index * 2.1) * 0.012 * (1 + pose.energy);
      const off =
        open.to(pose.open + slip, delta, moving) +
        Math.sin(elapsed * 0.9 + index * 1.7) * 0.035 +
        beat * (0.03 + (index % 4) * 0.022) +
        tremor;
      pivot.rotation.y = turned * pace + Math.sin(elapsed * 0.23 + index) * 0.08;
      mesh.position.copy(home).addScaledVector(out, off);
      mesh.rotation.set(
        Math.sin(elapsed * 0.7 + index * 2.3) * sway,
        Math.sin(elapsed * 0.53 + index * 1.1) * sway,
        Math.sin(elapsed * 0.41 + index * 3.1) * sway +
          (jester === undefined ? 0 : JESTER_TILT[index]!),
      );
    });

    // Jester's heart slides aside to be its violet eye.
    heart.position.set(...JESTER.violetEye).multiplyScalar(face);
    heart.rotation.set(Math.sin(elapsed * 0.5) * 0.4, elapsed * 0.3 + turned * 0.6, elapsed * 0.17);
    heart.scale.setScalar(
      (state === "asleep" ? 0.95 : 1.15) * (1 + beat * 0.1) * (1 - face * 0.45),
    );
    glow.position.copy(heart.position).applyEuler(world.rotation).add(world.position);
    glow.scale.setScalar(1 - face * 0.4);

    // In a corner of the page there is no room for every nerve, so the heart and the glass carry it.
    const room = Math.min(1, 0.25 + host.clientWidth / 320);
    paint(nerves, appearance.color);
    nerves.material.uniforms.intensity!.value = 0.85 * light * room;
    paint(inner, heartColor);
    inner.material.uniforms.intensity!.value = 0.6 * light * room;
    nodes.material.uniforms.intensity!.value = 0.75 * light * room;
    paint(junctions, appearance.color);
    junctions.material.uniforms.intensity!.value = light * (0.55 + beat * 0.35);
    paint({ material: glassMaterial }, profile.glass, "tint");

    for (const mark of jesterOnly) mark.visible = jester !== undefined;
    faceMarks.visible = face > 0.001;
    if (jester !== undefined) drawJester(jester, moving);

    renderer.render(scene, camera);
    const duration = performance.now() - started;
    frames += 1;
    totalDraw += duration;
    maxDraw = Math.max(maxDraw, duration);
    host.dataset.coreFrames = String(frames);
    host.dataset.coreDrawMs = duration.toFixed(3);
    host.dataset.coreTotalDrawMs = totalDraw.toFixed(3);
    host.dataset.coreMaxDrawMs = maxDraw.toFixed(3);
    host.dataset.coreHeartColor = `#${heartColor.getHexString()}`;
  };
  const tick = (now: number): void => {
    frame = 0;
    if (!animate()) return;
    const cap = state === "idle" || state === "asleep" ? RESTING_FPS : Infinity;
    // A little early counts as due, or a 60 Hz screen would settle on every third frame.
    if (now - lastTime >= 1000 / Math.min(cap, maxFps ?? Infinity) - 4) render(now);
    frame = requestAnimationFrame(tick);
  };
  const reconcile = (): void => {
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    const active = animate();
    host.dataset.coreRunning = String(active);
    host.dataset.coreVisible = String(canDraw());
    lastTime = performance.now();
    if (canDraw()) render(lastTime);
    if (active) frame = requestAnimationFrame(tick);
  };
  const resize = (): void => {
    const { width, height } = host.getBoundingClientRect();
    if (width <= 0 || height <= 0 || disposed || lost) return;
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.position.z = Math.max(CAMERA, CAMERA / camera.aspect);
    camera.updateProjectionMatrix();
    shared.away.value = camera.position.z;
    // Points are sized for a sphere 480 pixels across, and shrink with it.
    shared.scale.value = (Math.min(width, height) / 480) * renderer.getPixelRatio();
    reconcile();
  };
  const look = (event: PointerEvent): void => {
    const box = host.getBoundingClientRect();
    const within = (value: number): number => Math.max(-1, Math.min(1, value));
    pointer.x = within((event.clientX - box.x - box.width / 2) / 600);
    pointer.y = within((event.clientY - box.y - box.height / 2) / 400);
    pointer.at = performance.now();
  };
  window.addEventListener("pointermove", look, { passive: true });
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(host);
  const intersectionObserver = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting === true;
    reconcile();
  });
  intersectionObserver.observe(host);
  document.addEventListener("visibilitychange", reconcile);
  motion.addEventListener("change", reconcile);
  const contextLost = (event: Event): void => {
    event.preventDefault();
    lost = true;
    renderer.domElement.style.display = "none";
    reconcile();
    onUnavailable();
  };
  renderer.domElement.addEventListener("webglcontextlost", contextLost);
  resize();

  return {
    update(nextState, nextProfile) {
      state = nextState;
      profile = nextProfile;
      reconcile();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      host.dataset.coreRunning = "false";
      window.removeEventListener("pointermove", look);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      document.removeEventListener("visibilitychange", reconcile);
      motion.removeEventListener("change", reconcile);
      renderer.domElement.removeEventListener("webglcontextlost", contextLost);
      scene.traverse((object) => {
        if (
          object instanceof THREE.Mesh ||
          object instanceof THREE.Line ||
          object instanceof THREE.Points
        ) {
          const drawable = object as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
          drawable.geometry.dispose();
          drawable.material.dispose();
        }
      });
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
