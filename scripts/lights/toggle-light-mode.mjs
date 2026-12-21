// Flips one Tuya light between colour and white (max cool, full brightness) straight over the
// home network: no core round trip, no reading the other lights. Bind it to a key or controller
// button with install-shortcut.ps1. Home PC only (needs the node build in apps/node-agent/dist).
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { lightsConfigPath, readLightsConfig } from "../../apps/node-agent/dist/lights/config.js";
import { withLightsLock } from "../../apps/node-agent/dist/lights/lock.js";
import { createSecretsReader } from "../../apps/node-agent/dist/lights/secrets.js";
import { LocalTuyaClient, tuyapiLink } from "../../apps/node-agent/dist/lights/tuya-local.js";

const name = process.argv[2] ?? "Bedroom light";
const noctis = join(process.env.LOCALAPPDATA, "Noctis");
const env = {
  ...process.env,
  NOCTIS_NODE_HOME: process.env.NOCTIS_NODE_HOME ?? join(noctis, "node"),
};
const memory = join(noctis, `last-colour-${name.replace(/\W/g, "_")}.json`);

try {
  const config = readLightsConfig(env);
  const light = config.lights.find((entry) => entry.name === name);
  if (light?.kind !== "tuya" || !light.host) throw new Error(`${name} is not a local Tuya light`);
  const keys = JSON.parse((await createSecretsReader({ env })("tuya-local", config)).password);
  const raw = tuyapiLink({
    host: light.host,
    id: light.id,
    version: light.version,
    key: () => Promise.resolve(keys[light.id].key),
    keepOpen: true,
  });
  // One read serves both the mode check and the client's own read inside set().
  let dps;
  const client = new LocalTuyaClient({
    read: async () => (dps ??= await raw.read()),
    write: (changes) => raw.write(changes),
  });

  await withLightsLock(lightsConfigPath(env), async () => {
    const state = await client.state();
    if (state.mode === "colour") {
      // Remember the colour so the next flip brings it back.
      writeFileSync(memory, JSON.stringify({ hue: state.hue, saturation: state.saturation }));
      await client.set({ light: name, on: true, mode: "white", colorTempK: 6500, brightness: 100 });
    } else {
      let colour = { hue: 270, saturation: 100 };
      try {
        colour = JSON.parse(readFileSync(memory, "utf8"));
      } catch {
        // no saved colour yet
      }
      await client.set({ light: name, on: true, hue: colour.hue, saturation: colour.saturation });
    }
  });
  raw.close();
} catch (error) {
  appendFileSync(
    join(noctis, "toggle-light-mode.log"),
    `${new Date().toISOString()} ${error.message}\n`,
  );
  process.exitCode = 1;
}
// Any shared bulb connection left open after an error would keep the process alive.
process.exit();
