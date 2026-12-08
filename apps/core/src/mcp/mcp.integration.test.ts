import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it } from "vitest";

import { createLogger } from "../logging.js";
import { startCore } from "../server.js";
import type { RunningCore } from "../server.js";
import { mintMcpToken } from "./tokens.js";

let core: RunningCore | undefined;
let directory: string | undefined;

afterEach(async () => {
  await core?.close();
  core = undefined;
  if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
});

async function start(env: Record<string, string>): Promise<string> {
  directory = mkdtempSync(join(tmpdir(), "noctis-mcp-"));
  core = await startCore({
    config: {
      bindAddress: "127.0.0.1",
      port: 0,
      token: "0123456789abcdef0123456789abcdef",
      databasePath: join(directory, "core.db"),
      allowedOrigins: [],
      logLevel: "error",
      sessionTtlHours: 720,
    },
    env,
    logger: createLogger({ sink: () => undefined }),
  });
  return `http://127.0.0.1:${String(core.port)}/mcp`;
}

const post = (url: string, authorization?: string) =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });

it("answers 404 on /mcp by default, even to the owner's core token", async () => {
  const url = await start({});
  expect((await post(url)).status).toBe(404);
  expect((await post(url, "Bearer 0123456789abcdef0123456789abcdef")).status).toBe(404);
});

it("answers an agent token on /mcp with the Dot connector off, and 401 to others once it is on", async () => {
  const off = await start({});
  const token = mintMcpToken(core!.kernel.db, "agent", 60_000, "thread", core!.kernel.clock.now());
  expect((await post(off, `Bearer ${token}`)).status).toBe(200);
  await core?.close();

  const on = await start({ NOCTIS_DOT_CONNECTOR: "true" });
  expect((await post(on)).status).toBe(401);
  expect((await post(on, "Bearer 0123456789abcdef0123456789abcdef")).status).toBe(401);
});
