import type { IncomingMessage, ServerResponse } from "node:http";

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { z } from "zod";

import type { Kernel } from "../kernel.js";
import { readNoteFor } from "../vault/recall.js";
import type { VaultRoot } from "../vault/root.js";
import { hasTag, neighboursOf, searchVault } from "../vault/search.js";
import { verifyMcpToken } from "./tokens.js";
import { vaultTagForTurn } from "./business-scope.js";
import type { McpScope } from "./tokens.js";

/**
 * Noctis's one MCP endpoint, in two scopes. `agent` is the vault tools, for the
 * agents Noctis runs, with a token minted for one turn. `dot` is the longer list
 * ChatGPT's Dot gets, behind OAuth. A token of one scope never reaches the other's
 * tools, because each scope builds its own server and registers only its own tools.
 */

export interface McpDeps {
  kernel: Kernel;
  vaultRoot?: VaultRoot;
  /** The `dotConnector` setting, read when a request arrives. */
  dotEnabled(): boolean;
  /** Where the OAuth metadata is advertised, when the connector is set up. */
  publicUrl?: string;
  /** Extra tools for the `dot` scope. */
  registerDotTools?(server: McpServer, subject: string): void;
  /** The business's Vault tag: a business turn's Vault tools see only those notes. */
  businessTag?: string;
  /** Jarvis's business tools, when a business is set up. */
  registerDotBusiness?(server: McpServer, subject: string): void;
}

export const MCP_PATH = "/mcp";
const MAX_BODY_BYTES = 1024 * 1024;

const text = (value: unknown): { content: Array<{ type: "text"; text: string }> } => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }],
});

const failure = (
  message: string,
): { content: Array<{ type: "text"; text: string }>; isError: true } => ({
  ...text(message),
  isError: true,
});

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

function entityIdFor(deps: McpDeps, path: string): string | undefined {
  return (
    deps.kernel.db
      .prepare(
        `SELECT e.id AS id FROM vault_items i JOIN vault_entities e ON e.item_id = i.id WHERE i.path = ?`,
      )
      .get(path) as { id: string } | undefined
  )?.id;
}

function isTaggedPath(deps: McpDeps, path: string, tag: string): boolean {
  const row = deps.kernel.db.prepare(`SELECT tags FROM vault_items WHERE path = ?`).get(path) as
    { tags: string } | undefined;
  return row !== undefined && hasTag(row.tags, tag);
}

/** The three read-only vault tools, shared by both scopes. Sensitive notes never come back. */
function registerVaultTools(server: McpServer, deps: McpDeps, onlyTag?: string): void {
  const only = onlyTag === undefined ? {} : { onlyTag };
  server.registerTool(
    "vault_search",
    {
      description:
        "Search the owner's notes by words in them, by a one-line summary and by other ways of asking. Returns paths, titles and snippets. Read a note with vault_read.",
      inputSchema: {
        query: z.string().min(1).max(500),
        limit: z.number().int().min(1).max(20).optional(),
      },
      annotations: READ_ONLY,
    },
    ({ query, limit }) => text(searchVault(deps.kernel.db, query, { limit: limit ?? 8, ...only })),
  );

  server.registerTool(
    "vault_read",
    {
      description: "Read one note by its path, as returned by vault_search or vault_neighbours.",
      inputSchema: { path: z.string().min(1).max(500) },
      annotations: READ_ONLY,
    },
    ({ path }) => {
      const id = entityIdFor(deps, path);
      const allowed = onlyTag === undefined || isTaggedPath(deps, path, onlyTag);
      const note =
        id === undefined || !allowed ? undefined : readNoteFor(deps.kernel.db, deps.vaultRoot, id);

      return note === undefined ? failure("No such note.") : text(note);
    },
  );

  server.registerTool(
    "vault_neighbours",
    {
      description:
        "The notes a note links to and the notes that link to it, each with the sentence that makes the link.",
      inputSchema: {
        path: z.string().min(1).max(500),
        limit: z.number().int().min(1).max(50).optional(),
      },
      annotations: READ_ONLY,
    },
    ({ path, limit }) =>
      text(
        neighboursOf(deps.kernel.db, path, {
          limit: limit ?? 20,
          ...only,
          ...(deps.vaultRoot === undefined ? {} : { root: deps.vaultRoot }),
        }),
      ),
  );
}

export function createNoctisMcp(deps: McpDeps, scope: McpScope, subject = ""): McpServer {
  const server = new McpServer({ name: "noctis", version: "1.0.0" });

  // Jarvis has the whole Vault; a business turn has only the business's notes.
  registerVaultTools(
    server,
    deps,
    scope === "agent" ? vaultTagForTurn(deps.kernel.db, subject, deps.businessTag) : undefined,
  );
  if (scope === "dot") {
    deps.registerDotTools?.(server, subject);
    deps.registerDotBusiness?.(server, subject);
  }

  return server;
}

function reply(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    ...headers,
  });
  res.end(JSON.stringify(body));
}

function bearer(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  const match = typeof header === "string" ? /^Bearer (\S+)$/.exec(header) : null;

  return match?.[1];
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("too_large");
    chunks.push(chunk);
  }

  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Serves one stateless request. With the Dot connector off, only a live agent
 * token is answered; everything else is a 404, so the endpoint reveals nothing
 * when it is exposed by mistake.
 */
export async function handleMcpRequest(
  deps: McpDeps,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const presented = bearer(req);
  const principal =
    presented === undefined
      ? undefined
      : verifyMcpToken(deps.kernel.db, presented, deps.kernel.clock.now());

  if (principal === undefined || (principal.scope === "dot" && !deps.dotEnabled())) {
    if (!deps.dotEnabled() || principal !== undefined) {
      reply(res, 404, { error: "not_found" });
      return;
    }

    reply(
      res,
      401,
      { error: "unauthorized" },
      {
        "www-authenticate":
          deps.publicUrl === undefined
            ? "Bearer"
            : `Bearer resource_metadata="${deps.publicUrl}/.well-known/oauth-protected-resource/mcp"`,
      },
    );
    return;
  }

  if (req.method !== "POST") {
    reply(res, 405, { error: "method_not_allowed" }, { allow: "POST" });
    return;
  }

  let body: unknown;

  try {
    body = await readJson(req);
  } catch (error) {
    reply(res, error instanceof Error && error.message === "too_large" ? 413 : 400, {
      error: "invalid_request",
    });
    return;
  }

  const server = createNoctisMcp(deps, principal.scope, principal.subject);
  // No session id generator: stateless, so every request stands alone.
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });

  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  // The SDK types its transports without `exactOptionalPropertyTypes` in mind.
  await server.connect(transport as Transport);
  await transport.handleRequest(req, res, body);
}
