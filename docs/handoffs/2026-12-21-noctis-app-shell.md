# The Noctis app: its own window (GPT-6.2-Sol)

Another agent is restyling the web app at the same time. Files you own are listed below; touch no others.
Do not commit, push, deploy, restart anything, or run anything that opens a window on the owner's desktop:
the reviewer does the live test. Never use the live core, node or `%LOCALAPPDATA%\Noctis`.

## Goal

The owner runs Noctis on Windows as two Chrome `--app` windows (Presence and Vault), opened by a double clap,
plus the glance panel, a see-through window from `crates/noctis-window`. He now wants **one** Noctis window in
Noctis's own shell; the glance panel is the second window, on monitor two. Clicking something in the glance
panel must open it in that one Noctis window, never in a browser. No PC notifications are wanted.

## Contract with the page

`apps/web/src/shell/host.ts` is fixed: read its header. You implement the window's side. Set
`window.__noctisWindow = "app"` or `"glance"` with an initialization script (only on the core's origin).

## 1. `crates/noctis-window` (renamed from noctis-glance; binary `noctis.exe`)

- `noctis.exe <core url> <profile folder> app|glance`. One process, one WebContext, so one sign-in covers both.
- First run creates the hidden glance window exactly as today (class `NoctisGlance`, title `Noctis glance`,
  hidden, unfocused, no taskbar entry: the node finds, places and shows it). `glance` loads `<core url>/?screen=Glance`.
- `app` opens the main window: class `NoctisApp`, title `Noctis`, taskbar entry, icon, focused, transparent,
  undecorated, resizable, snappable, `<core url>/`. Created on first use, minimum 900x620 logical. When only
  `glance` was asked for, do not create it.
- A second launch does not start a second process: it passes its request (`app` or `glance`) to the running one
  and exits. Running `app` again shows, un-minimizes and focuses the window. Two launches at the same instant must
  still end with one process and both requests honoured. Scope the instance to the profile folder.
- Links: a new-window request from either window for the same origin opens in the app window: create or show and
  focus it, then dispatch `noctis:open` with the url (JSON-encoded into the script, never concatenated), waiting for
  that page's `ready` if it is still loading. Other http and https origins go to the default browser; everything else
  is refused. `about:blank` from the app window is allowed (panel pop-outs use `window.open`, see
  `apps/web/src/workbench/popouts.ts`; WebView2 has no Document Picture-in-Picture).
- Top-level navigation stays on the core's origin in both windows, as now.
- `close` and Alt+F4 on the app window hide it, so it reopens instantly; the process stays for the glance panel.
  Hidden or minimized windows stop drawing (`set_visible(false)`), as the glance window does now.
- Remember the app window's bounds and maximized state in the profile folder. First time: centred on the primary
  monitor at about 88% of its work area. Bounds on a monitor that is gone fall back to that. Maximized must
  respect the taskbar. Send `noctis:maximized` when it changes and once after `ready`.
- `ready` handling and the 8 s retry apply to each window separately. Reject `minimize`, `maximize`, `close` from glance.
- Microphone: dictation uses getUserMedia. It must work in the app window without a permission trap, for the core's
  origin only. Look at how wry 0.55.1 exposes WebView2 permissions; use webview2-com at the locked version if needed.
- Keep pure logic (arguments, origin checks, messages, bounds) in testable modules with unit tests. Dependencies
  only at versions already in `Cargo.lock` (you have no network). `cargo fmt`, `clippy -D warnings`, tests and
  `cargo build --release -p noctis-window` must pass.

## 2. `apps/node-agent`

- `src/glance/index.ts`: run `%LOCALAPPDATA%\Noctis\noctis.exe` (env override stays) with
  `[coreUrl, profile, "glance"]`. Keep the profile folder `glance-window`: the owner is signed in there.
  A custom `url` in `glance.json` is a test feature; support it by its origin or drop it, whichever is simpler.
- `src/clap.ts`: a double clap opens the one Noctis window (`noctis.exe <coreUrl> <profile> app`) and shows the
  glance panel if it is configured and hidden (never hides it). If `noctis.exe` is not installed, fall back to the
  existing Chrome placer with Presence only. The Vault window is gone. Keep the change small. Update the tests.

## 3. `scripts/shell/install.ps1`

Copies `target\release\noctis.exe` and the icon (`apps/desktop/src-tauri/icons/icon.ico`) into
`%LOCALAPPDATA%\Noctis`, and makes a Start Menu shortcut "Noctis" that opens the app window with that icon.
Takes the core url from `%LOCALAPPDATA%\Noctis\node\node.json` (`coreUrl`), without printing anything else in it: it
holds a credential. If noctis.exe or noctis-glance.exe is running from that folder, stop it first. Safe to run twice.
No autostart. Do not run it.

## 4. Docs

`docs/operations/HOME-SETUP.md`: update the clap and glance sections, and add a short "The Noctis window" section.

## Files you own

`crates/noctis-window/**`, `Cargo.lock`, `apps/node-agent/src/glance/**`, `apps/node-agent/src/clap*.ts`,
`apps/node-agent/src/main.ts`, `scripts/shell/**`, `docs/operations/HOME-SETUP.md`.

## Repository rules

`AGENTS.md` applies. Write a failing test before behaviour. Plain sentences in comments and docs: no em dashes,
no "not X but Y". Match the comment style around you. Smallest thing that works; no speculative options.

Report: files changed, commands run with results, anything you could not verify, and what the live test must check.
