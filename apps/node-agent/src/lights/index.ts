import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  LightsEvidenceSchema,
  LightsSetPayloadSchema,
  LightsStatePayloadSchema,
  LightStateSchema,
  lightControlsForChange,
  type LightChange,
  type LightsConfig,
  type LightsEvidence,
  type LightState,
} from "@noctis/contracts";

import type { Adapter } from "../adapters.js";
import { AdapterRefused } from "../runtimes/Runtime.js";
import { lightsConfigPath, readLightsConfig } from "./config.js";
import { createSecretsReader, LightsAuthenticationError, type SecretReader } from "./secrets.js";
import { withLightsLock } from "./lock.js";
import { TapoClient } from "./tapo.js";
import { TuyaClient } from "./tuya.js";
import { LocalTuyaClient, tuyapiLink, type TuyaLink } from "./tuya-local.js";

type ConfigLight = LightsConfig["lights"][number];
const PROCESS_SESSION = randomUUID();
export function lightsProcessSession(env: NodeJS.ProcessEnv = process.env): string {
  return env.NOCTIS_LIGHTS_SESSION || PROCESS_SESSION;
}
export interface LightDriver {
  state(includeControls?: boolean): Promise<Omit<LightState, "name" | "kind">>;
  set(change: LightChange): Promise<void>;
}
export interface LightsOptions {
  env?: NodeJS.ProcessEnv;
  readSecret?: SecretReader;
  client?: (light: ConfigLight, config: LightsConfig) => LightDriver;
  tuyaLink?: (options: Parameters<typeof tuyapiLink>[0]) => TuyaLink;
}

function cancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new AdapterRefused("job was cancelled");
}

function verifyLight(change: LightChange, state: LightState | undefined) {
  const light = change.light;
  if (!state?.online || state.error !== undefined)
    return {
      light,
      verified: false,
      reason: state?.error ?? "The light did not report its state.",
    };
  const near = (expected: number | undefined, actual: number | undefined, tolerance: number) =>
    expected === undefined || (actual !== undefined && Math.abs(expected - actual) <= tolerance);
  const hueMatches =
    near(change.hue, state.hue, 1) ||
    (change.hue !== undefined &&
      state.hue !== undefined &&
      Math.abs(change.hue - state.hue) >= 359);
  const verified =
    (change.on === undefined || change.on === state.on) &&
    near(change.brightness, state.brightness, 1) &&
    (change.hue === undefined || state.mode === "colour") &&
    hueMatches &&
    near(change.saturation, state.saturation, 1) &&
    ((change.colorTempK === undefined && change.mode === undefined) || state.mode === "white") &&
    near(change.colorTempK, state.colorTempK, 50);
  return verified
    ? { light, verified }
    : { light, verified, reason: "Readback differed from the requested state." };
}

function finalLightChanges(changes: LightChange[]): LightChange[] {
  const byLight = new Map<string, LightChange>();
  for (const change of changes) {
    const merged = { ...byLight.get(change.light), ...change };
    if (change.hue !== undefined) {
      delete merged.mode;
      delete merged.colorTempK;
    } else if (change.mode !== undefined || change.colorTempK !== undefined) {
      delete merged.hue;
      delete merged.saturation;
    }
    byLight.set(change.light, merged);
  }
  return [...byLight.values()];
}

export function createLightsService(options: LightsOptions = {}) {
  const env = options.env ?? process.env;
  const secrets = createSecretsReader({
    env,
    ...(options.readSecret ? { read: options.readSecret } : {}),
  });
  const blocked = new Set<ConfigLight["kind"]>();
  const sessionKey = createHash("sha256")
    .update(lightsProcessSession(env))
    .digest("hex")
    .slice(0, 32);
  // Only refusal flags cross processes. Decrypted logins remain in each process's memory.
  const refusalPath = join(
    dirname(lightsConfigPath(env)),
    `lights-auth-refused-${sessionKey}.json`,
  );
  const drivers = new Map<string, LightDriver>();
  const tuyas = new Map<string, TuyaClient>();
  let tail: Promise<unknown> = Promise.resolve();
  const driver = (light: ConfigLight, config: LightsConfig): LightDriver => {
    const key = JSON.stringify([light, config.tuyaEndpoint, config.secrets]);
    let value = drivers.get(key);
    if (value) return value;
    if (options.client) value = options.client(light, config);
    else if (light.kind === "tapo")
      value = new TapoClient({ host: light.host, credentials: () => secrets("tapo", config) });
    else if (light.host !== undefined) {
      const localKey = async (): Promise<string> => {
        const { password } = await secrets("tuya-local", config);
        let key: unknown;
        try {
          key = (JSON.parse(password) as Record<string, { key?: unknown }>)[light.id]?.key;
        } catch {
          // A parse error quotes the text it choked on, which is the keys.
          throw new Error("local key file invalid");
        }
        if (typeof key !== "string" || !key) throw new Error("no local key for this light");
        return key;
      };
      const client = new LocalTuyaClient(
        (options.tuyaLink ?? tuyapiLink)({
          host: light.host,
          id: light.id,
          version: light.version,
          key: localKey,
        }),
      );
      value = {
        state: (includeControls) => client.state(includeControls),
        set: (change) => client.set(change),
      };
    } else {
      const tuyaKey = JSON.stringify([config.tuyaEndpoint, config.secrets.tuya]);
      let tuya = tuyas.get(tuyaKey);
      if (!tuya) {
        tuya = new TuyaClient({
          endpoint: config.tuyaEndpoint,
          credentials: () => secrets("tuya", config),
        });
        tuyas.set(tuyaKey, tuya);
      }
      const client = tuya;
      value = {
        state: (includeControls) => client.state(light.id, includeControls),
        set: (change) => client.set(light.id, change),
      };
    }
    drivers.set(key, value);
    return value;
  };
  const failure = async (light: ConfigLight, error: unknown): Promise<string> => {
    if (error instanceof LightsAuthenticationError) {
      blocked.add(light.kind);
      try {
        await writeFile(refusalPath, JSON.stringify([...blocked]), { mode: 0o600 });
      } catch {
        throw new AdapterRefused("could not save lights authentication refusal");
      }
    }
    return blocked.has(light.kind)
      ? `${light.kind} login refused until the node process restarts`
      : `${light.kind}: ${error instanceof Error ? error.message : "could not read or change it"}`.slice(
          0,
          300,
        );
  };
  const job = (input?: unknown, signal?: AbortSignal, dotRead = false): Promise<LightsEvidence> => {
    const run = async () => {
      cancelled(signal);
      const config = readLightsConfig(env);
      const payload = input === undefined ? undefined : LightsSetPayloadSchema.parse(input);
      const dot = dotRead || payload?.dot === true;
      const allowed = dot
        ? config.lights.filter((light) => config.dotLights.includes(light.name))
        : config.lights;
      const allowedName = (name: string) => allowed.some((light) => light.name === name);
      let changes: LightChange[] = [];
      if (payload !== undefined) {
        if ("scene" in payload) {
          const scene = Object.hasOwn(config.scenes, payload.scene)
            ? config.scenes[payload.scene]
            : undefined;
          if (!scene) throw new AdapterRefused(`unknown scene ${payload.scene}`);
          changes = scene;
        } else changes = payload.changes;
        for (const change of changes) {
          if (!allowedName(change.light))
            throw new AdapterRefused(
              dot ? "A light is outside the Dot allowlist." : `unknown light ${change.light}`,
            );
        }
      }
      return withLightsLock(
        lightsConfigPath(env),
        async () => {
          try {
            const saved: unknown = JSON.parse(await readFile(refusalPath, "utf8"));
            if (
              !Array.isArray(saved) ||
              !saved.every((brand: unknown) => brand === "tuya" || brand === "tapo")
            )
              throw new Error("invalid refusal flags");
            for (const brand of saved as Array<ConfigLight["kind"]>) blocked.add(brand);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT")
              throw new AdapterRefused("could not read lights authentication refusal");
          }
          const readLight = async (light: ConfigLight): Promise<LightState> => {
            const base = {
              name: light.name,
              kind: light.kind,
              online: false,
              ...(dot && light.room !== undefined ? { room: light.room } : {}),
            };
            if (blocked.has(light.kind)) return { ...base, error: await failure(light, undefined) };
            try {
              return LightStateSchema.parse({
                ...base,
                ...(await driver(light, config).state(dot)),
              });
            } catch (error) {
              return { ...base, error: await failure(light, error) };
            }
          };
          if (dot && changes.length > 0) {
            const targets = allowed.filter((light) =>
              changes.some((change) => change.light === light.name),
            );
            const before = await Promise.all(targets.map(readLight));
            for (const change of changes) {
              const light = before.find((entry) => entry.name === change.light);
              if (!light?.online) throw new AdapterRefused(`${change.light} is unavailable.`);
              const unsupported = lightControlsForChange(change).filter(
                (control) => !light.controls?.includes(control),
              );
              if (unsupported.length > 0)
                throw new AdapterRefused(
                  `${change.light}: unsupported controls (${unsupported.join(", ")}).`,
                );
            }
          }
          const errors = new Map<string, string>();
          for (const change of changes) {
            cancelled(signal);
            const light = allowed.find((entry) => entry.name === change.light)!;
            if (blocked.has(light.kind)) continue;
            try {
              await driver(light, config).set(change);
            } catch (error) {
              errors.set(light.name, await failure(light, error));
            }
          }
          cancelled(signal);
          const lights = await Promise.all(
            allowed.map(async (light) => {
              const state = await readLight(light);
              const error = errors.get(light.name);
              return error === undefined ? state : { ...state, error };
            }),
          );
          const scenes = Object.entries(config.scenes)
            .filter(([, scene]) => !dot || scene.every((change) => allowedName(change.light)))
            .map(([name]) => name);
          return LightsEvidenceSchema.parse({
            lights,
            scenes,
            ...(dot && payload !== undefined
              ? {
                  verification: finalLightChanges(changes).map((change) =>
                    verifyLight(
                      change,
                      lights.find((light) => light.name === change.light),
                    ),
                  ),
                }
              : {}),
          });
        },
        signal,
      );
    };
    const next = tail.then(run, run);
    tail = next.catch(() => undefined);
    return next;
  };
  return {
    state: (signal?: AbortSignal, dot?: boolean) => job(undefined, signal, dot),
    set: (input: unknown, signal?: AbortSignal) => job(input, signal),
  };
}

const services = new Map<string, ReturnType<typeof createLightsService>>();
export function lightsService(env: NodeJS.ProcessEnv = process.env) {
  const key = JSON.stringify([lightsConfigPath(env), lightsProcessSession(env)]);
  let service = services.get(key);
  if (!service) {
    service = createLightsService({ env });
    services.set(key, service);
  }
  return service;
}

export function createLightsAdapters(
  options?: LightsOptions,
): Record<"lights.state" | "lights.set", Adapter> {
  const service = options ? createLightsService(options) : undefined;
  const adapter =
    (capability: "lights.state" | "lights.set"): Adapter =>
    async (payload, context) => {
      if (
        !context.grants.some(
          (grant) => grant.capability === capability && grant.revokedAt === undefined,
        )
      )
        throw new AdapterRefused(`no ${capability} grant`);
      cancelled(context.signal);
      const target = service ?? lightsService(context.env);
      if (capability === "lights.state") {
        const { dot } = LightsStatePayloadSchema.parse(payload);
        return target.state(context.signal, dot);
      }
      return target.set(payload, context.signal);
    };
  return { "lights.state": adapter("lights.state"), "lights.set": adapter("lights.set") };
}
