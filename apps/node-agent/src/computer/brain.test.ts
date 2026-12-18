import { createHmac } from "node:crypto";

import { afterEach, expect, it } from "vitest";
import WebSocket from "ws";

import { type ComputerSession, type Launcher, startComputer } from "./brain.js";

const proof = (token: string, role: "app" | "brain", nonce: string) =>
  createHmac("sha256", token).update(`freefall owner ${role}\n${nonce}`).digest("hex");

function frame(seq: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt8(1, 0);
  header.writeDoubleBE(1.5, 1);
  header.writeUInt32BE(seq, 9);
  return Buffer.concat([header, Buffer.from([0xff, 0xd8, seq])]);
}

const send = (ws: WebSocket, type: string, data: object) => ws.send(JSON.stringify({ type, data }));

/** A stand-in for freefall-windows: the same handshake and messages, no screen. */
function fakeClient(options: { badProof?: boolean } = {}) {
  const received: Array<{ type: string; data: Record<string, unknown> }> = [];
  let socket: WebSocket | undefined;
  let launchArgs: string[] = [];
  let seq = 0;
  const sendFrame = (ws: WebSocket) => {
    seq += 1;
    ws.send(frame(seq));
    send(ws, "media.frame.meta", { seq, width: 800, height: 600, display: 1, scale: 1 });
    send(ws, "ax.elements", {
      table: `t${seq}`,
      frame_seq: seq,
      frame: [800, 600],
      elements: [
        { n: 1, role: "edit", title: "Text editor", x: 0, y: 40, w: 800, h: 560 },
        { n: 2, role: "button", title: "Save", x: 10, y: 5, w: 40, h: 20 },
      ],
    });
  };
  const launch: Launcher = ({ url, env, args }) => {
    launchArgs = args;
    let exit!: (code: number | null) => void;
    const exited = new Promise<number | null>((resolve) => (exit = resolve));
    const ws = new WebSocket(url);
    socket = ws;
    const token = env.FREEFALL_OWNER_TOKEN!;
    const nonce = "ab".repeat(32);
    ws.on("open", () =>
      send(ws, "session.create", {
        client: "freefall-windows",
        mode: "background",
        owner_nonce: nonce,
        owner_proof: options.badProof ? "00" : proof(token, "app", nonce),
      }),
    );
    ws.on("message", (raw, binary) => {
      if (binary) return;
      const message = JSON.parse((raw as Buffer).toString("utf8")) as (typeof received)[number];
      received.push(message);
      if (message.type === "session.created") {
        expect(message.data.owner_proof).toBe(proof(token, "brain", nonce));
        sendFrame(ws);
        send(ws, "input.text.append", { text: args[args.indexOf("--text") + 1] });
      }
      if (message.type === "computer.commands") {
        const cmds = message.data.cmds as Array<{ cmd_id: string }>;
        send(ws, "computer.command.results", {
          results: cmds.map((c) => ({ cmd_id: c.cmd_id, ok: true, at: 2 })),
        });
        sendFrame(ws);
      }
      if (message.type === "task.updated" && message.data.state === "done") {
        ws.close();
        exit(0);
      }
    });
    ws.on("close", () => exit(1));
    return { kill: () => ws.terminate(), exited };
  };
  return { launch, received, args: () => launchArgs, socket: () => socket };
}

const sessions: ComputerSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.stop();
});

it("proves the owner token, then returns the first frame and element table", async () => {
  const client = fakeClient();
  const session = await startComputer({
    task: "save the note",
    app: "notepad",
    launch: client.launch,
  });
  sessions.push(session);
  expect(client.args()).toEqual(
    expect.arrayContaining(["--mode", "background", "--private", "notepad", "--yes"]),
  );
  const look = session.look();
  expect(look.frame?.seq).toBe(1);
  expect(look.frame?.jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
  expect(look.elements.map((e) => e.n)).toEqual([1, 2]);
});

it("sends element lines with the table they came from and waits for the next frame", async () => {
  const client = fakeClient();
  const session = await startComputer({ task: "save", app: "notepad", launch: client.launch });
  sessions.push(session);
  const result = await session.act(['type #1 "hello"', "press #2"]);
  const sent = client.received.find((m) => m.type === "computer.commands")!;
  expect(sent.data.cmds).toEqual([
    expect.objectContaining({
      line: 'type #1 "hello"',
      frame_seq: 1,
      mode: "background",
      element: { table: "t1", n: 1 },
    }),
    expect.objectContaining({ line: "press #2", element: { table: "t1", n: 2 } }),
  ]);
  expect(result.results.map((r) => r.ok)).toEqual([true, true]);
  expect(result.frame?.seq).toBe(2);
});

it("refuses lines that could smuggle a second command", async () => {
  const client = fakeClient();
  const session = await startComputer({ task: "save", app: "notepad", launch: client.launch });
  sessions.push(session);
  await expect(session.act(["press #2\nclick 1 1"])).rejects.toThrow(/one line/);
});

it("ends the task on stop so the client exits", async () => {
  const client = fakeClient();
  const session = await startComputer({ task: "save", app: "notepad", launch: client.launch });
  await session.stop("saved");
  expect(client.received.at(-1)).toMatchObject({ type: "task.updated", data: { state: "done" } });
  expect(session.ended).toBe(true);
});

it("rejects a client that cannot prove the token", async () => {
  const client = fakeClient({ badProof: true });
  await expect(
    startComputer({ task: "save", app: "notepad", launch: client.launch, timeoutMs: 2000 }),
  ).rejects.toThrow(/owner proof/);
});
