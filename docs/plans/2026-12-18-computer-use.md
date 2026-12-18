# Computer use from Opensky

Noctis agents get Skydive-style "talk, it clicks" across the whole Windows desktop, ported from
Opensky (saadkamal/opensky, MIT) into the node agent. The model is whichever Noctis runtime is
already running (Claude Code or Codex on subscription), so there are no API costs.

The first version (32ab5a4) used Freefall's Windows client. Freefall keeps whole-desktop control
switched off and untested on Windows, so it was replaced the same day.

## How it fits

```mermaid
flowchart LR
  Dot["ChatGPT Dot (voice)"] -->|start_session| Core[Noctis core]
  Core --> Runtime["Vesper runtime (Claude Code / Codex)"]
  Runtime -->|noctis_computer look / act| Tool["computer tool (node agent)"]
  Tool -->|koffi: SendInput, GDI capture| Desktop[Windows desktop]
  Tool -->|PowerShell UI Automation helper| Controls[Buttons in the window in front]
```

`apps/node-agent/src/computer/`:

- `win32.ts`: mouse, keyboard and the window in front through user32 with koffi (Opensky's
  `native.js`).
- `screen.ts`: the primary screen as a PNG, longest side 1440, through GDI. Opensky's PowerShell
  capture script is blocked by Windows Defender as malicious on the owner's PC, so this is GDI
  directly.
- `controls.ts`: Opensky's UI Automation helper, unchanged. Lists the buttons, links, tabs and menu
  items of the window in front and presses a button without moving the pointer.
- `cost.ts`: Opensky's check for steps that pay, delete, run a command, send, move or agree.
- `lines.ts`, `open.ts`: the command lines and a shell-free opener for a fixed list of apps, folders
  and web links.
- `tool.ts`: `noctis_computer` with `look` and `act`.

## Safety

- Off unless `computer.json` in the node home has `"agents": true`, rechecked on every call.
- A costly step stops before it runs. The agent tells the owner and repeats it with
  `approved: true`, which Noctis classifies as an external write, so the owner approves it in
  Noctis. Codex and Hermes reach the tool over stdio, where Noctis cannot ask, so there a costly
  step always refuses.
- Typing or pressing keys into a terminal, the Start menu search or the Run box counts as running a
  command. `open` has no shell and no PATH search.
- Pressing Esc stops the rest of a batch.

## Voice

ChatGPT Dot stays the voice front door: it starts and steers Vesper sessions, and those sessions get
the tool. Win+H on the PC and the phone keyboard microphone cover dictation into Noctis. Opensky's
on-device speech to text is a later step.
