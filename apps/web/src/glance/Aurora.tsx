import { useEffect, useRef } from "react";

import type { GlanceView } from "./model.js";
import { onFrame } from "./ticker.js";

/**
 * Slow curtains of light across the glass. Cool and thin when Noctis is quiet,
 * greener and fuller while it works, warm when something needs the owner. Drawn
 * with real transparency, so the desktop shows between and through the ribbons.
 */

type Rgb = readonly [number, number, number];
interface Look {
  colours: readonly [Rgb, Rgb, Rgb];
  strength: number;
  speed: number;
}

const LOOKS: Record<GlanceView["mood"], Look> = {
  idle: {
    colours: [
      [0.2, 0.72, 0.78],
      [0.24, 0.42, 0.95],
      [0.36, 0.86, 0.9],
    ],
    strength: 0.58,
    speed: 0.7,
  },
  thinking: {
    colours: [
      [0.2, 0.9, 0.58],
      [0.16, 0.6, 1],
      [0.5, 1, 0.78],
    ],
    strength: 0.7,
    speed: 1.15,
  },
  waiting_for_approval: {
    colours: [
      [1, 0.66, 0.3],
      [0.24, 0.62, 0.78],
      [1, 0.82, 0.5],
    ],
    strength: 0.62,
    speed: 0.9,
  },
};

const VERTEX = `attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }`;
const FRAGMENT = `
precision mediump float;
uniform vec2 size;
uniform float time;
uniform float strength;
uniform float pulse;
uniform vec3 one;
uniform vec3 two;
uniform vec3 three;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  return noise(p) * 0.55 + noise(p * 2.1 + 7.3) * 0.3 + noise(p * 4.3 + 3.1) * 0.15;
}

// A curtain: a bright, wandering lower hem with light drawn up from it in fine streaks.
float curtain(vec2 uv, float base, float drift, float seed) {
  float hem = base + (fbm(vec2(uv.x * 1.6 + time * drift, seed)) - 0.5) * 0.5
                   + sin(uv.x * 3.2 + time * drift * 1.7 + seed) * 0.05;
  float above = uv.y - hem;
  float fall = above > 0.0 ? exp(-above * 4.6) : exp(above * 26.0);
  float streaks = 0.5 + 0.5 * fbm(vec2(uv.x * 16.0 + time * drift * 3.0, uv.y * 0.6 + seed));
  float patches = smoothstep(0.3, 0.78, fbm(vec2(uv.x * 1.3 - time * drift * 0.8, seed + 20.0)));
  return fall * streaks * patches;
}

void main() {
  vec2 uv = gl_FragCoord.xy / size;
  float a = curtain(uv, 0.52, 0.035, 1.0);
  float b = curtain(uv, 0.36, -0.026, 5.0);
  float c = curtain(uv, 0.66, 0.05, 9.0) * 0.6;
  vec3 light = one * a + two * b + three * c;
  // Something finished: one soft ring of light, out from the sphere.
  float ring = length((uv - vec2(0.5, 0.59)) * vec2(size.x / size.y, 1.0));
  float wave = pulse > 0.0 ? exp(-pow((ring - (1.0 - pulse) * 1.3) * 7.0, 2.0)) * pulse : 0.0;
  light += three * wave * 0.55;
  // Gone before the edge, so the light belongs to the glass and is not cut off by it.
  vec2 edge = smoothstep(0.0, 0.24, uv) * smoothstep(0.0, 0.24, 1.0 - uv);
  light *= strength * edge.x * edge.y;
  light += (hash(gl_FragCoord.xy + fract(time)) - 0.5) * 0.012 * step(0.01, light.g);
  light = max(light, 0.0);
  gl_FragColor = vec4(light, clamp(max(light.r, max(light.g, light.b)) * 0.8, 0.0, 0.85));
}
`;

function program(gl: WebGLRenderingContext): WebGLProgram | undefined {
  const made = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(kind);
    if (shader === null) return undefined;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(made, shader);
  }
  gl.linkProgram(made);
  if (gl.getProgramParameter(made, gl.LINK_STATUS) !== true) {
    console.warn("the aurora could not be drawn", gl.getProgramInfoLog(made));
    return undefined;
  }
  return made;
}

/** The light is soft, so half the pixels look the same and cost a quarter. */
const SCALE = 0.5;

export function Aurora({
  mood,
  finishes,
}: {
  mood: GlanceView["mood"];
  /** Goes up by one each time something finishes. */
  finishes: number;
}): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const look = useRef(LOOKS[mood]);
  const pulse = useRef(0);

  useEffect(() => {
    look.current = LOOKS[mood];
  }, [mood]);
  useEffect(() => {
    if (finishes > 0) pulse.current = 1;
  }, [finishes]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const gl = canvas?.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
    });
    if (canvas === null || gl === null || gl === undefined) return;
    const made = program(gl);
    if (made === undefined) return;
    gl.useProgram(made);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(made, "p");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    const at = (name: string) => gl.getUniformLocation(made, name);
    const [size, time, strength, wave] = [at("size"), at("time"), at("strength"), at("pulse")];
    const slots = [at("one"), at("two"), at("three")];

    // What is on screen now, eased toward the mood so a change drifts in over a few seconds.
    let shown = {
      colours: look.current.colours.map((colour) => [...colour]),
      strength: look.current.strength,
      speed: look.current.speed,
    };
    let clock = 0;
    const stop = onFrame((_, delta) => {
      const width = Math.max(1, Math.round(canvas.clientWidth * SCALE));
      const height = Math.max(1, Math.round(canvas.clientHeight * SCALE));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
      const share = 1 - Math.exp(-delta * 0.9);
      const ease = (from: number, to: number) => from + (to - from) * share;
      shown = {
        colours: shown.colours.map((colour, i) =>
          colour.map((value, channel) => ease(value, look.current.colours[i]![channel]!)),
        ),
        strength: ease(shown.strength, look.current.strength),
        speed: ease(shown.speed, look.current.speed),
      };
      clock += delta * shown.speed;
      pulse.current = Math.max(0, pulse.current - delta / 3.2);
      gl.uniform2f(size, width, height);
      gl.uniform1f(time, clock + 40);
      gl.uniform1f(strength, shown.strength);
      gl.uniform1f(wave, pulse.current);
      shown.colours.forEach((colour, i) => {
        gl.uniform3f(slots[i]!, colour[0]!, colour[1]!, colour[2]!);
      });
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    return stop;
  }, []);

  return <canvas ref={canvasRef} aria-hidden className="glance-aurora" />;
}
