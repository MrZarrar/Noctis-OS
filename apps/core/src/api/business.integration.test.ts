import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";

import { createLogger } from "../logging.js";
import { startCore, type RunningCore } from "../server.js";

const token = "0123456789abcdef0123456789abcdef";
const owner = { authorization: `Bearer ${token}` };
const colors = { background: "#101820", surface: "#1b2633", text: "#f4efe6", accent: "#b08d57" };
let core: RunningCore | undefined;
let directory: string;

afterEach(async () => {
  await core?.close();
  core = undefined;
  if (directory) rmSync(directory, { recursive: true, force: true });
});

async function start(env: Record<string, string>): Promise<string> {
  core = await startCore({
    config: {
      bindAddress: "127.0.0.1",
      port: 0,
      token,
      databasePath: join(directory, "core.db"),
      allowedOrigins: [],
      logLevel: "error",
      sessionTtlHours: 720,
    },
    env,
    logger: createLogger({ sink: () => undefined }),
  });
  return `http://127.0.0.1:${core.port}`;
}

it("GET /business is 404 without a business", async () => {
  directory = mkdtempSync(join(tmpdir(), "noctis-business-api-"));
  const base = await start({});
  expect((await fetch(`${base}/business`, { headers: owner })).status).toBe(404);
  expect((await fetch(`${base}/business/logo`, { headers: owner })).status).toBe(404);
});

it("GET /business returns name, tag and colours, and no paths", async () => {
  directory = mkdtempSync(join(tmpdir(), "noctis-business-api-"));
  writeFileSync(join(directory, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  writeFileSync(
    join(directory, "business.json"),
    JSON.stringify({
      name: "Example Joinery",
      vaultTag: "example-joinery",
      brand: { colors, logo: "logo.svg" },
    }),
  );
  const base = await start({ NOCTIS_BUSINESS_DIR: directory });

  expect((await fetch(`${base}/business`)).status).toBe(401);
  const info = await fetch(`${base}/business`, { headers: owner });
  expect(await info.json()).toEqual({
    name: "Example Joinery",
    vaultTag: "example-joinery",
    brand: { colors },
  });

  expect((await fetch(`${base}/business/logo`)).status).toBe(401);
  const logo = await fetch(`${base}/business/logo`, { headers: owner });
  expect(logo.status).toBe(200);
  expect(logo.headers.get("content-type")).toBe("image/svg+xml");
});
