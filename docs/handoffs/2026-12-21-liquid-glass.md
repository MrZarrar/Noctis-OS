# Liquid glass across Noctis (GPT-6.3-Astra)

Another agent is building the native window at the same time. Files you own are listed below; touch no others.
Do not commit, push, deploy or restart anything, and never use the live core or node.

## Goal

The owner looks at Noctis all day and wants it beautiful. His words: "glass edges and liquid glass in the overall
UI". He loves the glance panel you will find in `apps/web/src/glance/` (clear glass over the desktop, a light sliding
round the rim, aurora, orbit): attached is a capture of it. The main app should feel like the same object. His taste is cinematic and dark:
Batman, Sherlock, noir. Looks come first; you may use the motion and three.js libraries already installed.

## 1. The window frame (`apps/web/src/shell/WindowFrame.tsx`, new)

In Noctis's own shell the window has no title bar and is transparent. Read `apps/web/src/shell/host.ts`; do not
change it. When `shellWindow() === "app"`:

- **Glass edges, solid middle.** A rim of real glass round the whole window, through which the desktop shows, with
  rounded corners, a lit edge, and the sliding light the glance panel has. Inside it the app sits as a solid, readable
  dark pane with its own rounded corners. Page background must be transparent only in the shell, never in a browser.
- The top rim is the title bar: tall enough to grab, the Noctis mark, the current page's name, and minimize, maximize
  and close. Real buttons with labels and focus rings, at least 36px targets, easy to read over a white desktop too.
  Dragging the rim calls `dragWindow`, a double click toggles maximize, `GRIPS` resize from the edges.
- When maximized (`useMaximized`) the side rims and corners shrink away and the bar stays.
- In a browser or on a phone the frame renders its children unchanged. The login screen and the blank loading screens
  need the frame in the shell too, or the owner could not move or close the window there.
- Use `100dvh` inside carefully: the app's pages assume the full viewport height, so make sure nothing overflows the
  pane, and `position: fixed` parts (dialogs, floating panels, the companion core) stay inside it sensibly.

## 2. Liquid glass (tokens and shared parts)

- Rework the shared material in `packages/ui/src/tokens/material.ts` and the places that draw it, so the rail, cards,
  composer, menus, dialogs, floating panels, buttons and the tab bar read as liquid glass: light bending at the edges
  (an SVG displacement filter in `backdrop-filter` works in Chromium), specular highlights, depth, and soft motion when
  pressed, hovered or opened. Safari on iPhone is a real client: it needs a good plain-blur version with no broken look.
- Give the glass something to bend: a slow, quiet light behind the app that suits the current backdrop image. The
  glance panel's `Aurora.tsx` and `ticker.ts` (one 30 fps loop that stops when hidden) can be reused.
- **Reading comes first.** On 2026-10-16 the owner rejected cards at 4 to 7% white because text behind them showed
  through and neither could be read. Text behind a panel must never be legible. Long text (threads, notes, Vault) sits
  on calm, near-solid ground; `packages/ui/src/tokens/contrast.test.ts` must stay green.
- Performance: no full-screen blur over anything animated, few refracting elements at a time, none inside long
  scrolling lists, nothing drawing while hidden, and everything still under reduced motion.
- Business mode (`.noctis-business`) is a separate, flat brand look: leave it exactly as it is.

## Traps

- The core's policy drops inline `<style>` elements. CSS goes in a `.css` file; inline SVG elements are fine.
- `apps/web/src/index.css` and many pages style inline from tokens, so change tokens first and pages last.
- Never write shared module state while rendering, and never re-raise floating panels on each render.
- House style: no small uppercase letter-spaced labels, no violet glow behind a centred hero, no row of three
  identical cards, no decorative icon on every card. UI copy in sentence case, no em dashes.
- `apps/web/e2e/*` finds things by role and label. Keep every existing name and label.

## Also wire this in `App.tsx`

`useShellLinks`: `?thread=<id>` opens that thread the way the existing thread link does, `?screen=<page>` shows that
page, both without a reload and with a working back button. The Presence page is the start page, as now.

## Files you own

`packages/ui/src/**`, `apps/web/src/**` except `apps/web/src/shell/host.ts`, and tests beside them.
In `apps/web/src/glance/` only fix class names (`glance-glass` on the root is now `shell shell-glance`).

## Repository rules

`AGENTS.md` applies. Tests for behaviour (the frame, link handling); no tests that restate styles. `npx tsc -b`,
`npx tsc -p apps/web --noEmit`, `npx eslint` and `npx prettier --check` on your files, and
`npx vitest run apps/web packages/ui` must pass. Build with `npx vite build` in `apps/web`. If you can run
Playwright, look at your own work on Presence, Threads, Vault, Settings and a phone viewport, and keep improving it.

Report: files changed, design decisions, commands run with results, what you could not check.
