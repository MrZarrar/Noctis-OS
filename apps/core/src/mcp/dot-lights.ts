import { randomUUID } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { LightState } from "@noctis/contracts";
import {
  LightNameSchema,
  LightSettingsSchema,
  LightsSetCommandSchema,
  lightControlsForChange,
} from "@noctis/contracts";
import { z } from "zod";

import type { CommandContext } from "../kernel.js";
import type { LightsGateway } from "../lights/gateway.js";
import { LightsUnavailable } from "../lights/gateway.js";

export type DotLights = Pick<LightsGateway, "status" | "set">;

const Target = z.strictObject({ kind: z.enum(["light", "room"]), name: LightNameSchema });
type Target = z.infer<typeof Target>;
// ChatGPT may attach transport metadata to tool arguments. It is ignored, not authorization.
const dotTransportMetadata = z.unknown().optional();
const Write = z.strictObject({
  dot: dotTransportMetadata,
  target: z.strictObject({ kind: z.enum(["light", "room", "scene"]), name: LightNameSchema }),
  change: LightSettingsSchema.optional(),
  ownerAuthorized: z.literal(true),
});
const normalize = (name: string) => name.trim().toLowerCase();
const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});
const failure = (message: string) => ({
  content: [{ type: "text" as const, text: message }],
  isError: true,
});

function selectTarget(lights: LightState[], target: Target): LightState[] {
  if (target.kind === "light") {
    const matches = lights.filter((light) => normalize(light.name) === normalize(target.name));
    return matches.length === 1 ? matches : [];
  }
  const matches = lights.filter(
    ({ room }) => room !== undefined && normalize(room) === normalize(target.name),
  );
  return new Set(matches.map(({ room }) => room)).size === 1 ? matches : [];
}

export function registerDotLights(
  server: McpServer,
  context: () => CommandContext,
  lights?: DotLights,
): void {
  // The connector authenticates the owner; the gateway still checks the owner's Lights permission.
  const owner = () => ({ ...context(), actorId: "local" });
  async function inventory() {
    const status = await lights?.status(owner(), "dot");
    if (status?.lights === undefined) {
      throw new LightsUnavailable(
        503,
        status?.error ??
          (status?.granted
            ? "The Lights PC is offline."
            : "No PC has the Noctis Lights permission."),
      );
    }
    return status.lights;
  }
  const unavailable = (error: unknown) =>
    failure(
      error instanceof LightsUnavailable ? error.message : "Noctis Lights did not verify a result.",
    );
  const ambiguous = () =>
    failure("Ask the owner to identify one exact light or room from list_lights.");

  server.registerTool(
    "list_lights",
    {
      description:
        "On the owner's direct request, list allowlisted lights, rooms and configured scenes, with current state and supported controls. Optionally read one exact light or room.",
      inputSchema: z.strictObject({
        dot: dotTransportMetadata,
        ownerRequested: z.literal(true),
        target: Target.optional(),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ target }) => {
      try {
        const current = await inventory();
        const selected =
          target === undefined ? current.lights : selectTarget(current.lights, target);
        if (target !== undefined && selected.length === 0) return ambiguous();
        const rooms = new Map<string, string[]>();
        for (const light of selected) {
          if (light.room !== undefined)
            rooms.set(light.room, [...(rooms.get(light.room) ?? []), light.name]);
        }
        return text({
          lights: selected,
          rooms: [...rooms].map(([name, members]) => ({ name, lights: members })),
          scenes: current.scenes,
        });
      } catch (error) {
        return unavailable(error);
      }
    },
  );

  server.registerTool(
    "set_lights",
    {
      description:
        "On the owner's direct request, apply supported settings to one exact allowlisted light or room, or activate an allowlisted existing scene. Ask for clarification if the target is ambiguous. Report each failed or unverified light.",
      inputSchema: Write,
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        const current = await inventory();
        const idempotencyKey = randomUUID();
        let selected: LightState[] | undefined;
        let proposed: unknown;
        const { kind, name } = args.target;
        if (kind !== "scene") {
          if (args.change === undefined) return failure("Specify the light settings to change.");
          selected = selectTarget(current.lights, { kind, name });
          if (selected.length === 0) return ambiguous();
          proposed = {
            idempotencyKey,
            changes: selected.map((light) => ({ light: light.name, ...args.change })),
          };
        } else {
          if (args.change !== undefined)
            return failure("A configured scene already contains its settings.");
          const scenes = current.scenes.filter((scene) => normalize(scene) === normalize(name));
          if (scenes.length !== 1)
            return failure("Ask the owner to identify one exact scene from list_lights.");
          proposed = { idempotencyKey, scene: scenes[0] };
        }
        const parsed = LightsSetCommandSchema.safeParse(proposed);
        if (!parsed.success)
          return failure(
            "Choose valid settings for the target. Colour needs both hue and saturation. White mode and colour are separate settings.",
          );
        const command = parsed.data;
        if ("changes" in command) {
          for (const [index, change] of command.changes.entries()) {
            const light = selected![index]!;
            if (!light.online) return failure(`${light.name} is unavailable.`);
            const unsupported = lightControlsForChange(change).filter(
              (control) => !light.controls?.includes(control),
            );
            if (unsupported.length > 0)
              return failure(`${light.name} does not support ${unsupported.join(", ")}.`);
          }
        }
        const result = await lights!.set(owner(), command, "dot");
        const names =
          selected?.map((light) => light.name) ??
          result.verification?.map((entry) => entry.light) ??
          [];
        const verification = [...new Set(names)].map((light) => {
          const matches = result.verification?.filter((entry) => entry.light === light) ?? [];
          return (
            matches.find((entry) => !entry.verified) ??
            matches[0] ?? { light, verified: false, reason: "No readback for this light." }
          );
        });
        const verified = verification.filter((entry) => entry.verified).length;
        return text({
          status:
            verified === 0
              ? "unverified"
              : verified === verification.length
                ? "verified"
                : "partial",
          verification,
          lights: result.lights.filter((light) => names.includes(light.name)),
        });
      } catch (error) {
        return unavailable(error);
      }
    },
  );
}
