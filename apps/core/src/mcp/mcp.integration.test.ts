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

const OWNER = {
  authorization: "Bearer 0123456789abcdef0123456789abcdef",
  "content-type": "application/json",
};

it("serves OAuth and the Dot tools only once the connector is on and has an address", async () => {
  const off = await start({ NOCTIS_PUBLIC_URL: "https://noctis.example.test" });
  const root = off.replace(/\/mcp$/, "");
  expect((await fetch(`${root}/.well-known/oauth-authorization-server`)).status).toBe(404);
  expect((await fetch(`${root}/register`, { method: "POST" })).status).toBe(404);
  await core?.close();

  const noAddress = await start({ NOCTIS_DOT_CONNECTOR: "true" });
  expect(
    (await fetch(`${noAddress.replace(/\/mcp$/, "")}/.well-known/oauth-authorization-server`))
      .status,
  ).toBe(404);
  await core?.close();

  const on = await start({
    NOCTIS_DOT_CONNECTOR: "true",
    NOCTIS_PUBLIC_URL: "https://noctis.example.test",
  });
  const meta = await fetch(`${on.replace(/\/mcp$/, "")}/.well-known/oauth-authorization-server`);
  expect(meta.status).toBe(200);
  expect(((await meta.json()) as { issuer: string }).issuer).toBe("https://noctis.example.test/");
  const challenge = await post(on);
  expect(challenge.status).toBe(401);
  expect(challenge.headers.get("www-authenticate")).toContain(
    "https://noctis.example.test/.well-known/oauth-protected-resource/mcp",
  );
});

it("lets the owner disconnect Dot, which ends its tokens", async () => {
  const url = await start({ NOCTIS_DOT_CONNECTOR: "true" });
  const base = url.replace(/\/mcp$/, "");
  const db = core!.kernel.db;
  const dot = mintMcpToken(db, "dot", 60_000, "client", core!.kernel.clock.now());
  expect((await post(url, `Bearer ${dot}`)).status).toBe(200);

  const denied = await fetch(`${base}/commands/dot.revoke`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idempotencyKey: "r0" }),
  });
  expect(denied.status).toBe(401);

  const revoked = await fetch(`${base}/commands/dot.revoke`, {
    method: "POST",
    headers: OWNER,
    body: JSON.stringify({ idempotencyKey: "r1" }),
  });
  expect(revoked.status).toBe(200);
  expect(((await revoked.json()) as { tokens: number }).tokens).toBe(1);
  expect((await post(url, `Bearer ${dot}`)).status).toBe(401);

  const config = (await (await fetch(`${base}/configuration`, { headers: OWNER })).json()) as {
    dot: { addressSet: boolean; activeTokens: number };
  };
  expect(config.dot).toEqual({ addressSet: false, clients: 0, activeTokens: 0 });
});
