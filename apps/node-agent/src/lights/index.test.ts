import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LightsEvidenceSchema } from "@noctis/contracts";
import { afterEach, expect, it } from "vitest";

import type { AdapterContext } from "../adapters.js";
import { createLightsAdapters, createLightsService, type LightDriver } from "./index.js";
import { LightsAuthenticationError } from "./secrets.js";

const homes: string[] = [];
afterEach(() => {
  for (const path of homes.splice(0)) rmSync(path, { recursive: true, force: true });
});
function setup(driver: (name: string) => LightDriver, dotLights: string[] = []) {
  const home = mkdtempSync(join(tmpdir(), "noctis-lights-jobs-"));
  homes.push(home);
  writeFileSync(
    join(home, "lights.json"),
    JSON.stringify({
      lights: [
        { name: "desk", kind: "tuya", id: "a", room: "Model lab" },
        { name: "floor", kind: "tuya", id: "b" },
        { name: "bed", kind: "tapo", host: "127.0.0.1" },
      ],
      dotLights,
      scenes: {
        evening: [
          { light: "desk", on: true },
          { light: "bed", brightness: 30 },
        ],
      },
    }),
  );
  const options = {
    env: { NOCTIS_NODE_HOME: home },
    client: (light: { name: string }) => driver(light.name),
  };
  return { options, service: createLightsService(options) };
}

it("enforces the Dot allowlist at execution and verifies the requested state", async () => {
  const reads: string[] = [];
  const writes: string[] = [];
  const { options } = setup(
    (name) => ({
      state: () => {
        reads.push(name);
        return Promise.resolve({ online: true, on: false, controls: ["on"] });
      },
      set: () => {
        writes.push(name);
        return Promise.resolve();
      },
    }),
    ["desk"],
  );
  const adapters = createLightsAdapters(options);
  const listed = await adapters["lights.state"]({ dot: true }, context("lights.state"));
  expect(listed).toMatchObject({ lights: [{ name: "desk", room: "Model lab" }], scenes: [] });
  expect(reads).toEqual(["desk"]);
  await expect(
    adapters["lights.set"](
      { dot: true, changes: [{ light: "floor", on: true }] },
      context("lights.set"),
    ),
  ).rejects.toThrow(/allowlist/);
  await expect(
    adapters["lights.set"]({ dot: true, scene: "evening" }, context("lights.set")),
  ).rejects.toThrow(/allowlist/);
  await expect(
    adapters["lights.set"](
      { dot: true, changes: [{ light: "desk", colorTempK: 4000 }] },
      context("lights.set"),
    ),
  ).rejects.toThrow(/unsupported/i);
  expect(writes).toEqual([]);
  const changed = await adapters["lights.set"](
    { dot: true, changes: [{ light: "desk", on: true }] },
    context("lights.set"),
  );
  expect(writes).toEqual(["desk"]);
  expect(changed).toMatchObject({ verification: [{ light: "desk", verified: false }] });
});
const context = (capability: "lights.state" | "lights.set"): AdapterContext => ({
  signal: new AbortController().signal,
  grants: [
    {
      capability,
      id: "grant",
      nodeId: "node",
      operationClass: capability === "lights.state" ? "read_inspect" : "local_reversible_edit",
      constraintsVersion: 1,
      constraints: {},
      grantedAt: "2026-11-13T10:00:00Z",
    },
  ],
  env: {},
  runtimes: {},
  progress: () => undefined,
  stream: () => undefined,
  delta: () => undefined,
  ask: () => Promise.reject(new Error("unexpected ask")),
  fetchAttachment: () => Promise.reject(new Error("unexpected attachment")),
  delegate: () => Promise.reject(new Error("unexpected delegation")),
  uploadOutput: () => Promise.reject(new Error("unexpected upload")),
  streamFile: () => Promise.resolve(),
  streamScreen: () => Promise.resolve(),
});

it("applies scenes and answers with every light and scene name", async () => {
  const on: Record<string, boolean> = {};
  const { service } = setup((name) => ({
    state: () => Promise.resolve({ online: true, on: on[name] ?? false }),
    set: (change) => {
      on[name] = change.on ?? true;
      return Promise.resolve();
    },
  }));
  const evidence = LightsEvidenceSchema.parse(await service.set({ scene: "evening" }));
  expect(evidence.scenes).toEqual(["evening"]);
  expect(evidence.lights.map((light) => [light.name, light.on])).toEqual([
    ["desk", true],
    ["floor", false],
    ["bed", true],
  ]);
});

it("validates all targets before changing anything and refuses unknown scenes", async () => {
  let writes = 0;
  const { service } = setup(() => ({
    state: () => Promise.resolve({ online: true }),
    set: () => {
      writes++;
      return Promise.resolve();
    },
  }));
  await expect(
    service.set({
      changes: [
        { light: "desk", on: true },
        { light: "unknown", on: true },
      ],
    }),
  ).rejects.toThrow("unknown light");
  await expect(service.set({ scene: "missing" })).rejects.toThrow("unknown scene");
  expect(writes).toBe(0);
});

it("continues other lights after failures and blocks a brand after a wrong login", async () => {
  const writes: string[] = [];
  const { service } = setup((name) => ({
    state: () => Promise.resolve({ online: true }),
    set: () => {
      writes.push(name);
      return name === "desk"
        ? Promise.reject(new LightsAuthenticationError("password=private"))
        : Promise.resolve();
    },
  }));
  const evidence = await service.set({
    changes: [
      { light: "desk", on: true },
      { light: "floor", on: true },
      { light: "bed", on: true },
    ],
  });
  expect(writes).toEqual(["desk", "bed"]);
  expect(evidence.lights[0]?.error).toContain("login refused");
  expect(evidence.lights[1]?.error).toContain("login refused");
  expect(JSON.stringify(evidence)).not.toContain("private");
  await service.state();
  await service.set({ changes: [{ light: "floor", on: true }] });
  expect(writes).toEqual(["desk", "bed"]);
});

it("serializes concurrent jobs across service instances using the same node home", async () => {
  const events: string[] = [];
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const { options, service } = setup(() => ({
    state: () => Promise.resolve({ online: true }),
    set: async (change) => {
      events.push(`start:${String(change.on)}`);
      if (change.on) {
        entered();
        await wait;
      }
      events.push(`end:${String(change.on)}`);
    },
  }));
  const first = service.set({ changes: [{ light: "desk", on: true }] });
  await started;
  const second = createLightsService(options).set({ changes: [{ light: "desk", on: false }] });
  try {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events).toEqual(["start:true"]);
  } finally {
    release();
  }
  await Promise.all([first, second]);
  expect(events).toEqual(["start:true", "end:true", "start:false", "end:false"]);
});

it("requires a current capability grant and refuses cancelled adapter jobs", async () => {
  let writes = 0;
  const { options } = setup(() => ({
    state: () => Promise.resolve({ online: true }),
    set: () => {
      writes++;
      return Promise.resolve();
    },
  }));
  const adapters = createLightsAdapters(options);
  await expect(
    adapters["lights.set"]({ scene: "evening" }, context("lights.state")),
  ).rejects.toThrow("no lights.set grant");
  const ctx = context("lights.set");
  ctx.signal = AbortSignal.abort();
  await expect(adapters["lights.set"]({ scene: "evening" }, ctx)).rejects.toThrow("cancelled");
  expect(writes).toBe(0);
  expect(
    LightsEvidenceSchema.parse(await adapters["lights.state"]({}, context("lights.state"))).lights,
  ).toHaveLength(3);
});

it("shares authentication refusal between MCP services in a node lifetime and resets on a new lifetime", async () => {
  const writes: string[] = [];
  const { options } = setup((name) => ({
    state: () => Promise.resolve({ online: true }),
    set: () => {
      writes.push(name);
      return name === "desk"
        ? Promise.reject(new LightsAuthenticationError("wrong login"))
        : Promise.resolve();
    },
  }));
  const session = { ...options, env: { ...options.env, NOCTIS_LIGHTS_SESSION: "node-one" } };
  await createLightsService(session).set({ changes: [{ light: "desk", on: true }] });
  const evidence = await createLightsService(session).set({
    changes: [
      { light: "floor", on: true },
      { light: "bed", on: true },
    ],
  });
  expect(writes).toEqual(["desk", "bed"]);
  expect(evidence.lights[1]?.error).toContain("login refused");
  await createLightsService({
    ...options,
    env: { ...options.env, NOCTIS_LIGHTS_SESSION: "node-two" },
  }).set({ changes: [{ light: "floor", on: true }] });
  expect(writes).toEqual(["desk", "bed", "floor"]);
});

it("keeps other lights' evidence when one device returns invalid state", async () => {
  const { service } = setup((name) => ({
    state: () =>
      Promise.resolve(name === "desk" ? { online: true, brightness: NaN } : { online: true }),
    set: () => Promise.resolve(),
  }));
  const evidence = await service.state();
  expect(evidence.lights[0]?.error).toBeDefined();
  expect(evidence.lights.slice(1).map((light) => light.online)).toEqual([true, true]);
});

it("drives a Tuya light with a host over the local link, with its key from the protected file", async () => {
  const home = mkdtempSync(join(tmpdir(), "noctis-lights-local-"));
  homes.push(home);
  writeFileSync(
    join(home, "lights.json"),
    JSON.stringify({
      lights: [{ name: "desk", kind: "tuya", id: "a", host: "192.168.1.5", version: "3.4" }],
    }),
  );
  const writes: Record<string, unknown>[] = [];
  const opened: unknown[] = [];
  const service = createLightsService({
    env: { NOCTIS_NODE_HOME: home, LOCALAPPDATA: home },
    readSecret: () =>
      Promise.resolve({ username: "tuya-local", password: JSON.stringify({ a: { key: "k1" } }) }),
    tuyaLink: (options) => {
      opened.push([options.host, options.version]);
      return {
        read: async () => {
          await options.key().then((key) => opened.push(key));
          return { "20": true, "21": "white", "22": 1000, "23": 0, "24": "000003e803e8" };
        },
        write: (dps) => {
          writes.push(dps);
          return Promise.resolve();
        },
      };
    },
  });
  const result = await service.set({ changes: [{ light: "desk", on: false }] });
  expect(opened).toEqual([["192.168.1.5", "3.4"], "k1", "k1"]);
  expect(writes).toEqual([{ "20": false }]);
  expect(result.lights[0]).toMatchObject({ name: "desk", online: true, mode: "white" });
});

it("never puts local key text in the error when the key file is malformed", async () => {
  const home = mkdtempSync(join(tmpdir(), "noctis-lights-badkeys-"));
  homes.push(home);
  writeFileSync(
    join(home, "lights.json"),
    JSON.stringify({ lights: [{ name: "desk", kind: "tuya", id: "a", host: "192.168.1.5" }] }),
  );
  const service = createLightsService({
    env: { NOCTIS_NODE_HOME: home, LOCALAPPDATA: home },
    readSecret: () =>
      Promise.resolve({ username: "tuya-local", password: '{"a":{"key":"s3cret-key"' }),
  });
  const result = await service.state();
  expect(result.lights[0]?.error).toContain("local key file invalid");
  expect(JSON.stringify(result)).not.toContain("s3cret");
});
