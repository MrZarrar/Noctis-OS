import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { createVoice, VoiceUnavailable } from "./whisper.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function install() {
  const dir = mkdtempSync(join(tmpdir(), "noctis-whisper-"));
  dirs.push(dir);
  mkdirSync(join(dir, "bin", "Release"), { recursive: true });
  writeFileSync(join(dir, "bin", "Release", "whisper-server.exe"), "");
  writeFileSync(join(dir, "ggml-small.en-q5_1.bin"), "");
  return dir;
}

function fakes(transcript: string) {
  const spawned: string[][] = [];
  const posted: string[] = [];
  const spawn = (_file: string, args: string[]) => {
    spawned.push(args);
    const child = new EventEmitter() as EventEmitter & { kill(): void; exitCode: number | null };
    child.exitCode = null;
    child.kill = () => child.emit("exit", 1);
    return child;
  };
  const request = (url: string) => {
    const path = new URL(url).pathname;
    posted.push(path);
    return Promise.resolve(
      path === "/inference"
        ? Response.json({ text: transcript })
        : new Response("ok", { status: 200 }),
    );
  };
  return { spawn, request, spawned, posted };
}

it("is unavailable until whisper-server and a model are installed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "noctis-whisper-"));
  dirs.push(dir);
  const voice = createVoice({ dir, ...fakes("") });
  await expect(voice.transcribe(Buffer.from("RIFF"))).rejects.toBeInstanceOf(VoiceUnavailable);
});

it("starts the local server once on loopback and returns the trimmed text", async () => {
  const f = fakes(" Open Notepad and write a list.\n");
  const voice = createVoice({ dir: install(), ...f });
  expect(await voice.transcribe(Buffer.from("RIFF"))).toBe("Open Notepad and write a list.");
  expect(await voice.transcribe(Buffer.from("RIFF"))).toBe("Open Notepad and write a list.");
  expect(f.spawned).toHaveLength(1);
  expect(f.spawned[0]).toEqual(expect.arrayContaining(["--host", "127.0.0.1"]));
  expect(f.spawned[0]!.join(" ")).toContain("ggml-small.en-q5_1.bin");
  expect(f.posted.filter((p) => p === "/inference")).toHaveLength(2);
});

it("drops whisper's markers for silence", async () => {
  const voice = createVoice({ dir: install(), ...fakes(" [BLANK_AUDIO]\n") });
  expect(await voice.transcribe(Buffer.from("RIFF"))).toBe("");
});
