/**
 * The GLSL for the liquid core. Colours in here are already in the screen's own
 * space: nothing is converted on the way out.
 */

export const RIPPLES = 5;

/** What both the body and the particles know about the moment. */
const SHARED = /* glsl */ `
uniform float uTime;
uniform float uBeat;
uniform float uLight;
uniform float uForm;
uniform vec3 uHeart;
uniform vec3 uPull;
`;

export const BODY_VERTEX = /* glsl */ `
${SHARED}
uniform float uFlow;
uniform float uAmp;
uniform float uTwist;
uniform float uTwistTurn;
uniform float uSquash;
uniform vec3 uAxis;
uniform float uTremor;
uniform vec4 uRipple[${String(RIPPLES)}];
uniform float uAge[${String(RIPPLES)}];
varying vec3 vNormalView;
varying vec3 vView;
varying vec3 vOut;
varying vec4 vClip;

// How far the skin stands off a perfect ball in this direction.
float swell(vec3 n) {
  float d = uAmp * (
    sin(n.x * 2.1 + n.y * 1.2 + uFlow) +
    sin(n.y * 2.6 - uFlow * 0.83 + n.z * 1.4) +
    sin(n.z * 2.3 + uFlow * 0.61 + n.x * 1.7)) * 0.42;
  d += uAmp * 0.3 * sin(n.x * 4.3 - uFlow * 1.3 + sin(n.y * 3.1 + uFlow)) * sin(n.z * 3.7 + uFlow * 0.9);
  // Thick liquid drawn towards something: a bulge there, taken from everywhere else.
  float pull = length(uPull);
  float a = dot(n, uPull / (pull + 0.0001));
  d += pull * (pow(max(a, 0.0), 3.0) - 0.22 - 0.12 * max(-a, 0.0));
  // One wobble of the whole drop.
  float b = dot(n, uAxis);
  d += uSquash * (1.5 * b * b - 0.5);
  // Folds that wind round it while it thinks.
  d += uTwist * 0.045 * (1.0 - n.y * n.y) *
    sin(3.0 * atan(n.z, n.x) + n.y * 5.0 - uTwistTurn);
  for (int i = 0; i < ${String(RIPPLES)}; i++) {
    float angle = acos(clamp(dot(n, uRipple[i].xyz), -1.0, 1.0));
    float front = angle - uAge[i] * 1.9;
    d += uRipple[i].w * exp(-uAge[i] * 1.5) * exp(-front * front * 9.0) * cos(front * 13.0);
  }
  d += uTremor * (sin(n.x * 13.0 + uTime * 17.0) + sin(n.y * 11.0 - uTime * 13.0)) * 0.006;
  return d;
}

void main() {
  vec3 n = normalize(position);
  vec3 side = normalize(abs(n.y) < 0.95 ? cross(n, vec3(0.0, 1.0, 0.0)) : cross(n, vec3(1.0, 0.0, 0.0)));
  vec3 up = cross(side, n);
  const float e = 0.035;
  vec3 at = n * (1.0 + swell(n));
  vec3 n1 = normalize(n + side * e);
  vec3 n2 = normalize(n + up * e);
  vec3 bent = normalize(cross(n1 * (1.0 + swell(n1)) - at, n2 * (1.0 + swell(n2)) - at));
  if (dot(bent, n) < 0.0) bent = -bent;
  vec4 seen = modelViewMatrix * vec4(at, 1.0);
  vNormalView = normalize(normalMatrix * bent);
  vView = -seen.xyz;
  vOut = n;
  vClip = projectionMatrix * seen;
  gl_Position = vClip;
}
`;

export const BODY_FRAGMENT = /* glsl */ `
${SHARED}
uniform sampler2D uInside;
uniform float uSolid;
uniform float uFace;
uniform float uFlow;
uniform vec3 uViolet;
uniform vec3 uBlue;
uniform vec3 uLime;
uniform vec3 uRed;
uniform float uEyes;
uniform float uVoice;
// Which way it looks: round, up, and how far the head is tipped.
uniform vec3 uGaze;
// How open each lid is, how far the lower lid lifts in a smile, and the slant.
uniform vec2 uLids;
uniform float uSmile;
uniform float uSlant;
uniform vec2 uIris;

vec3 turned(vec3 p) {
  float c = cos(uGaze.x), s_ = sin(uGaze.x);
  p = vec3(p.x * c - p.z * s_, p.y, p.x * s_ + p.z * c);
  c = cos(uGaze.y); s_ = sin(uGaze.y);
  p = vec3(p.x, p.y * c - p.z * s_, p.y * s_ + p.z * c);
  c = cos(uGaze.z); s_ = sin(uGaze.z);
  return vec3(p.x * c + p.y * s_, p.y * c - p.x * s_, p.z);
}

// One eye: how much of this point is in it, how near it is, and how much of the iris is here.
vec3 eye(vec2 f, float side, float open) {
  vec2 e = (f - vec2(side * 0.3, 0.1)) * vec2(side, 1.0);
  // Outer corners sit higher, and the lids come to a point there.
  e.y -= e.x * (0.13 + uSlant) + e.x * e.x * 0.5;
  float q = e.x / (e.x > 0.0 ? 0.205 : 0.15);
  float arch = pow(max(1.0 - q * q, 0.0), e.x > 0.0 ? 1.25 : 0.8);
  float lid = 0.006 + 0.098 * open;
  float top = lid * arch;
  float low = -lid * 0.8 * arch + uSmile * lid * 1.5 * arch;
  low = min(low, top - 0.012 * arch);
  float out_ = max(max(e.y - top, low - e.y), abs(q) > 1.0 ? (abs(q) - 1.0) * 0.17 : -1.0);
  float shape = smoothstep(0.009, -0.011, out_);
  vec2 i = f - vec2(side * 0.3, 0.1 + 0.004) - uIris * vec2(0.055, 0.03);
  float far = length(i);
  // Light and not an eyeball: a hot point in a soft pool, which is what shows where it looks.
  float iris = exp(-far * far * 1500.0) * 1.5 + exp(-far * far * 230.0) * 0.62;
  return vec3(shape, exp(-max(out_, 0.0) * 17.0), iris * shape);
}

varying vec3 vNormalView;
varying vec3 vView;
varying vec3 vOut;
varying vec4 vClip;

// The room it reflects: a window above, one small lamp, and the pale blue of Noctis from the left.
vec3 room(vec3 r) {
  vec2 p = r.xy / (1.0 + max(r.z, -0.6));
  vec3 c = vec3(0.0);
  // Bands of a circle, so they follow the curve of the drop like light on wet glass.
  float far = length(p), angle = atan(p.y, p.x);
  float top = smoothstep(0.075, 0.0, abs(far - 0.74)) * smoothstep(0.62, 0.1, abs(angle - 1.12));
  c += vec3(0.9, 0.84, 1.0) * top * top * 1.9;
  float dot_ = length((p - vec2(0.52, 0.36)) * vec2(1.0, 1.25));
  c += vec3(0.95, 0.92, 1.0) * exp(-dot_ * dot_ * 420.0) * 1.3;
  float strip = smoothstep(0.13, 0.0, abs(far - 0.93)) * smoothstep(1.05, 0.15, abs(abs(angle) - 3.0));
  c += uBlue * strip * strip * 1.7;
  return c;
}

vec3 inside(vec2 uv, float lod) { return textureLod(uInside, uv, lod).rgb; }

void main() {
  vec3 n = normalize(vNormalView);
  vec3 v = normalize(vView);
  float facing = clamp(dot(n, v), 0.0, 1.0);
  float edge = pow(1.0 - facing, 3.0);
  vec2 uv = vClip.xy / vClip.w * 0.5 + 0.5;

  // Looking into the drop: the thicker the glass, the further the light has bent.
  vec2 bend = -n.xy * (0.03 + 0.075 * (1.0 - facing));
  vec3 lit = vec3(
    inside(uv + bend * 0.98, 0.0).r,
    inside(uv + bend, 0.0).g,
    inside(uv + bend * 1.02, 0.0).b);
  vec3 bloom = inside(uv + bend, 2.6) * 0.55 + inside(uv + bend * 0.8, 4.6) * 1.35;

  vec3 deep = mix(vec3(0.018, 0.006, 0.06), vec3(0.055, 0.018, 0.165), pow(facing, 1.4));
  // Slow light in the liquid itself, so it is never a flat fill.
  float cloud = sin(vOut.x * 2.2 + uFlow * 0.7 + sin(vOut.y * 2.7 - uFlow * 0.5)) *
    sin(vOut.y * 2.0 + uFlow * 0.4 + vOut.z * 1.6);
  deep += uViolet * (0.05 + 0.075 * cloud) * facing * uLight;
  // The glow of whatever is at the middle.
  vec3 colour = deep + uHeart * pow(facing, 5.0) * (0.10 + 0.2 * uBeat) * uLight;
  colour += (lit + bloom) * mix(0.55, 1.0, facing);

  // The face is inside the drop and turns within it, so it slides round the curve as a head does.
  vec3 h = turned(vOut);
  if (h.z > 0.0) {
    vec2 f = h.xy;
    float front = smoothstep(0.0, 0.35, h.z);
    if (uEyes > 0.001) {
      vec3 one = eye(f, -1.0, uLids.x);
      vec3 two = eye(f, 1.0, uLids.y);
      float shape = max(one.x, two.x);
      float glow = max(one.y, two.y);
      // The flock parts round the eyes, so they are never lost in it.
      colour *= 1.0 - 0.72 * uEyes * front * glow;
      float seeing = max(one.z, two.z);
      vec3 iris = mix(uHeart, vec3(0.93, 0.84, 1.0), 0.5);
      colour += uEyes * front * (uHeart * shape * 0.95 + iris * seeing * 1.9 + uHeart * glow * glow * 0.5);
      // A voice: one thin line of light under them.
      float wide = 1.0 - smoothstep(0.1, 0.3, abs(f.x));
      float wave = sin(f.x * 26.0 - uTime * 11.0) * 0.6 + sin(f.x * 41.0 + uTime * 15.0) * 0.4;
      float line = abs(f.y + 0.34 - f.x * f.x * 0.55 - wave * wide * uBeat * 0.075);
      colour += uVoice * front * wide * iris * (exp(-line * 95.0) * 1.3 + exp(-line * 20.0) * 0.22);
    }
    if (uFace > 0.001) {
      f += 0.012 * vec2(sin(f.y * 14.0 + uTime * 3.0), sin(f.x * 11.0 - uTime * 2.6));
      vec2 e1 = f - vec2(-0.34, 0.24), e2 = f - vec2(0.36, 0.27);
      float left_ = length(vec2(e1.x, (e1.y + e1.x * 0.38) * 2.7 / max(uLids.x, 0.12)));
      float right_ = length(vec2(e2.x, (e2.y - e2.x * 0.3) * 3.4 / max(uLids.y, 0.12)));
      float jag = abs(fract(f.x * 5.5) - 0.5) * 2.0 - 0.5;
      float curve = f.y - (-0.4 + 0.8 * f.x * f.x + 0.16 * f.x) +
        jag * (0.05 + 0.07 * uBeat) * (1.0 - f.x * f.x * 2.6);
      float grin = smoothstep(0.62, 0.5, abs(f.x)) *
        (exp(-max(abs(curve) - 0.006, 0.0) * 75.0) + 0.35 * exp(-abs(curve) * 16.0));
      colour += uFace * front * (
        uRed * (exp(-max(left_ - 0.09, 0.0) * 24.0) * 2.2) +
        uViolet * (exp(-max(right_ - 0.08, 0.0) * 24.0) * 2.8) +
        uLime * grin * 1.5);
    }
  }

  vec3 r = reflect(-v, n);
  float fresnel = 0.09 + 0.91 * pow(1.0 - facing, 4.0);
  colour += room(r) * mix(0.6, 1.1, fresnel) * mix(0.75, 1.0, uLight);

  // The outline: violet all the way round, and the room's light blue on one side of it.
  float left = smoothstep(-0.25, 0.95, dot(n, normalize(vec3(-0.9, 0.35, 0.1))));
  vec3 outline = mix(mix(uViolet, uHeart, 0.75), uBlue, left * 0.62);
  colour += outline * edge * (0.85 + 0.5 * uBeat) * (0.6 + 0.4 * uLight);

  // Light caught in the thickness of the wall, strongest low down where it pools.
  colour += uViolet * pow(1.0 - facing, 1.7) * (0.2 + 0.42 * smoothstep(0.2, -0.95, n.y)) * uLight;
  colour = 1.0 - exp(-colour * 1.25);
  // Many lights on top of one another wash out to grey; this keeps them purple.
  colour = max(mix(vec3(dot(colour, vec3(0.3, 0.5, 0.2))), colour, 1.38), 0.0);
  float alpha = mix(mix(0.8, 0.95, uSolid), 1.0, smoothstep(0.75, 0.15, facing));
  // The last pixel of the outline melts away rather than stopping.
  alpha *= smoothstep(0.0, 0.16, facing);
  gl_FragColor = vec4(colour * alpha, alpha);
}
`;

export const DUST_VERTEX = /* glsl */ `
${SHARED}
uniform float uFlow;
uniform float uTurn;
uniform float uVortex;
uniform float uGather;
uniform float uEscape;
uniform float uRing;
uniform float uPulse;
uniform float uScale;
uniform float uRadius;
uniform float uFault;
uniform float uInner;
attribute vec4 seed;
varying float vGlow;
varying float vTone;

vec3 turnY(vec3 p, float a) {
  float c = cos(a), s = sin(a);
  return vec3(p.x * c + p.z * s, p.y, p.z * c - p.x * s);
}
vec3 tilt(vec3 p, float a) {
  float c = cos(a), s = sin(a);
  return vec3(p.x * c - p.y * s, p.x * s + p.y * c, p.z);
}
// A flow with no sinks, so the flock streams and folds without ever clumping into a point.
vec3 current(vec3 p) {
  return vec3(sin(p.z) + cos(p.y), sin(p.x) + cos(p.z), sin(p.y) + cos(p.x));
}

void main() {
  vec3 home = position;
  float far = length(home);

  // The flock: turning faster near the middle, carried along by the flow.
  vec3 p = turnY(home, uTurn * (0.55 + 0.9 * (1.0 - far)) * mix(1.0, 1.25, seed.w));
  float t = uFlow * 0.55;
  p += current(p * 2.1 + vec3(t, -t * 0.7, t * 0.5)) * 0.2;
  p += current(p * 3.9 + vec3(-t * 0.9, t * 0.6, t)) * 0.12;
  p += current(p * 6.7 + vec3(t * 0.8, t, -t * 1.1)) * 0.055;
  // Where the streams are: bright ribbons through a dim cloud.
  float stream = sin(p.x * 4.6 + 1.7 * sin(p.y * 3.4 + t)) * sin(p.z * 4.2 - t + 1.5 * sin(p.x * 3.1 - t * 0.7));
  stream = smoothstep(-0.15, 0.85, stream);

  // Thinking winds it into a funnel.
  vec3 funnel = p;
  float waist = 0.26 + 0.78 * smoothstep(0.0, 0.95, abs(p.y));
  funnel.xz *= waist;
  funnel.y *= 1.08;
  funnel = tilt(funnel, 0.28);
  p = mix(p, funnel, uVortex);

  // Listening brings it to the side being listened to.
  float pull = length(uPull);
  vec3 to = uPull / (pull + 0.0001);
  p = mix(p, p * 0.66 + to * 0.4, uGather);

  // Waiting settles it into a ring.
  float round_ = seed.x * 6.2832 + uTurn * 0.6;
  float thick = 0.018 + 0.05 * seed.z * seed.z;
  vec3 ring = vec3(cos(round_) * 0.6, 0.0, sin(round_) * 0.6) +
    thick * vec3(cos(seed.w * 6.2832) * cos(round_), sin(seed.w * 6.2832), cos(seed.w * 6.2832) * sin(round_));
  ring = tilt(vec3(ring.x, ring.y * cos(0.62) - ring.z * sin(0.62), ring.y * sin(0.62) + ring.z * cos(0.62)), 0.22);
  p = mix(p, ring, uRing * smoothstep(1.0, 0.82, seed.y));

  // A voice pushes it outwards in shells.
  p *= 1.0 + uPulse * (0.10 + 0.14 * sin(far * 7.0 - uTime * 9.0));

  // The liquid holds it in, and it moves when the liquid is drawn out.
  float reach = length(p);
  p *= min(1.0, 0.86 / max(reach, 0.0001));
  p += to * pull * 0.35 * max(dot(normalize(p + 0.0001), to), 0.0);

  // A few break through the skin, circle it and fall back.
  float out_ = 0.0;
  float chosen = step(seed.z, 0.16) * smoothstep(seed.z, seed.z + 0.05, uEscape * 0.21);
  if (chosen > 0.0) {
    float trip = fract(uTime * 0.075 + floor(seed.y * 9.0) * 0.37 + seed.w * 0.12);
    float rise = smoothstep(0.0, 0.22, trip) * smoothstep(1.0, 0.72, trip);
    // Bunched into a few comets, each with a tail.
    float comet = floor(seed.y * 9.0);
    float tail = fract(seed.y * 9.0);
    float a = comet * 0.698 + uTime * (0.6 + 0.05 * comet) - tail * tail * 0.85;
    float wide = 1.19 + 0.028 * comet + 0.05 * (seed.w - 0.5) * tail;
    vec3 orbit = vec3(cos(a) * wide, (fract(comet * 0.37) - 0.5) * 0.2 + (seed.x - 0.5) * 0.06 * tail, sin(a) * wide);
    orbit = tilt(vec3(orbit.x, orbit.y * 0.94 - orbit.z * 0.3, orbit.y * 0.3 + orbit.z * 0.94), 0.3);
    out_ = rise * chosen;
    p = mix(p, orbit, out_);
  }

  // Coming together: from a wide, slow storm into the drop.
  float here = smoothstep(seed.y * 0.45, seed.y * 0.45 + 0.55, uForm);
  if (here < 1.0) {
    vec3 storm = normalize(home + 0.0001) * (0.75 + 0.75 * seed.w);
    storm.y *= 0.72;
    storm = turnY(storm, (1.0 - here) * (2.6 + seed.w * 1.5) + uTime * 0.12);
    p = mix(storm, p, here);
  }

  vec4 seen = modelViewMatrix * vec4(p * uRadius, 1.0);
  gl_Position = projectionMatrix * seen;

  float depth = clamp(p.z * 0.5 + 0.5, 0.0, 1.0);
  float middle = 1.0 - smoothstep(0.0, 0.85, length(p));
  float twinkle = 0.72 + 0.28 * sin(uTime * (1.1 + seed.w * 2.4) + seed.x * 40.0);
  vGlow = (0.10 + 0.55 * pow(seed.w, 5.0) + 0.16 * middle + 0.42 * stream * (1.0 - uRing) + 0.3 * uRing) * twinkle * mix(0.38, 1.15, depth) *
    uLight * (1.0 + 0.7 * uBeat);
  vGlow = mix(vGlow, 0.62 * twinkle * mix(0.5, 1.0, depth), 1.0 - here);
  vGlow = mix(vGlow, 0.95 * pow(1.0 - fract(seed.y * 9.0), 1.6) + 0.06, out_);
  // The storm starts from nothing.
  vGlow *= smoothstep(0.0, 0.18, uForm);
  vGlow *= mix(1.0, 1.0 - smoothstep(0.94, 1.02, length(p)), uInner);
  vTone = uFault > 0.0 && fract(seed.x * 7.31 + seed.y * 3.7) < 0.3 * uFault ? 2.0
    : clamp(pow(seed.w, 4.0) * 0.8 + stream * 0.3 + out_ * 0.35, 0.0, 1.0);
  gl_PointSize = clamp((1.5 + 3.4 * pow(seed.w, 6.0) + 0.5 * middle + 0.9 * out_) * uScale * (8.6 / -seen.z), 1.0, 24.0);
}
`;

export const DUST_FRAGMENT = /* glsl */ `
uniform vec3 uHeart;
uniform vec3 uLime;
varying float vGlow;
varying float vTone;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a = exp(-d * d * 3.2) * (1.0 - smoothstep(0.85, 1.0, d));
  vec3 pale = mix(uHeart, vec3(0.88, 0.78, 1.0), 0.55);
  vec3 colour = vTone > 1.5 ? uLime : mix(uHeart, pale, vTone);
  // Adds light and no cover, so it glows over whatever is behind the page.
  gl_FragColor = vec4(colour * a * vGlow, 0.0);
}
`;

export const HALO_VERTEX = /* glsl */ `
varying vec2 vAt;
void main() {
  vAt = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** A breath of light just off the skin, so the drop sits in air and is not cut out of it. */
export const HALO_FRAGMENT = /* glsl */ `
uniform vec3 uHeart;
uniform vec3 uBlue;
uniform float uLight;
uniform float uBeat;
uniform float uForm;
uniform float uSolid;
varying vec2 vAt;
void main() {
  float d = length(vAt);
  float near = smoothstep(1.62, 0.95, d);
  float glow = near * near * (0.15 + 0.14 * uBeat) * uLight * mix(1.0, 0.45, uSolid) * smoothstep(0.5, 1.0, uForm);
  vec3 colour = mix(uHeart, uBlue, smoothstep(0.2, 1.3, -vAt.x) * 0.35);
  // Over a bright desktop, light alone would vanish: a little shade goes under it.
  float shade = pow(smoothstep(1.28, 0.97, d), 1.6) * 0.38 * uSolid * smoothstep(0.5, 1.0, uForm);
  gl_FragColor = vec4(colour * glow, shade);
}
`;
