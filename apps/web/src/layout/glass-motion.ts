import { flushSync } from "react-dom";

function still(): boolean {
  return document.hidden || matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Only the main pane gets a snapshot. Its live controls, subscriptions and
 * fixed windows keep a single owner throughout the transition. */
export function changePage(business: boolean, update: () => void): void {
  if (business || !document.startViewTransition || still()) {
    update();
    return;
  }
  document.startViewTransition(() => flushSync(update));
}

type Point = Pick<DOMPoint, "x" | "y">;
export function bloomOrigin(
  box: Pick<DOMRect, "left" | "top" | "width" | "height">,
  source: Point,
): string {
  const x = Math.min(box.width, Math.max(0, source.x - box.left));
  const y = Math.min(box.height, Math.max(0, source.y - box.top));
  return `${x}px ${y}px`;
}

/** A single delegate for the workbench, even with hundreds of list rows. */
export function glassInteractions(root: HTMLElement): () => void {
  let source: Point | undefined;
  const remember = (event: MouseEvent): void => {
    const trigger =
      event.target instanceof Element ? event.target.closest("button, a, [role=button]") : null;
    if (!trigger || still()) return;
    const box = trigger.getBoundingClientRect();
    source = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  };
  // showModal moves focus before dispatching toggle. Read the final position
  // after a picker has chosen which side of its anchor to open on.
  const opened = new MutationObserver((entries) => {
    for (const { target } of entries) {
      if (!(target instanceof HTMLDialogElement) || !target.open || !source || still()) continue;
      const box = target.getBoundingClientRect();
      // A phone's sheet rests on the edges of the screen, so it fades in where it is.
      if (box.width >= innerWidth - 1) {
        target.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: "ease-out" });
        source = undefined;
        continue;
      }
      target.style.transformOrigin = bloomOrigin(box, source);
      target.animate(
        [
          { opacity: 0, transform: "scale(.87,.78)" },
          { opacity: 1, transform: "scale(1.008,1.012)", offset: 0.76 },
          { opacity: 1, transform: "scale(1)" },
        ],
        { duration: 265, easing: "cubic-bezier(.18,.74,.26,1)" },
      );
      source = undefined;
    }
  });
  opened.observe(root, { subtree: true, attributeFilter: ["open"] });

  const track = (event: PointerEvent): void => {
    if (event.pointerType !== "mouse" || !(event.target instanceof Element)) return;
    const card = event.target.closest<HTMLElement>(".glass-card");
    if (!card || still()) return;
    const box = card.getBoundingClientRect();
    card.style.setProperty(
      "--glint-at",
      `${Math.round(event.clientX - box.left)}px ${Math.round(event.clientY - box.top)}px`,
    );
  };
  root.addEventListener("click", remember, true);
  root.addEventListener("pointermove", track);
  return () => {
    root.removeEventListener("click", remember, true);
    root.removeEventListener("pointermove", track);
    opened.disconnect();
  };
}
