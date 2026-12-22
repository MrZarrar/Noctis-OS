import { corner } from "./spacing.js";

// Set only on the personal workbench. Inline styles elsewhere (including
// Business) keep the original values through the custom property fallbacks.
const liquid = {
  "--painted-face": [
    "radial-gradient(ellipse 62% 160px at 0% -30%, #9eefff22, transparent 78%)",
    "linear-gradient(124deg, #1c2d42, #11172a 35%, #0d1120 63%, #1b2039)",
  ].join(", "),
  "--glass-line": "rgba(181,215,249,.24)",
  "--glass-shadow": [
    "inset 0 1px 0 rgba(233,251,255,.38)",
    "inset 0 2px 14px rgba(162,211,255,.065)",
    "inset 0 -1px 0 rgba(120,168,244,.07)",
    "0 12px 28px -16px rgba(1,3,12,.68)",
  ].join(", "),
  "--glass-control": "linear-gradient(155deg, #c8eeff36, #7694cd16 62%, #83c5ea2e), #0a11225e",
  "--glass-bevel":
    "inset 0 1px #eafaff54, inset 0 -1px #a0dfff1f, inset 0 0 8px #abd8ff0c, 0 4px 8px #03071133",
  "--glass-field": "rgba(6,10,21,.74)",
  "--glass-blur": "none",
} as const;

export const material = {
  liquid,
  fill: "rgba(255, 255, 255, 0.04)",
  fillElevated: "rgba(255, 255, 255, 0.07)",
  border: "var(--glass-line, rgba(255, 255, 255, 0.10))",
  highlight: "rgba(255, 255, 255, 0.16)",
  shadow: "rgba(0, 0, 0, 0.45)",
  blurPx: 24,
  noiseOpacity: 0.03,
} as const;

/** Dense enough for reading over other panels. Lists use only painted
 * highlights, with real backdrop sampling reserved for the app chrome. */
export const glass = {
  background:
    "var(--glass-face, linear-gradient(180deg, rgba(28, 25, 48, 0.94), rgba(19, 17, 32, 0.94)))",
  backdropFilter: `var(--glass-blur, blur(${String(material.blurPx)}px))`,
  WebkitBackdropFilter: `var(--glass-blur, blur(${String(material.blurPx)}px))`,
  border: `1px solid ${material.border}`,
  borderRadius: corner.lg,
  boxShadow: `var(--glass-shadow, inset 0 1px 0 ${material.fill}, 0 12px 32px -18px ${material.shadow})`,
} as const;
