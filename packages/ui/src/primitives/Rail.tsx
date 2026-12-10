import type { ButtonHTMLAttributes, ReactNode } from "react";
import {
  corner,
  depth,
  elevation,
  identityAccent,
  material,
  spacing,
  typography,
} from "../tokens/index.js";
import { motion } from "motion/react";

import { NavIcon, NoctisMark } from "./icons.js";
import type { ModeSwitch, RailItem } from "./rail-items.js";
import { railItems } from "./rail-items.js";
import { counted } from "./TabBar.js";

export interface RailProps {
  active: RailItem;
  onSelect: (item: RailItem) => void;
  /** Offers the pages kept behind the all-pages flag as well. */
  allPages?: boolean;
  /** How many things wait behind a destination: Approvals' count. */
  counts?: Partial<Record<RailItem, number>>;
  items?: readonly RailItem[];
  brand?: ReactNode;
  modeSwitch?: ModeSwitch;
}

const accent = `var(--noctis-accent, ${identityAccent.vesper.primary})`;

/**
 * The navigation where there is width for a column. Plain `<button>` elements:
 * a native button already gives Tab order, Enter/Space activation, and a
 * visible focus ring, which is the "keyboard navigation, visible focus"
 * requirement in Section 5.2 without any hand-rolled key handling.
 */
export function Rail({
  active,
  onSelect,
  allPages = false,
  counts,
  items = railItems(allPages),
  brand = <NoctisMark size={30} />,
  modeSwitch,
}: RailProps): JSX.Element {
  const button = (
    icon: RailItem | "Business",
    label: string,
    lit: boolean,
    props: ButtonHTMLAttributes<HTMLButtonElement>,
    badge?: ReactNode,
  ): JSX.Element => {
    return (
      <button
        key={icon}
        type="button"
        {...props}
        style={{
          position: "relative",
          display: "grid",
          justifyItems: "center",
          gap: spacing.xs,
          minHeight: 56,
          minWidth: 0,
          flexShrink: 0,
          font: `${String(typography.scale.xs)}px ${typography.family}`,
          letterSpacing: typography.tracking.wide,
          color: lit ? accent : `var(--noctis-text, ${typography.color.muted})`,
          background: "transparent",
          // The marker sits behind the icon and label without leaving the button.
          isolation: "isolate",
          border: "none",
          borderRadius: corner.md,
          // No side padding: the column is narrow, and "Reminders" needs all of it.
          padding: `${String(spacing.sm)}px 0`,
          cursor: "pointer",
        }}
      >
        {lit && (
          <motion.span
            layoutId={icon === "Business" ? "noctis-rail-business" : "noctis-rail-current"}
            aria-hidden="true"
            style={{
              position: "absolute",
              inset: 0,
              zIndex: -1,
              borderRadius: corner.md,
              background: material.fillElevated,
              boxShadow: `inset 2px 0 0 ${accent}, -6px 0 14px -6px ${accent}`,
            }}
          />
        )}
        <NavIcon item={icon} />
        <span
          style={{
            maxWidth: "100%",
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {label}
        </span>
        {badge}
      </button>
    );
  };

  const item = (name: RailItem): JSX.Element => {
    const isActive = name === active;
    const { props, badge } = counted(name, counts?.[name]);
    return button(
      name,
      name,
      isActive,
      {
        ...props,
        "aria-current": isActive ? "page" : undefined,
        onClick: () => {
          onSelect(name);
        },
      },
      badge,
    );
  };

  return (
    <nav
      aria-label="Primary"
      style={{
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
        gap: spacing.xs,
        width: 84,
        flexShrink: 0,
        boxSizing: "border-box",
        padding: spacing.sm,
        background: `var(--noctis-surface, linear-gradient(180deg, ${depth.layers[0]}, ${depth.floor}))`,
        borderRight: `1px solid ${material.border}`,
        zIndex: elevation.rail,
      }}
    >
      <div
        style={{
          display: "grid",
          placeItems: "center",
          height: 56,
          flexShrink: 0,
          marginBottom: spacing.md,
        }}
      >
        {brand}
      </div>
      <div
        key={modeSwitch?.on ? "business" : "personal"}
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          gap: spacing.xs,
          overflowY: "auto",
          overflowX: "hidden",
          scrollbarWidth: "none",
          // Room for the focus ring around items in the scrolling list.
          padding: spacing.xs,
          marginInline: -spacing.xs,
        }}
      >
        {items.map(item)}
      </div>
      {modeSwitch &&
        button("Business", modeSwitch.label, modeSwitch.on, {
          role: "switch",
          "aria-checked": modeSwitch.on,
          onClick: modeSwitch.onToggle,
        })}
      {item("Settings")}
    </nav>
  );
}
