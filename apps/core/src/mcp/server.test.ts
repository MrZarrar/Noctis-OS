import { createServer } from "node:http";
import type { Server } from "node:http";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, describe, expect, it } from "vitest";

import { searchSetup } from "../vault/search-fixture.js";
import { handleMcpRequest } from "./server.js";
import type { McpDeps } from "./server.js";
import { mintMcpToken } from "./tokens.js";

const HOUR = 3_600_000;
const FILES = [
  {
    path: "reference/claude-usage.md",
    contents:
      "# Claude usage\n\nThe five-hour allowance resets on a rolling window. See [[Alex]].\n",
  },
  { path: "people/alex.md", contents: "---\ntype: person\n---\n# Alex\n\nA friend.\n" },
  {
    path: "reference/diary.md",
    contents: "---\nsensitive: true\n---\n# Diary\n\nallowance in secret\n",
  },
];

let servers: Server[] = [];
afterEach(() => {
  for (const server of servers) server.close();
  servers = [];
});

async function setup(options: { dotEnabled?: boolean } = {}) {
  const fixture = searchSetup(FILES);
  const deps: McpDeps = {
    kernel: fixture.kernel,
    vaultRoot: fixture.root,
    dotEnabled: () => options.dotEnabled ?? true,
  };
  const server = createServer((req, res) => void handleMcpRequest(deps, req, res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${String(typeof address === "object" && address !== null ? address.port : 0)}/mcp`;
  const mint = (scope: "agent" | "dot", ttl = HOUR, at = fixture.kernel.clock.now()) =>
    mintMcpToken(fixture.kernel.db, scope, ttl, "subject", at);
  const connect = async (token: string) => {
    const client = new Client({ name: "test", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }) as Transport,
    );
    return client;
  };
  const raw = (authorization?: string) =>
    fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(authorization === undefined ? {} : { authorization }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
  return { ...fixture, deps, url, mint, connect, raw };
}

const text = (result: unknown): string =>
  ((result as { content: Array<{ text: string }> }).content[0] as { text: string }).text;

describe("the MCP endpoint, agent scope", () => {
  it("answers 401 to no, invalid, expired and revoked tokens", async () => {
    const t = await setup();
    expect((await t.raw()).status).toBe(401);
    expect((await t.raw("Bearer nope")).status).toBe(401);
    expect((await t.raw("Basic abc")).status).toBe(401);
    const expired = t.mint("agent", 1000, t.kernel.clock.now() - HOUR);
    expect((await t.raw(`Bearer ${expired}`)).status).toBe(401);
    const revoked = t.mint("agent");
    t.kernel.db.prepare(`UPDATE mcp_tokens SET revoked_at = 'x'`).run();
    expect((await t.raw(`Bearer ${revoked}`)).status).toBe(401);
  });

  it("lists exactly the three vault tools, all read-only", async () => {
    const t = await setup();
    const client = await t.connect(t.mint("agent"));
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "vault_neighbours",
      "vault_read",
      "vault_search",
    ]);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
  });

  it("searches, reads and walks links in the vault, never returning sensitive notes", async () => {
    const t = await setup();
    const client = await t.connect(t.mint("agent"));

    const found = text(
      await client.callTool({ name: "vault_search", arguments: { query: "allowance" } }),
    );
    expect(found).toContain("reference/claude-usage.md");
    expect(found).not.toContain("diary");

    const read = text(
      await client.callTool({
        name: "vault_read",
        arguments: { path: "reference/claude-usage.md" },
      }),
    );
    expect(read).toContain("five-hour allowance");

    const hidden = await client.callTool({
      name: "vault_read",
      arguments: { path: "reference/diary.md" },
    });
    expect(hidden.isError).toBe(true);
    expect(text(hidden)).not.toContain("secret");

    const links = text(
      await client.callTool({
        name: "vault_neighbours",
        arguments: { path: "reference/claude-usage.md" },
      }),
    );
    expect(links).toContain("Alex");
  });

  it("serves agent tokens, and nothing else, while the Dot connector is off", async () => {
    const t = await setup({ dotEnabled: false });
    expect((await t.raw()).status).toBe(404);
    expect((await t.raw("Bearer nope")).status).toBe(404);
    expect((await t.raw(`Bearer ${t.mint("dot")}`)).status).toBe(404);
    expect((await t.raw(`Bearer ${t.mint("agent")}`)).status).toBe(200);
  });
});
