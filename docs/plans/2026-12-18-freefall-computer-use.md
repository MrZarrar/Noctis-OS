# Computer use from Freefall

Noctis agents get Skydive-style "talk, it clicks" on Windows by taking Freefall's Windows client
(MIT) and replacing Freefall's Python brain with a small TypeScript brain inside the node agent. The
model is whichever Noctis runtime is already running (Claude Code or Codex on subscription), so
there are no API costs.

## How it fits

```mermaid
flowchart LR
  Dot["ChatGPT Dot (voice)"] -->|start_session| Core[Noctis core]
  Core --> Runtime["Vesper runtime (Claude Code / Codex)"]
  Runtime -->|noctis_computer tool| MCP["noctis-mcp (node agent)"]
  MCP -->|loopback WebSocket, Freefall protocol v1| Client[freefall-windows.exe]
  Client -->|UI Automation, window messages| App[Target Windows app]
```

- `native/freefall/`: Freefall's `clients/protocol`, `clients/core` and `clients/windows` crates, built
  to `freefall-windows.exe`. Linux client and Rust brain crates are left out.
- `apps/node-agent/src/computer/`: the brain. It listens on `127.0.0.1` on a free port, starts the
  client with a fresh owner token (HMAC handshake, so nothing else can pose as the brain), keeps the
  newest frame and element table, and turns the agent's command lines into `computer.commands`.
- `noctis_computer` tool in `noctis-mcp`: `start {task, app}`, `look`, `act {lines}`, `stop`. Each
  call returns the newest screenshot as an image plus the numbered element table, so the agent can
  `press #4` or `type #7 "text"` instead of guessing pixels.

## Limits we inherit

- Background mode only: the client acts inside one named app (`--private`) through UI Automation and
  posted window messages. The pointer never moves and the owner can keep working.
- Freefall refuses Drive mode (full-screen mouse and keyboard) in its headless Windows client. Noctis
  already has the Windows desktop MCP for full-screen work, so that stays the fallback.
- Pressing Esc twice on the keyboard stops the client and lets go of anything it holds.

## Safety

- Off by default. It turns on only when `computer.json` in the node home has `"agents": true` and a
  `binary` path, rechecked on every call, like the lights tool.
- The tool description carries the Noctis rule: stop and ask before anything that sends, posts,
  spends, signs up or deletes.
- One session per runtime, ended on `stop`, on client exit, or after the time budget.

## Voice

- ChatGPT Dot stays the voice front door: it already starts and steers Vesper sessions, and those
  sessions get the `noctis_computer` tool. No speech API is added.
- For dictating a prompt straight into Noctis: Windows voice typing (Win+H) on the PC and the
  keyboard microphone on the phone, both free and already working in the composer.

## Order of work

1. Ledger entry, then vendor the three crates and build `freefall-windows.exe`.
2. Brain protocol and handshake with a failing test first, against a fake client socket.
3. `noctis_computer` tool, default off, registered in `noctis-mcp`.
4. Typecheck, focused tests, commit and push. The owner runs the live check in Notepad.
