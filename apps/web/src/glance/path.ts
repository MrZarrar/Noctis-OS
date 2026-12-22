/** The orbit's geometry, apart from the DOM so it can be tested. */

export interface Stage {
  width: number;
  height: number;
  /** The sphere's middle, which everything circles. */
  cx: number;
  cy: number;
  sphere: number;
  rx: number;
  ry: number;
}

/** `lift` goes from 0 to 1 as the sphere and its orbit draw up to make room for lyrics below. */
export function stageFor(width: number, height: number, lift = 0): Stage {
  return {
    width,
    height,
    cx: width / 2,
    cy: height * (0.42 - lift * 0.07),
    sphere: Math.min(width * 0.47, height * 0.66) * (1 - lift * 0.28),
    rx: Math.min(width * 0.365, 640),
    ry: height * (0.15 - lift * 0.035),
  };
}

const TURN = Math.PI * 2;
/** One trip round the sphere, in seconds. Slow enough to read a card while it moves. */
const ORBIT_SECONDS = 100;
/** How much a card lingers in front and hurries behind the sphere, where it cannot be read. */
const LINGER = 0.55;

/** Where in the orbit a card is: an even phase, bent so it spends its time in front. */
export function orbitAngle(seconds: number, index: number, count: number): number {
  const phase = (seconds / ORBIT_SECONDS + index / Math.max(1, count)) * TURN + 0.9;
  return phase + LINGER * Math.cos(phase);
}

export interface Placed {
  x: number;
  y: number;
  scale: number;
  opacity: number;
  /** In front of the sphere rather than behind it. */
  front: boolean;
}

export function place(stage: Stage, angle: number): Placed {
  const depth = (Math.sin(angle) + 1) / 2;
  const across = Math.cos(angle);
  return {
    x: stage.cx + across * stage.rx,
    // A slight tilt, so the ring reads as a circle seen from above and to one side.
    y: stage.cy + Math.sin(angle) * stage.ry - across * stage.ry * 0.28,
    scale: 0.76 + depth * 0.26,
    opacity: 0.55 + depth * 0.45,
    front: depth > 0.42,
  };
}

/** The shortest way round from one angle to another, for easing when the cards re-space. */
export function toward(from: number, to: number, share: number): number {
  const gap = ((((to - from) % TURN) + TURN * 1.5) % TURN) - Math.PI;
  return from + gap * share;
}
