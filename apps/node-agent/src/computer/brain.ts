import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";

import { type WebSocket, WebSocketServer } from "ws";

/**
 * The Noctis side of Freefall protocol v1 (walidboulanouar/freefall@67d3757, MIT; see
 * docs/architecture/DONOR-PORT-LEDGER.md). freefall-windows.exe dials this loopback brain,
 * streams frames and element tables, and runs the command lines the Noctis runtime sends.
 * The runtime is the planner, so there is no model here.
 */

export type ComputerLaunch = { url: string; env: Record<string, string>; args: string[] };
export type Launcher = (launch: ComputerLaunch) => {
  kill(): void;
  exited: Promise<number | null>;
};

export type ComputerElement = {
  n?: number;
  role: string;
  title?: string;
  label?: string;
  placeholder?: string;
  value?: string;
  x: number;
  y: number;
  w: number;
  h: number;
};
export type ComputerFrame = { seq: number; width?: number; height?: number; jpeg: Buffer };
export type CommandResult = { cmd_id: string; ok: boolean; error?: string; observed?: unknown };

type Envelope = { type: string; data: Record<string, unknown> };

const PATH = "/v1/session";
const MAX_LINES = 20;
const proof = (token: string, role: "app" | "brain", nonce: string) =>
  createHmac("sha256", token).update(`freefall owner ${role}\n${nonce}`).digest("hex");
const same = (a: string, b: string) =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const ELEMENT_LINE = /^\s*(?:press|type|focus)\s+#(\d+)\b/i;

export type ComputerSession = Awaited<ReturnType<typeof startComputer>>;

export async function startComputer(options: {
  task: string;
  app: string;
  launch: Launcher;
  seconds?: number;
  timeoutMs?: number;
}) {
  const token = randomBytes(32).toString("hex");
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0, path: PATH });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}${PATH}`;
  const session = `s_${randomUUID()}`;

  let socket: WebSocket | undefined;
  let ended = false;
  let failure: string | undefined;
  let frame: ComputerFrame | undefined;
  let pendingJpeg: { seq: number; jpeg: Buffer } | undefined;
  let table: { name: string; elements: ComputerElement[] } | undefined;
  const results = new Map<string, CommandResult>();
  const log: string[] = [];
  const waiters = new Set<() => void>();
  const wake = () => {
    for (const waiter of waiters) waiter();
  };
  const until = (done: () => boolean, ms: number) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (!done() && !ended) return;
        clearTimeout(timer);
        waiters.delete(check);
        resolve();
      };
      const timer = setTimeout(() => {
        waiters.delete(check);
        resolve();
      }, ms);
      waiters.add(check);
      check();
    });
  const send = (type: string, data: object) =>
    socket?.send(JSON.stringify({ type, id: randomUUID(), session, ts: Date.now() / 1000, data }));

  const end = (why?: string) => {
    if (ended) return;
    ended = true;
    failure ??= why;
    socket?.close();
    server.close();
    wake();
  };

  server.on("connection", (ws) => {
    // One client per session: the one this launch started.
    if (socket !== undefined) return ws.close(1008, "busy");
    socket = ws;
    let proven = false;
    ws.on("close", () => end("the client closed the session"));
    ws.on("message", (raw, binary) => {
      const bytes = raw as Buffer;
      if (binary) {
        // 13-byte header: kind u8, ts f64, seq u32 (big endian); kind 1 is a JPEG frame.
        if (!proven || bytes.length < 13 || bytes.readUInt8(0) !== 1) return;
        pendingJpeg = { seq: bytes.readUInt32BE(9), jpeg: bytes.subarray(13) };
        return;
      }
      let message: Envelope;
      try {
        message = JSON.parse(bytes.toString("utf8")) as Envelope;
      } catch {
        return;
      }
      const data = message.data ?? {};
      if (!proven) {
        if (message.type !== "session.create") return;
        const nonce = typeof data.owner_nonce === "string" ? data.owner_nonce : "";
        const claimed = typeof data.owner_proof === "string" ? data.owner_proof : "";
        if (nonce === "" || !same(claimed, proof(token, "app", nonce))) {
          ws.close(1008, "owner proof");
          return end("owner proof failed: this is not the client Noctis started");
        }
        proven = true;
        send("session.created", {
          session,
          brain: "noctis/1",
          provider: null,
          decider: null,
          stt: "off",
          routines: false,
          voice_local: false,
          owner_proof: proof(token, "brain", nonce),
        });
        return wake();
      }
      switch (message.type) {
        case "media.frame.meta": {
          const seq = Number(data.seq);
          if (pendingJpeg?.seq === seq)
            frame = {
              seq,
              width: data.width as number,
              height: data.height as number,
              jpeg: pendingJpeg.jpeg,
            };
          break;
        }
        case "ax.elements":
          if (Array.isArray(data.elements))
            table = { name: String(data.table), elements: data.elements as ComputerElement[] };
          break;
        case "computer.command.results":
          for (const result of (data.results ?? []) as CommandResult[])
            results.set(result.cmd_id, result);
          break;
        case "computer.input.nack":
          log.push(`stopped by the owner (${String(data.scope)})`);
          break;
        case "input.text.append":
          send("task.updated", {
            task_id: 1,
            state: "active",
            title: options.task,
            origin: "user",
          });
          break;
      }
      wake();
    });
  });

  const child = options.launch({
    url,
    env: { FREEFALL_OWNER_TOKEN: token, FREEFALL_OWNER_BRAIN: url },
    args: [
      "--brain",
      url,
      "--text",
      options.task,
      "--mode",
      "background",
      "--private",
      options.app,
      "--seconds",
      String(options.seconds ?? 900),
      // The owner turned this tool on for agents; the screen goes to the runtime they chose.
      "--yes",
    ],
  });
  void child.exited.then((code) => end(`the client exited (${code ?? "killed"})`));

  await until(() => frame !== undefined, options.timeoutMs ?? 20_000);
  if (frame === undefined) {
    const why = failure ?? "no frame from the client; is the app running and visible?";
    child.kill();
    end(why);
    throw new Error(why);
  }

  let counter = 0;
  const look = () => ({
    frame,
    table: table?.name,
    elements: table?.elements ?? [],
    ended,
    failure,
    log: log.splice(0),
  });

  return {
    look,
    get ended() {
      return ended;
    },
    async act(lines: string[]) {
      if (ended) throw new Error(failure ?? "the computer session has ended");
      if (lines.length === 0 || lines.length > MAX_LINES)
        throw new Error(`send 1 to ${MAX_LINES} lines`);
      if (lines.some((line) => /[\r\n]/.test(line) || line.trim() === ""))
        throw new Error("each command must be one line");
      const before = frame!.seq;
      const cmds = lines.map((line) => {
        const element = ELEMENT_LINE.exec(line);
        counter += 1;
        return {
          cmd_id: String(counter).padStart(4, "0"),
          line: line.trim(),
          frame_seq: before,
          mode: "background",
          ...(element && table ? { element: { table: table.name, n: Number(element[1]) } } : {}),
        };
      });
      send("computer.commands", { cmds, frame_seq: before });
      await until(() => cmds.every((c) => results.has(c.cmd_id)), 30_000);
      // The client recaptures about once a second; show the screen after the actions.
      await until(() => frame!.seq > before, 3_000);
      return {
        results: cmds.map(
          (c) => results.get(c.cmd_id) ?? { cmd_id: c.cmd_id, ok: false, error: "no result" },
        ),
        ...look(),
      };
    },
    async stop(summary = "done") {
      if (!ended) {
        send("task.updated", { task_id: 1, state: "done", title: summary, origin: "model" });
        await Promise.race([child.exited, new Promise((r) => setTimeout(r, 3_000))]);
        child.kill();
      }
      end();
    },
  };
}
