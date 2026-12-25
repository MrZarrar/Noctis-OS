import * as THREE from "three";

import type { IntelligenceProfile, IntelligenceState } from "./core.js";
import { coreAppearance, coreBeat, shouldAnimateCore, VESPER_PROFILE } from "./core.js";
import {
  BODY_FRAGMENT,
  BODY_VERTEX,
  DUST_FRAGMENT,
  DUST_VERTEX,
  HALO_FRAGMENT,
  HALO_VERTEX,
  RIPPLES,
} from "./shaders.js";

/**
 * The intelligence core as a drop of dark liquid glass with a flock of light
 * inside it. The liquid is the body: thick and slow when left alone, springy
 * when something touches it. The particles are the mind: they drift, gather,
 * wind into a vortex and, when the work goes on, break through the skin and
 * circle it before falling back in.
 *
 * What makes it someone is the face: eyes that jump from one thing to the next
 * and rest there, blink, lead the body when it turns, and settle on the owner
 * when it is the owner's turn.
 *
 * Each frame draws the flock into a texture, then the drop, which bends that
 * texture as glass would, then the particles that are outside it.
 */

export interface CoreOptions {
  maxFps?: number | undefined;
  /** For a core over glass or a bright desktop: denser liquid, and shade round it. */
  solid?: boolean | undefined;
  /** Something outside to move to, such as music, 0 to 1. Read every frame. */
  level?: (() => number) | undefined;
}

export interface CoreScene {
  update: (state: IntelligenceState, profile: IntelligenceProfile) => void;
  /** Lets it fall apart into particles and come together again. */
  wake: () => void;
  dispose: () => void;
}

const CAMERA = 8.6;
const RADIUS = 1.58;
/** At rest it moves slowly, so half the frames look the same. */
const RESTING_FPS = 30;
/** Moving to music, whatever `maxFps` says: a kick is too quick for less. */
const HEARD_FPS = 60;
const WAKE_S = 3.4;
/** Hidden for this long, coming back is an arrival and it wakes again. */
const AWAY_MS = 30_000;
/** The room's light, the pale blue of the rest of Noctis. */
const BLUE = "#7cc4ff";

/** How the drop carries itself in each state. The scene eases from one to the next. */
interface Pose {
  /** How fast the flock turns, in radians a second. */
  turn: number;
  /** How fast the liquid and the flock's currents run. */
  flow: number;
  /** How far the skin rolls. */
  amp: number;
  vortex: number;
  gather: number;
  ring: number;
  pulse: number;
}

const POSE: Record<IntelligenceState, Pose> = {
  asleep: { turn: 0.03, flow: 0.18, amp: 0.02, vortex: 0, gather: 0, ring: 0, pulse: 0 },
  idle: { turn: 0.14, flow: 0.55, amp: 0.05, vortex: 0, gather: 0, ring: 0, pulse: 0 },
  listening: { turn: 0.2, flow: 0.8, amp: 0.035, vortex: 0, gather: 1, ring: 0, pulse: 0 },
  thinking: { turn: 1.7, flow: 1.35, amp: 0.045, vortex: 1, gather: 0, ring: 0, pulse: 0 },
  speaking: { turn: 0.35, flow: 1.1, amp: 0.05, vortex: 0, gather: 0, ring: 0, pulse: 1 },
  waiting_for_approval: {
    turn: 0.42,
    flow: 0.3,
    amp: 0.012,
    vortex: 0,
    gather: 0,
    ring: 1,
    pulse: 0,
  },
};

/** What the eyes do in each state. */
interface Look {
  open: number;
  smile: number;
  /** Positive lifts the outer corners, negative the inner ones, as in a question. */
  slant: number;
  /** The head tipped to one side. */
  tip: number;
  /** How much of the time it looks at the owner, 0 to 1. */
  meets: number;
  /** How far it looks away, round and up, and the middle height of those looks. */
  roam: readonly [number, number, number];
  /** The shortest and longest it rests on one thing, in seconds. */
  rest: readonly [number, number];
}

const LOOK: Record<IntelligenceState, Look> = {
  asleep: { open: 0, smile: 0, slant: 0, tip: 0.06, meets: 1, roam: [0, 0, 0], rest: [9, 9] },
  idle: {
    open: 0.72,
    smile: 0.06,
    slant: 0.06,
    tip: 0,
    meets: 0.45,
    roam: [0.4, 0.14, 0.02],
    rest: [1.1, 3.6],
  },
  listening: {
    open: 0.92,
    smile: 0,
    slant: 0,
    tip: 0.13,
    meets: 0.92,
    roam: [0.12, 0.08, 0],
    rest: [1.6, 3.4],
  },
  thinking: {
    open: 0.46,
    smile: 0.1,
    slant: 0.16,
    tip: -0.05,
    meets: 0.1,
    roam: [0.36, 0.08, 0.17],
    rest: [0.45, 1.5],
  },
  speaking: {
    open: 0.82,
    smile: 0.24,
    slant: 0.04,
    tip: 0.04,
    meets: 0.78,
    roam: [0.3, 0.12, 0.06],
    rest: [0.9, 2.4],
  },
  waiting_for_approval: {
    open: 0.86,
    smile: 0,
    slant: -0.1,
    tip: 0.09,
    meets: 1,
    roam: [0, 0, 0],
    rest: [2, 4],
  },
};
const BLINK_S = 0.21;

/** Follows a target and overshoots a little, which is what makes it feel like liquid. */
export class Spring {
  private speed = 0;
  constructor(
    public value: number,
    private readonly stiffness: number,
    private readonly damping: number,
  ) {}
  kick(speed: number): void {
    this.speed += speed;
  }
  to(target: number, delta: number): number {
    // In small steps: one long frame would throw a stiff spring further out each time.
    const steps = Math.ceil(delta * 120);
    const step = delta / steps;
    for (let index = 0; index < steps; index += 1) {
      this.speed += ((target - this.value) * this.stiffness - this.speed * this.damping) * step;
      this.value += this.speed * step;
    }
    return this.value;
  }
}

/** A colour as the screen has it, because the shaders do no conversion of their own. */
const screen = (value: string): THREE.Color => new THREE.Color(value).convertLinearToSRGB();

/** Repeatable, so the flock is the same flock every time. */
function randomly(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

/** Points through a ball, thicker towards the middle, each with four numbers of its own. */
function flock(count: number): THREE.BufferGeometry {
  const random = randomly(7);
  const at = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 4);
  for (let index = 0; index < count; index += 1) {
    const y = random() * 2 - 1;
    const angle = random() * Math.PI * 2;
    const far = random() ** 0.5 * 0.92;
    const ring = Math.sqrt(1 - y * y);
    at.set([Math.cos(angle) * ring * far, y * far, Math.sin(angle) * ring * far], index * 3);
    seeds.set([random(), random(), random(), random()], index * 4);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(at, 3));
  geometry.setAttribute("seed", new THREE.BufferAttribute(seeds, 4));
  return geometry;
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
  // A core left on screen beside a game draws fewer pixels and fewer particles.
  const light_ = maxFps !== undefined;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, light_ ? 1.5 : 2));
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = false;
  renderer.domElement.setAttribute("aria-hidden", "true");
  renderer.domElement.style.cssText =
    "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;";
  host.appendChild(renderer.domElement);

  // Mipmaps of the flock are its glow: a blur that costs nothing extra.
  const inside = new THREE.WebGLRenderTarget(2, 2, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
  });

  const heart = new THREE.Color(VESPER_PROFILE.violet);
  const heartTarget = heart.clone();
  const value = <T>(initial: T): { value: T } => ({ value: initial });
  const u = {
    uTime: value(0),
    uBeat: value(0),
    uLight: value(0.7),
    uForm: value(1),
    uHeart: value(screen(VESPER_PROFILE.violet)),
    uPull: value(new THREE.Vector3()),
    uFlow: value(0),
    uAmp: value(0.05),
    uTwist: value(0),
    uTwistTurn: value(0),
    uSquash: value(0),
    uAxis: value(new THREE.Vector3(0, 1, 0)),
    uTremor: value(0),
    uRipple: value(Array.from({ length: RIPPLES }, () => new THREE.Vector4(0, 1, 0, 0))),
    uAge: value(Array.from({ length: RIPPLES }, () => 99)),
    uInside: value(inside.texture),
    uSolid: value(solid ? 1 : 0),
    uFace: value(0),
    uViolet: value(screen(VESPER_PROFILE.violet)),
    uBlue: value(screen(BLUE)),
    uLime: value(screen("#b6ff3b")),
    uRed: value(screen("#ff3b5c")),
    uEyes: value(0),
    uVoice: value(0),
    uGaze: value(new THREE.Vector3()),
    uLids: value(new THREE.Vector2(0, 0)),
    uSmile: value(0),
    uSlant: value(0),
    uIris: value(new THREE.Vector2()),
    uTurn: value(0),
    uVortex: value(0),
    uGather: value(0),
    uEscape: value(0),
    uRing: value(0),
    uPulse: value(0),
    uScale: value(1),
    uRadius: value(RADIUS),
    uFault: value(0),
  };

  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 40);
  const world = new THREE.Group();
  const flockGeometry = flock(light_ ? 7000 : 13000);
  const dust = (inner: boolean): THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial> => {
    const points = new THREE.Points(
      flockGeometry,
      new THREE.ShaderMaterial({
        uniforms: { ...u, uInner: value(inner ? 1 : 0) },
        vertexShader: DUST_VERTEX,
        fragmentShader: DUST_FRAGMENT,
        transparent: true,
        premultipliedAlpha: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        depthTest: !inner,
      }),
    );
    points.frustumCulled = false;
    return points;
  };
  const innerScene = new THREE.Scene();
  const innerWorld = new THREE.Group();
  innerWorld.add(dust(true));
  innerScene.add(innerWorld);

  const scene = new THREE.Scene();
  const halo = new THREE.Mesh(
    new THREE.PlaneGeometry(3.3, 3.3),
    new THREE.ShaderMaterial({
      uniforms: u,
      vertexShader: HALO_VERTEX,
      fragmentShader: HALO_FRAGMENT,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      depthTest: false,
    }),
  );
  halo.renderOrder = -1;
  scene.add(halo);
  const body = new THREE.Mesh(
    new THREE.SphereGeometry(1, 128, 88),
    new THREE.ShaderMaterial({
      uniforms: u,
      vertexShader: BODY_VERTEX,
      fragmentShader: BODY_FRAGMENT,
      transparent: true,
      premultipliedAlpha: true,
    }),
  );
  body.frustumCulled = false;
  world.add(body);
  const outer = dust(false);
  outer.renderOrder = 1;
  world.add(outer);
  scene.add(world);

  let state: IntelligenceState = "idle";
  let profile = VESPER_PROFILE;
  let visible = false;
  let seen = false;
  let disposed = false;
  let lost = false;
  let frame = 0;
  let frames = 0;
  let totalDraw = 0;
  let maxDraw = 0;
  let lastTime = 0;
  let elapsed = 0;
  let sizeDue = true;
  let inState = 0;
  let forming = WAKE_S;
  let hiddenAt = 0;
  let nextStir = 3;
  let nextRing = 0;
  let nextRipple = 0;
  let lastOutside = 0;
  let turnSpeed = 0.14;
  let flowSpeed = 0.55;
  const pose = { ...POSE.idle };
  // Thick: these take their time.
  const pullX = new Spring(0, 26, 4.2);
  const pullY = new Spring(0, 26, 4.2);
  const pullZ = new Spring(0, 26, 4.2);
  // Springy: this one rings a few times when it is struck.
  const squash = new Spring(0, 95, 3.4);
  const size = new Spring(1, 60, 5);
  const yaw = new Spring(0, 14, 5);
  const pitch = new Spring(0, 14, 5);
  // Eyes jump and stop; the head comes after them.
  const eyeX = new Spring(0, 420, 36);
  const eyeY = new Spring(0, 420, 36);
  const tip = new Spring(0, 30, 7);
  const lids = new Spring(0, 130, 17);
  const smile = new Spring(0, 90, 15);
  const slant = new Spring(0, 90, 15);
  const aim = { x: 0, y: 0 };
  let nextLook = 0;
  let nextBlink = 2;
  let blinked = -1;
  let pleased = 0;
  const pointer = { x: 0, y: 0, near: 0, at: -Infinity };
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");

  const canDraw = (): boolean => !disposed && !lost && visible && !document.hidden;
  const animate = (): boolean =>
    canDraw() && shouldAnimateCore(motion.matches, visible, document.hidden);

  const ripple = (x: number, y: number, z: number, strength: number): void => {
    const slot = nextRipple;
    nextRipple = (nextRipple + 1) % RIPPLES;
    const long = Math.hypot(x, y, z) || 1;
    u.uRipple.value[slot]!.set(x / long, y / long, z / long, strength);
    u.uAge.value[slot] = 0;
  };
  /** Strikes it: it squashes along that line, rings, and a wave runs away from the spot. */
  const strike = (x: number, y: number, z: number, strength: number): void => {
    ripple(x, y, z, strength * 0.045);
    u.uAxis.value.set(x, y, z).normalize();
    squash.kick(-strength * 0.75);
  };

  const wake = (): void => {
    if (motion.matches) return;
    forming = 0;
  };

  const render = (now: number): void => {
    if (sizeDue) applySize();
    const started = performance.now();
    const moving = animate();
    const delta = moving ? Math.min(0.05, Math.max(0, (now - lastTime) / 1000)) : 0;
    lastTime = now;
    const share = (rate: number): number => (moving ? 1 - Math.exp(-delta * rate) : 1);
    const appearance = coreAppearance(state, profile);
    const target = POSE[state];
    elapsed += delta;
    inState += delta;

    // Coming together. The last moment lands with a wobble.
    const before = forming;
    forming = moving ? Math.min(WAKE_S, forming + delta) : WAKE_S;
    const form = forming / WAKE_S;
    u.uForm.value = form;
    if (before < WAKE_S * 0.74 && forming >= WAKE_S * 0.74) {
      squash.kick(1.3);
      ripple(0.2, 1, 0.5, 0.03);
    }

    turnSpeed += (target.turn - turnSpeed) * share(1.5);
    flowSpeed += (target.flow - flowSpeed) * share(1.8);
    pose.amp += (target.amp - pose.amp) * share(1.8);
    pose.vortex += (target.vortex - pose.vortex) * share(1.6);
    pose.gather += (target.gather - pose.gather) * share(2.6);
    pose.ring += (target.ring - pose.ring) * share(1.7);
    pose.pulse += (target.pulse - pose.pulse) * share(4);

    const outside = moving ? Math.min(1, Math.max(0, level?.() ?? 0)) : 0;
    if (outside - lastOutside > 0.16) {
      const angle = elapsed * 2.4;
      strike(Math.cos(angle), 0.5, Math.sin(angle) * 0.6 + 0.6, 0.45 + outside * 0.7);
    }
    lastOutside = outside;
    const beat = moving ? Math.min(1.3, coreBeat(state, elapsed) + outside * 0.9) : 0.3;
    u.uBeat.value += (beat - u.uBeat.value) * share(18);

    u.uTime.value = elapsed;
    u.uTurn.value += delta * turnSpeed;
    u.uFlow.value += delta * (flowSpeed + outside * 1.2);
    u.uTwistTurn.value += delta * (1.2 + turnSpeed * 1.6);
    u.uAmp.value = pose.amp * (1 + outside * 0.7);
    u.uTwist.value = pose.vortex;
    u.uVortex.value = pose.vortex * 0.92;
    u.uGather.value = pose.gather;
    u.uRing.value = pose.ring;
    u.uPulse.value = pose.pulse * u.uBeat.value + outside * 0.5;
    u.uLight.value += (appearance.light - u.uLight.value) * share(4);
    u.uFace.value += (appearance.face - u.uFace.value) * share(4);
    u.uFault.value += (appearance.fault - u.uFault.value) * share(4);
    u.uTremor.value = profile.jester === undefined ? 0 : 0.35 + pose.vortex;
    // A thought is a vortex; work that goes on starts to spill out.
    const spilling = state === "thinking" && inState > 3.5 ? 1 : 0;
    u.uEscape.value += (spilling - u.uEscape.value) * share(spilling === 1 ? 0.55 : 1.1);
    heartTarget.set(appearance.coreColor);
    heart.lerp(heartTarget, share(4));
    u.uHeart.value.copy(heart).convertLinearToSRGB();
    for (let index = 0; index < RIPPLES; index += 1) u.uAge.value[index]! += delta;

    if (moving && form === 1) {
      // Left alone it still stirs: something turns over inside and the skin shows it.
      if (elapsed > nextStir && state !== "asleep") {
        nextStir = elapsed + (state === "idle" ? 4 : 6) + Math.random() * 4;
        const angle = Math.random() * Math.PI * 2;
        strike(Math.cos(angle), Math.sin(angle), 0.4 + Math.random() * 0.5, 0.4);
      }
      if (state === "speaking" && beat > 0.62 && elapsed > nextRing) {
        nextRing = elapsed + 0.34;
        ripple(Math.sin(elapsed * 1.7) * 0.5, -0.35, 1, 0.024 + beat * 0.014);
      }
    }

    // Eyes. They choose something, jump to it and rest there; a big jump often takes a blink with it.
    const look = LOOK[state];
    const minding = now - pointer.at < 1800 && pointer.near > 0 && state !== "asleep";
    if (elapsed > nextLook) {
      nextLook = elapsed + look.rest[0] + Math.random() * (look.rest[1] - look.rest[0]);
      const from = aim.x;
      const meets = Math.random() < look.meets;
      const small = (): number => (Math.random() - 0.5) * 0.05;
      aim.x = meets ? small() : (Math.random() * 2 - 1) * look.roam[0];
      aim.y = meets ? small() : look.roam[2] + (Math.random() * 2 - 1) * look.roam[1];
      if (Math.abs(aim.x - from) > 0.4 && Math.random() < 0.6) nextBlink = elapsed;
    }
    if (moving && elapsed >= nextBlink && form === 1) {
      blinked = elapsed;
      // Now and then it blinks twice.
      nextBlink = elapsed + (Math.random() < 0.16 ? 0.3 : 2.2 + Math.random() * 3.6);
    }
    const shut = (elapsed - blinked) / BLINK_S;
    const lid = blinked >= 0 && shut < 1 ? Math.min(1, Math.abs(shut - 0.38) / 0.38) : 1;
    // Closed until it has come together, then they open.
    const awake = form > 0.93 || !moving ? 1 : 0;
    const glad = elapsed < pleased ? 1 : 0;
    const lookX = minding ? pointer.x * 0.52 : aim.x;
    const lookY = minding ? -pointer.y * 0.26 : aim.y;
    if (moving) {
      const x = eyeX.to(lookX, delta);
      const y = eyeY.to(lookY, delta);
      u.uGaze.value.set(x * 0.72, y * 0.8, tip.to(look.tip, delta));
      const open = Math.max(0, lids.to(awake * (look.open - outside * 0.25), delta)) * lid;
      // The far eye narrows a little when it looks to the side.
      u.uLids.value.set(open * (1 - Math.max(0, -x) * 0.22), open * (1 - Math.max(0, x) * 0.22));
      u.uSmile.value = Math.max(0, smile.to(glad === 1 ? 0.8 : look.smile + outside * 0.3, delta));
      u.uSlant.value = slant.to(glad === 1 ? 0 : look.slant, delta);
      u.uIris.value.set(x * 1.6, y * 1.6);
    } else {
      u.uGaze.value.set(0, 0, look.tip);
      u.uLids.value.setScalar(look.open);
      u.uSmile.value = look.smile;
      u.uSlant.value = look.slant;
    }
    const eyes =
      profile.jester === undefined
        ? THREE.MathUtils.smoothstep(form, 0.84, 0.97) * (state === "asleep" ? 0.35 : 1)
        : 0;
    u.uEyes.value += (eyes - u.uEyes.value) * share(6);
    u.uVoice.value += ((state === "speaking" ? 1 : 0) - u.uVoice.value) * share(7);

    // Drawn towards the owner while it listens, and a little towards a pointer that comes near.
    const near = now - pointer.at < 1800 && state !== "asleep" ? pointer.near : 0;
    const listening = target.gather;
    const lean = listening * (0.2 + 0.03 * Math.sin(elapsed * 2.1));
    if (moving) {
      u.uPull.value.set(
        pullX.to(pointer.x * near * 0.2 + listening * Math.sin(elapsed * 0.7) * 0.05, delta),
        pullY.to(-pointer.y * near * 0.2 - lean * 0.55, delta),
        pullZ.to(lean + near * 0.05, delta),
      );
      u.uSquash.value = squash.to(0, delta);
    }
    const grown = THREE.MathUtils.smoothstep(form, 0.5, 0.86);
    const scale = moving ? size.to(appearance.expansion + u.uBeat.value * 0.018, delta) : 1;
    body.scale.setScalar(Math.max(0.0001, RADIUS * grown));
    body.visible = grown > 0.01;

    world.rotation.set(
      moving ? pitch.to(-lookY * 0.55, delta) : 0,
      moving ? yaw.to(lookX * 0.6, delta) : 0,
      0,
    );
    world.position.y = Math.sin(elapsed * 0.6) * 0.045;
    world.scale.setScalar(scale);
    innerWorld.rotation.copy(world.rotation);
    innerWorld.position.copy(world.position);
    innerWorld.scale.copy(world.scale);
    halo.position.copy(world.position);
    halo.scale.setScalar(RADIUS * scale);

    renderer.setRenderTarget(inside);
    renderer.clear();
    renderer.render(innerScene, camera);
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(scene, camera);

    const duration = performance.now() - started;
    frames += 1;
    totalDraw += duration;
    maxDraw = Math.max(maxDraw, duration);
    host.dataset.coreFrames = String(frames);
    host.dataset.coreDrawMs = duration.toFixed(3);
    host.dataset.coreTotalDrawMs = totalDraw.toFixed(3);
    host.dataset.coreMaxDrawMs = maxDraw.toFixed(3);
    host.dataset.coreHeartColor = `#${heart.getHexString()}`;
  };
  const tick = (now: number): void => {
    frame = 0;
    if (!animate()) return;
    const resting = (state === "idle" || state === "asleep") && forming >= WAKE_S;
    const busy = now - pointer.at < 1800 && pointer.near > 0;
    const heard = (level?.() ?? 0) > 0.02;
    const cap = heard
      ? HEARD_FPS
      : Math.min(resting && !busy ? RESTING_FPS : Infinity, maxFps ?? Infinity);
    // A little early counts as due, or a 60 Hz screen would settle on every third frame.
    if (now - lastTime >= 1000 / cap - 4) render(now);
    frame = requestAnimationFrame(tick);
  };
  const reconcile = (): void => {
    if (frame !== 0) cancelAnimationFrame(frame);
    frame = 0;
    const active = animate();
    host.dataset.coreRunning = String(active);
    host.dataset.coreVisible = String(canDraw());
    lastTime = performance.now();
    if (active && !seen) {
      seen = true;
      if (state !== "asleep") wake();
    }
    if (canDraw()) render(lastTime);
    if (active) frame = requestAnimationFrame(tick);
  };
  const shownOrHidden = (): void => {
    if (document.hidden) hiddenAt = performance.now();
    else if (hiddenAt > 0 && performance.now() - hiddenAt > AWAY_MS && state !== "asleep") wake();
    reconcile();
  };
  const applySize = (): void => {
    sizeDue = false;
    const { width, height } = host.getBoundingClientRect();
    if (width <= 0 || height <= 0 || disposed || lost) return;
    renderer.setSize(width, height, false);
    const ratio = renderer.getPixelRatio();
    inside.setSize(Math.max(2, Math.round(width * ratio)), Math.max(2, Math.round(height * ratio)));
    camera.aspect = width / height;
    camera.position.z = Math.max(CAMERA, CAMERA / camera.aspect);
    camera.updateProjectionMatrix();
    // Particles are sized for a core 480 pixels across. Small ones keep some size, so fewer are drawn.
    const across = Math.min(width, height);
    u.uScale.value = Math.max(0.55, across / 480) * ratio;
    flockGeometry.setDrawRange(0, Math.round(Math.min(1, (across / 420) ** 1.4 + 0.08) * 13000));
  };
  // Music changes its size many times a second. Restarting the clock for each one froze it between beats,
  // so a running core takes the new size on its next frame.
  const resize = (): void => {
    sizeDue = true;
    if (frame === 0) reconcile();
  };
  const look = (event: PointerEvent): void => {
    const box = host.getBoundingClientRect();
    const x = event.clientX - box.x - box.width / 2;
    const y = event.clientY - box.y - box.height / 2;
    const far = Math.hypot(x, y) || 1;
    const reach = Math.min(box.width, box.height) / 2;
    pointer.x = x / Math.max(far, reach);
    pointer.y = y / Math.max(far, reach);
    pointer.near = Math.max(0, Math.min(1, 1.9 - far / reach));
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
  document.addEventListener("visibilitychange", shownOrHidden);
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
      if (nextState !== state) {
        const working = state === "thinking" || state === "speaking";
        if (state === "asleep") wake();
        // Finished: everything drops back in and the liquid takes the weight.
        else if (working && nextState === "idle") {
          strike(0, 1, 0.15, 1.15);
          pleased = elapsed + 1.7;
        } else strike(0, 0.3, 1, 0.6);
        inState = 0;
        // Its attention changes at once, and the lids say so.
        nextLook = elapsed;
        nextBlink = elapsed + 0.05;
      }
      state = nextState;
      profile = nextProfile;
      reconcile();
    },
    wake() {
      wake();
      reconcile();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      host.dataset.coreRunning = "false";
      window.removeEventListener("pointermove", look);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      document.removeEventListener("visibilitychange", shownOrHidden);
      motion.removeEventListener("change", reconcile);
      renderer.domElement.removeEventListener("webglcontextlost", contextLost);
      for (const root of [scene, innerScene]) {
        root.traverse((object) => {
          if (object instanceof THREE.Mesh || object instanceof THREE.Points) {
            const drawable = object as THREE.Mesh<THREE.BufferGeometry, THREE.Material>;
            drawable.geometry.dispose();
            drawable.material.dispose();
          }
        });
      }
      inside.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    },
  };
}
