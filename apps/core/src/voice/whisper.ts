import { spawn as nodeSpawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createServer } from "node:net";
import { availableParallelism, homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/**
 * Speech to text on this PC with whisper.cpp's whisper-server, as Opensky does
 * (saadkamal/opensky@4c1b65e, MIT: app/whisper.js). Audio never leaves the machine and no API
 * is paid for. The server listens on loopback only, starts on the first request and stays up
 * while the core runs. Installed by hand into `%LOCALAPPDATA%\Noctis\whisper` (or
 * NOCTIS_WHISPER_DIR): `bin\Release\whisper-server.exe` plus one `ggml-*.bin` model. Without
 * them voice is simply unavailable.
 */

export class VoiceUnavailable extends Error {}

type Child = {
  kill(): unknown;
  exitCode: number | null;
  once(event: "exit", fn: () => void): unknown;
};
type Spawn = (file: string, args: string[], options: object) => Child;
type Request = (url: string, init?: RequestInit) => Promise<Response>;

export type Voice = { transcribe(wav: Buffer): Promise<string> };

// What whisper writes for silence or noise instead of words.
const MARKERS = /\[(?:BLANK_AUDIO|MUSIC|NOISE|SILENCE|INAUDIBLE)\]|\((?:silence|music|noise)\)/gi;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });
}

export function voiceDir(env: NodeJS.ProcessEnv = process.env): string {
  return (
    env.NOCTIS_WHISPER_DIR?.trim() ||
    join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "Noctis", "whisper")
  );
}

export function createVoice(
  options: { dir?: string; spawn?: Spawn; request?: Request } = {},
): Voice {
  const dir = options.dir ?? voiceDir();
  const spawn = options.spawn ?? nodeSpawn;
  const request = options.request ?? fetch;
  let url: string | undefined;
  let starting: Promise<string> | undefined;

  async function launch(): Promise<string> {
    const program = join(dir, "bin", "Release", "whisper-server.exe");
    const model = existsSync(dir)
      ? readdirSync(dir).find((name) => /^ggml-.+\.bin$/i.test(name))
      : undefined;
    if (!existsSync(program) || model === undefined)
      throw new VoiceUnavailable("voice is not installed on this PC");
    const port = await freePort();
    const threads = String(Math.max(1, Math.min(8, availableParallelism() - 2)));
    const child = spawn(
      program,
      ["--host", "127.0.0.1", "--port", String(port), "--model", join(dir, model), "-t", threads],
      { windowsHide: true, stdio: "ignore" },
    );
    const stop = () => child.kill();
    process.once("exit", stop);
    child.once("exit", () => {
      process.off("exit", stop);
      url = undefined;
    });
    const base = `http://127.0.0.1:${port}`;
    // Loading the model takes a moment; the server listens once it is ready.
    for (let i = 0; i < 120 && child.exitCode === null; i++) {
      const ready = await request(`${base}/`).then(
        (r) => r.ok,
        () => false,
      );
      if (ready) return (url = base);
      await delay(250);
    }
    stop();
    throw new VoiceUnavailable("the speech server did not start");
  }

  return {
    async transcribe(wav) {
      const base = url ?? (await (starting ??= launch().finally(() => (starting = undefined))));
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "speech.wav");
      form.append("response_format", "json");
      const response = await request(`${base}/inference`, { method: "POST", body: form });
      if (!response.ok) throw new Error(`speech server answered ${response.status}`);
      const { text } = (await response.json()) as { text?: unknown };
      return typeof text === "string" ? text.replace(MARKERS, "").replace(/\s+/g, " ").trim() : "";
    },
  };
}
