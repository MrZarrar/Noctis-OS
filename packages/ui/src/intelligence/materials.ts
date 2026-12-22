import * as THREE from "three";

import { facing, type CorePoint } from "./core.js";

/** What the core is made of: its shaders, and the shapes that only make sense with them. */

/** Shared by every shader, so one write a frame moves everything together. */
export interface Shared {
  [name: string]: THREE.IUniform;
  time: THREE.IUniform<number>;
  energy: THREE.IUniform<number>;
  beat: THREE.IUniform<number>;
  light: THREE.IUniform<number>;
  heart: THREE.IUniform<THREE.Color>;
  /** Device pixels per pixel of a core 480 across. */
  scale: THREE.IUniform<number>;
  /** How far the camera is from the middle. */
  away: THREE.IUniform<number>;
  solid: THREE.IUniform<number>;
  drift: THREE.IUniform<number>;
}

/** Sets a material's own colour uniform. */
export function paint(
  { material }: { material: THREE.ShaderMaterial },
  color: THREE.ColorRepresentation,
  name = "color",
): void {
  (material.uniforms[name]!.value as THREE.Color).set(color);
}

type Lit<T extends THREE.Object3D> = T & { material: THREE.ShaderMaterial };

const COMMON = `
  uniform float time;
  uniform float energy;
  uniform float beat;
  uniform float light;
  uniform float away;
  uniform float solid;
  uniform vec3 heart;
  // 0 at the far side of the sphere, 1 at the near side.
  float nearness(float viewZ) { return smoothstep(-2.0, 1.9, viewZ + away); }
`;
/** The cage swells and ripples like something breathing; its points and strands share this. */
const ORGANIC = `
  uniform float sway;
  vec3 organic(vec3 p) {
    float wave = sin(p.x * 2.3 + time * 0.9) + sin(p.y * 2.9 - time * 0.7 + 1.7)
               + sin(p.z * 2.6 + time * 0.8 + 4.1);
    return p * (1.0 + (wave * 0.02 + beat * 0.035) * sway);
  }
`;
const STUDIO = `
  // A dark room with a tall window, a low strip light and a faint glow overhead.
  float studio(vec3 r) {
    float window = smoothstep(0.7, 0.93, dot(r, normalize(vec3(-0.55, 0.62, 0.56))));
    float strip = (1.0 - smoothstep(0.0, 0.09, abs(r.y + 0.32 - r.x * 0.35))) * smoothstep(-0.1, 0.6, r.z);
    return window + strip * 0.55 + pow(max(0.0, r.y), 3.0) * 0.18;
  }
`;
const SURFACE = `
  varying vec3 place;
  varying vec3 facingOut;
  void main() {
    vec4 point = modelViewMatrix * vec4(position, 1.0);
    place = point.xyz;
    facingOut = normalMatrix * normal;
    gl_Position = projectionMatrix * point;
  }
`;
const FLAT = `
  varying vec2 at;
  void main() {
    at = uv * 2.0 - 1.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ADDITIVE = {
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
} as const;

function buffer(points: readonly CorePoint[]): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(points.flat(), 3));
  return geometry;
}

function floats(geometry: THREE.BufferGeometry, name: string, values: number[], size = 1): void {
  geometry.setAttribute(name, new THREE.Float32BufferAttribute(values, size));
}

/** Glowing points. WebGL lines are one pixel wide, so a mark that has to glow is a chain of these. */
export function lights(
  shared: Shared,
  points: readonly CorePoint[],
  size: number,
  color: string,
  sway = 0,
): Lit<THREE.Points> {
  return new THREE.Points(
    buffer(points),
    new THREE.ShaderMaterial({
      ...ADDITIVE,
      uniforms: {
        ...shared,
        color: { value: new THREE.Color(color) },
        size: { value: size },
        intensity: { value: 1 },
        sway: { value: sway },
      },
      vertexShader: `${COMMON}${ORGANIC}
      uniform float size;
      uniform float scale;
      varying float shade;
      void main() {
        vec4 point = modelViewMatrix * vec4(organic(position), 1.0);
        shade = mix(0.14, 1.0, nearness(point.z));
        gl_PointSize = max(1.0, size * scale * (away / -point.z) * mix(0.7, 1.1, shade));
        gl_Position = projectionMatrix * point;
      }`,
      fragmentShader: `
      uniform vec3 color;
      uniform float intensity;
      varying float shade;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        float halo = pow(max(0.0, 1.0 - d), 3.0);
        float center = 1.0 - smoothstep(0.08, 0.26, d);
        gl_FragColor = vec4(mix(color, vec3(0.95, 0.91, 1.0), center * 0.8),
                            (halo * 0.75 + center) * intensity * shade);
        #include <colorspace_fragment>
      }`,
    }),
  );
}

/** Lines that carry sparks: each fires now and then, more often the busier the core is. */
export function strands(
  shared: Shared,
  segments: ReadonlyArray<readonly [CorePoint, CorePoint]>,
  color: string,
  sway: number,
): Lit<THREE.LineSegments> {
  const geometry = buffer(segments.flat());
  floats(
    geometry,
    "along",
    segments.flatMap(() => [0, 1]),
  );
  floats(
    geometry,
    "seed",
    segments.flatMap((_, index) => [(index * 0.61803) % 1, (index * 0.61803) % 1]),
  );
  return new THREE.LineSegments(
    geometry,
    new THREE.ShaderMaterial({
      ...ADDITIVE,
      uniforms: {
        ...shared,
        color: { value: new THREE.Color(color) },
        intensity: { value: 1 },
        sway: { value: sway },
      },
      vertexShader: `${COMMON}${ORGANIC}
      attribute float along;
      attribute float seed;
      varying float at;
      varying float from;
      varying float shade;
      void main() {
        vec4 point = modelViewMatrix * vec4(organic(position), 1.0);
        shade = mix(0.1, 1.0, nearness(point.z));
        at = along;
        from = seed;
        gl_Position = projectionMatrix * point;
      }`,
      fragmentShader: `${COMMON}
      uniform vec3 color;
      uniform float intensity;
      varying float at;
      varying float from;
      varying float shade;
      void main() {
        float turn = time * (0.35 + from * 0.5) + from * 17.0;
        float chance = fract(sin(floor(turn) * 12.99 + from * 78.2) * 43758.5);
        float gap = fract(turn) * 1.3 - 0.15 - at;
        float spark = step(0.86 - energy * 0.42, chance) * exp(-gap * gap * 60.0);
        gl_FragColor = vec4(mix(color, vec3(0.93, 0.88, 1.0), spark * 0.75),
                            (0.2 + spark * 1.2) * intensity * shade);
        #include <colorspace_fragment>
      }`,
    }),
  );
}

/** A plate with real thickness: a raised face, a chamfer that catches the light, walls and a back. */
export function plate(
  shard: readonly CorePoint[],
  middle: CorePoint,
  thick: number,
): THREE.BufferGeometry {
  const origin = new THREE.Vector3(...middle);
  const out = origin.clone().normalize();
  const rim = shard.map((point) => new THREE.Vector3(...point).sub(origin));
  const rings = [
    [0.92, thick],
    [1, thick * 0.45],
    [1, -thick * 0.45],
    [0.92, -thick],
  ].map(([inset, lift]) =>
    rim.map((point) => point.clone().multiplyScalar(inset!).addScaledVector(out, lift!)),
  );
  const across = new THREE.Vector3(0, 1, 0).cross(out).normalize();
  const up = out.clone().cross(across);
  const positions: CorePoint[] = [];
  const edges: number[] = [];
  const grain: number[] = [];
  const face = (edge: number, ...corners: THREE.Vector3[]): void => {
    for (const corner of corners) {
      positions.push([corner.x, corner.y, corner.z]);
      edges.push(edge);
      // Where on the plate it is, offset by where the plate is, so no two are cut alike.
      grain.push(corner.dot(across) + middle[0] * 9, corner.dot(up) + middle[1] * 9);
    }
  };
  const top = out.clone().multiplyScalar(thick * 1.9);
  const bottom = out.clone().multiplyScalar(-thick * 1.3);
  rim.forEach((_, index) => {
    const next = (index + 1) % rim.length;
    face(0, top, rings[0]![index]!, rings[0]![next]!);
    for (let level = 0; level < 3; level += 1) {
      const [a, b] = [rings[level]!, rings[level + 1]!];
      const edge = level === 1 ? 1 : 0.55;
      face(edge, a[index]!, b[index]!, b[next]!);
      face(edge, a[index]!, b[next]!, a[next]!);
    }
    face(0, bottom, rings[3]![next]!, rings[3]![index]!);
  });
  const geometry = buffer(positions);
  floats(geometry, "edge", edges);
  floats(geometry, "grain", grain, 2);
  geometry.computeVertexNormals();
  return geometry;
}

export function glass(shared: Shared, tint: string): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    // Light and cover are separate, so a plate can shine without hiding what is behind it.
    premultipliedAlpha: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: { ...shared, tint: { value: new THREE.Color(tint) } },
    vertexShader: `
      attribute float edge;
      attribute vec2 grain;
      varying vec2 cut;
      varying float rim;
      varying vec3 place;
      varying vec3 facingOut;
      varying vec3 centre;
      void main() {
        vec4 point = modelViewMatrix * vec4(position, 1.0);
        place = point.xyz;
        centre = viewMatrix[3].xyz;
        facingOut = normalMatrix * normal;
        rim = edge;
        cut = grain * 3.6;
        gl_Position = projectionMatrix * point;
      }`,
    fragmentShader: `${COMMON}${STUDIO}
      uniform vec3 tint;
      varying vec2 cut;
      varying float rim;
      vec2 scatter(vec2 p) {
        return fract(sin(vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)))) * 43758.5);
      }
      // The flaw lines inside the glass: which piece this is, and how close its edge is.
      vec3 flaws(vec2 p) {
        vec2 cell = floor(p);
        float first = 9.0;
        float second = 9.0;
        vec2 piece = vec2(0.0);
        for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) {
          vec2 other = cell + vec2(float(x), float(y));
          float d = length(other + scatter(other) - p);
          if (d < first) { second = first; first = d; piece = scatter(other + 7.0); }
          else second = min(second, d);
        }
        return vec3(piece - 0.5, 1.0 - smoothstep(0.0, 0.07, second - first));
      }
      varying vec3 place;
      varying vec3 facingOut;
      varying vec3 centre;
      void main() {
        vec3 n = normalize(facingOut) * (gl_FrontFacing ? 1.0 : -1.0);
        vec3 view = normalize(-place);
        vec3 flaw = flaws(cut);
        float inside = 1.0 - step(0.3, rim);
        n = normalize(n + vec3(flaw.xy, 0.0) * 0.42 * inside);
        float edgeOn = pow(1.0 - abs(dot(n, view)), 3.0);
        float shine = studio(reflect(-view, n));
        vec3 inward = centre - place;
        float far = length(inward);
        inward /= far;
        // The heart lights the faces turned to it, and glows through a plate that passes in front.
        float lit = max(0.0, dot(n, inward)) / (0.35 + far * far * 0.42);
        float through = pow(max(0.0, dot(-view, inward)), 10.0);
        float shade = mix(0.2, 1.0, nearness(place.z));
        vec3 film = 0.5 + 0.5 * cos(6.2832 * (edgeOn * 0.8 + vec3(0.62, 0.78, 0.4)));
        float burn = light * (0.75 + beat * 0.6);
        vec3 glow = tint * (0.006 + shine * 0.24 + rim * 0.13 + edgeOn * 0.07 + flaw.z * inside * 0.035)
                  + tint * film * edgeOn * 0.14
                  + heart * burn * (lit * 0.3 + through * 0.05 + rim * (0.12 + lit * 0.9) + flaw.z * inside * 0.05);
        float cover = 0.12 + solid * 0.2 + edgeOn * 0.2 + shine * 0.25 + rim * 0.25;
        gl_FragColor = vec4(glow * shade * (1.0 + solid * 0.35), clamp(cover, 0.0, 0.85));
        #include <colorspace_fragment>
      }`,
  });
}

/** Spears of crystal growing out from one point, each stretching in its own time. */
export function crystals(shared: Shared): Lit<THREE.Mesh> {
  const COUNT = 26;
  const SIDES = 5;
  const positions: CorePoint[] = [];
  const axes: number[] = [];
  const seeds: number[] = [];
  for (let index = 0; index < COUNT; index += 1) {
    const [out, across, up] = facing(index, COUNT, 0);
    const seed = (index * 0.61803) % 1;
    const length = 0.3 + seed * seed * 0.62;
    const width = 0.08 + ((index * 0.37) % 1) * 0.1;
    const at = (reach: number, angle: number, wide: number): CorePoint => {
      const [u, v] = [Math.cos(angle) * wide, Math.sin(angle) * wide];
      const axis = (n: 0 | 1 | 2): number => out[n] * reach + across[n] * u + up[n] * v;
      return [axis(0), axis(1), axis(2)];
    };
    const [root, tip] = [at(0, 0, 0), at(length, 0, 0)];
    for (let side = 0; side < SIDES; side += 1) {
      const left = at(length * 0.58, (side / SIDES) * Math.PI * 2, width);
      const right = at(length * 0.58, ((side + 1) / SIDES) * Math.PI * 2, width);
      positions.push(root, right, left, tip, left, right);
    }
    for (let vertex = 0; vertex < SIDES * 6; vertex += 1) {
      axes.push(...out);
      seeds.push(seed);
    }
  }
  const geometry = buffer(positions);
  floats(geometry, "axis", axes, 3);
  floats(geometry, "seed", seeds);
  geometry.computeVertexNormals();
  return new THREE.Mesh(
    geometry,
    new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      // Solid, but in the see-through pass, or the dark air of the sphere would be drawn over it.
      transparent: true,
      uniforms: shared,
      vertexShader: `${COMMON}
      attribute vec3 axis;
      attribute float seed;
      varying vec3 place;
      varying vec3 facingOut;
      varying float reach;
      void main() {
        float grow = 0.12 * sin(time * (1.1 + seed) + seed * 40.0) * (0.5 + energy)
                   + beat * (0.16 + seed * 0.3);
        vec3 moved = position + axis * dot(position, axis) * grow;
        reach = length(moved);
        vec4 point = modelViewMatrix * vec4(moved, 1.0);
        place = point.xyz;
        facingOut = normalMatrix * normal;
        gl_Position = projectionMatrix * point;
      }`,
      fragmentShader: `${COMMON}${STUDIO}
      varying vec3 place;
      varying vec3 facingOut;
      varying float reach;
      void main() {
        vec3 n = normalize(facingOut) * (gl_FrontFacing ? 1.0 : -1.0);
        vec3 view = normalize(-place);
        float key = max(0.0, dot(n, normalize(vec3(-0.5, 0.75, 0.6))));
        float edgeOn = pow(1.0 - abs(dot(n, view)), 2.0);
        // White hot at the root, its own colour by the tips.
        float hot = (1.0 - smoothstep(0.1, 0.56, reach)) * (0.45 + energy * 0.4 + beat * 0.4);
        vec3 lit = heart * (0.22 + key * 0.95 + edgeOn * 0.5) * (0.55 + light * 0.5);
        lit = mix(lit, mix(heart, vec3(1.0), 0.72) * (0.8 + light * 0.3), clamp(hot * (0.5 + key * 0.6), 0.0, 0.9));
        lit += vec3(0.9, 0.86, 1.0) * studio(reflect(-view, n)) * 0.55;
        gl_FragColor = vec4(lit, 1.0);
        #include <colorspace_fragment>
      }`,
    }),
  );
}

/** Light round the heart, facing the camera, with slow rays turning in it. */
export function halo(shared: Shared): Lit<THREE.Mesh> {
  return new THREE.Mesh(
    new THREE.PlaneGeometry(5, 5),
    new THREE.ShaderMaterial({
      ...ADDITIVE,
      depthTest: false,
      uniforms: shared,
      vertexShader: FLAT,
      fragmentShader: `${COMMON}
      varying vec2 at;
      void main() {
        float d = length(at);
        float angle = atan(at.y, at.x);
        float rays = 0.5 + 0.25 * sin(angle * 5.0 + time * 0.31) + 0.25 * sin(angle * 8.0 - time * 0.43);
        float soft = exp(-d * 6.0) * 1.05 + exp(-d * 2.8) * 0.75 * rays;
        float strength = light * (0.55 + energy * 0.3 + beat * 0.55);
        gl_FragColor = vec4(heart, soft * strength * (1.0 - smoothstep(0.5, 1.0, d)));
        #include <colorspace_fragment>
      }`,
    }),
  );
}

/** The dark air inside the sphere, and the thin skin round it that ripples with the heart. */
export function body(shared: Shared): Lit<THREE.Mesh> {
  return new THREE.Mesh(
    new THREE.SphereGeometry(1.72, 64, 48),
    new THREE.ShaderMaterial({
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      uniforms: shared,
      vertexShader: SURFACE,
      fragmentShader: `${COMMON}
      varying vec3 place;
      varying vec3 facingOut;
      void main() {
        float square = clamp(dot(normalize(facingOut), normalize(-place)), 0.0, 1.0);
        float rim = pow(1.0 - square, 3.5);
        float ripple = pow(0.5 + 0.5 * sin(square * 16.0 + time * 2.2), 6.0) * energy;
        float skin = rim * (0.06 + solid * 0.19 + ripple * 0.07 + beat * 0.06) * smoothstep(0.0, 0.3, square);
        float dark = smoothstep(0.0, 0.75, square) * mix(0.35, 0.86, solid);
        vec3 air = mix(vec3(0.0006, 0.0005, 0.002), heart * 0.003, square);
        gl_FragColor = vec4(air * dark + heart * skin * light, dark + skin * 0.3);
        #include <colorspace_fragment>
      }`,
    }),
  );
}

/** Dust with real depth, each mote on its own ring, carried in or out by the voice. */
export function dust(shared: Shared): Lit<THREE.Points> {
  const COUNT = 320;
  const geometry = buffer(Array.from({ length: COUNT }, (_, index) => facing(index, COUNT, 0)[0]));
  floats(
    geometry,
    "seed",
    Array.from({ length: COUNT }, (_, index) =>
      Math.abs((Math.sin(index * 91.7) * 43758.5453) % 1),
    ),
  );
  const points = new THREE.Points(
    geometry,
    new THREE.ShaderMaterial({
      ...ADDITIVE,
      uniforms: shared,
      vertexShader: `${COMMON}
      uniform float scale;
      uniform float drift;
      attribute float seed;
      varying float glow;
      void main() {
        float run = fract(seed * 7.0 + drift);
        float turn = time * (0.08 + seed * 0.3) + seed * 6.28;
        vec3 p = position * mix(0.75, 2.4, run);
        p.xz = mat2(cos(turn), -sin(turn), sin(turn), cos(turn)) * p.xz;
        vec4 point = modelViewMatrix * vec4(p, 1.0);
        float ends = smoothstep(0.0, 0.15, run) * (1.0 - smoothstep(0.75, 1.0, run));
        float twinkle = 0.55 + 0.45 * sin(time * (1.0 + seed * 3.0) + seed * 60.0);
        glow = ends * twinkle * mix(0.12, 1.0, nearness(point.z)) * (0.45 + energy * 0.5);
        gl_PointSize = max(1.0, (3.0 + seed * 6.0) * scale * pow(away / -point.z, 2.0));
        gl_Position = projectionMatrix * point;
      }`,
      fragmentShader: `${COMMON}
      varying float glow;
      void main() {
        float d = length(gl_PointCoord - 0.5) * 2.0;
        gl_FragColor = vec4(mix(heart, vec3(0.92, 0.9, 1.0), 0.55),
                            glow * pow(max(0.0, 1.0 - d), 1.6));
        #include <colorspace_fragment>
      }`,
    }),
  );
  points.frustumCulled = false;
  return points;
}

/** A dark floor it hovers over, with its light pooled there and rings running out from it. */
export function floor(shared: Shared): Lit<THREE.Mesh> {
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(6, 6),
    new THREE.ShaderMaterial({
      ...ADDITIVE,
      side: THREE.DoubleSide,
      uniforms: shared,
      vertexShader: FLAT,
      fragmentShader: `${COMMON}
      varying vec2 at;
      void main() {
        float d = length(at);
        float ring = pow(0.5 + 0.5 * sin(d * 26.0 - time * 2.4), 10.0) * exp(-d * 2.6);
        float pool = exp(-d * 9.0) * 1.1 + exp(-d * 3.2) * 0.22;
        gl_FragColor = vec4(heart, (pool + ring * (0.12 + energy * 0.3)) * light
                                   * (0.6 + beat * 0.5) * (1.0 - smoothstep(0.4, 1.0, d)));
        #include <colorspace_fragment>
      }`,
    }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = -2.42;
  return mesh;
}
