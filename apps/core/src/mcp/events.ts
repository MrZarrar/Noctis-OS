import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import type { ServerCapabilities } from "@modelcontextprotocol/sdk/types.js";
import type { DOT_PUSH_KINDS } from "@noctis/contracts";
import { z } from "zod";

import type { Kernel } from "../kernel.js";
import { getActiveTodoAssignment } from "../productivity/service.js";
import { FEED_KINDS } from "./feed.js";
import type { FeedItem } from "./feed.js";

/**
 * MCP Events on the Dot server, following OpenAI's "MCP Events" page
 * (developers.openai.com/plugins/build/mcp-events): `events/list`, `events/subscribe` and
 * `events/unsubscribe`, a signed challenge before a callback is trusted, one event per signed
 * POST (Standard Webhooks, HMAC-SHA256), retries with backoff, and never two deliveries in
 * flight for one subscription. Pull (`noctis_updates`) is the fallback for anything missed.
 */

export type PushKind = (typeof DOT_PUSH_KINDS)[number];

export interface EventsDeps {
  kernel: Kernel;
  /** The `dotPushKinds` setting, read when an item is pushed. */
  pushKinds(): readonly PushKind[];
  fetch?: typeof fetch;
  sleep?(ms: number): Promise<void>;
}

const EVENT = "noctis.update";
const TODO_ASSIGNED = "noctis.todo_assigned";
const CALLBACK_ERROR = -32015;
const INVALID_PARAMS = -32602;
const TTL_DEFAULT_MS = 24 * 3_600_000;
const TTL_MIN_MS = 60_000;
const TTL_MAX_MS = 7 * 86_400_000;
/** The delay before each retry: five attempts in all. */
const BACKOFF_MS = [1_000, 5_000, 30_000, 120_000];
const REQUEST_TIMEOUT_MS = 10_000;
/** Hosts a webhook may live on. The page names none, so this is the narrowest reading. */
const WEBHOOK_DOMAINS = ["openai.com", "chatgpt.com"];

const KindsArgument = z.object({ kinds: z.array(z.enum(FEED_KINDS)).max(8).optional() }).strict();
const NoArguments = z.strictObject({});

const DEFINITION = {
  name: EVENT,
  description:
    "Something changed in Noctis that the owner may want to hear about: a session or approval waiting for them, a failure, a finished session or a scheduled task.",
  delivery: ["webhook"],
  inputSchema: {
    type: "object",
    properties: {
      kinds: {
        type: "array",
        items: { type: "string", enum: [...FEED_KINDS] },
        description: "Only these kinds. Leave out for all of them.",
      },
    },
    additionalProperties: false,
  },
  payloadSchema: {
    type: "object",
    properties: {
      itemId: { type: "string" },
      kind: { type: "string", enum: [...FEED_KINDS] },
      threadId: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      options: { type: "array", items: { type: "string" } },
      startedByDot: { type: "boolean" },
      createdAt: { type: "string" },
    },
    required: ["itemId", "kind", "title", "body", "createdAt"],
  },
} as const;

const ASSIGNMENT_DEFINITION = {
  name: TODO_ASSIGNED,
  description:
    "The owner explicitly assigned a to-do to Jarvis. Use read_todo and claim_todo_assignment before acting. If the event data is unavailable, noctis_updates shows the pending assignment.",
  delivery: ["webhook"],
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  payloadSchema: {
    type: "object",
    properties: { todoId: { type: "string" }, assignmentId: { type: "string" } },
    required: ["todoId", "assignmentId"],
  },
} as const;

function invalid(message: string): McpError {
  return new McpError(INVALID_PARAMS, message);
}

function callbackError(reason: "challenge_failed" | "timeout"): McpError {
  return new McpError(CALLBACK_ERROR, "The callback endpoint could not be verified.", { reason });
}

/** An https address on an OpenAI or ChatGPT host, on the default port, with no credentials. */
export function allowedWebhook(raw: string): URL | undefined {
  let url: URL;

  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }

  const host = url.hostname.toLowerCase();

  return url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    WEBHOOK_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`))
    ? url
    : undefined;
}

/** `whsec_` plus base64 that decodes to 24 to 64 bytes, as the spec requires. */
function secretKey(secret: string): Buffer | undefined {
  if (!secret.startsWith("whsec_")) return undefined;

  const key = Buffer.from(secret.slice(6), "base64");

  return key.length >= 24 && key.length <= 64 ? key : undefined;
}

function sign(key: Buffer, id: string, timestamp: string, body: string): string {
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function subscriptionId(clientId: string, name: string, args: unknown, url: string): string {
  return createHash("sha256")
    .update(`${clientId}\n${name}\n${canonical(args)}\n${url}`)
    .digest("hex")
    .slice(0, 32);
}

interface Subscription {
  id: string;
  client_id: string;
  event_name: string;
  url: string;
  secret: string;
  kinds_json: string;
  expires_at: string;
}

const same = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Signs and sends to webhooks. One queue per subscription, drained one event at a time. */
export function createPusher(deps: EventsDeps): {
  push(items: readonly FeedItem[]): void;
  verify(id: string, url: string, secret: string): Promise<void>;
  /** Resolves when every queue is empty. For tests and shutdown. */
  idle(): Promise<void>;
} {
  const { db, clock, logger } = deps.kernel;
  const send = deps.fetch ?? fetch;
  const sleep = (ms: number) => deps.sleep?.(ms) ?? new Promise<void>((resolve) => setTimeout(resolve, ms));
  const queues = new Map<string, FeedItem[]>();
  const draining = new Map<string, Promise<void>>();

  const post = (
    subId: string,
    url: string,
    secret: string,
    webhookId: string,
    body: string,
  ): Promise<Response> => {
    const key = secretKey(secret) as Buffer;
    const timestamp = String(Math.floor(clock.now() / 1000));

    return send(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": timestamp,
        "webhook-signature": sign(key, webhookId, timestamp, body),
        "X-MCP-Subscription-Id": subId,
      },
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  };

  const remove = (id: string): void => {
    db.prepare(`DELETE FROM dot_subscriptions WHERE id = ?`).run(id);
    queues.delete(id);
  };

  const stored = (id: string): Subscription | undefined => {
    const sub = db.prepare(`SELECT * FROM dot_subscriptions WHERE id = ?`).get(id) as
      | Subscription
      | undefined;

    if (sub !== undefined && Date.parse(sub.expires_at) <= clock.now()) {
      remove(id);
      return undefined;
    }

    // A client whose tokens are all revoked, expired or rotated away has lost its access.
    if (sub !== undefined) {
      const at = new Date(clock.now()).toISOString();
      const live = db
        .prepare(
          `SELECT 1 FROM mcp_tokens
             WHERE scope = 'dot' AND subject = ? AND revoked_at IS NULL AND expires_at > ?
           UNION ALL
           SELECT 1 FROM mcp_oauth_refresh
             WHERE client_id = ? AND revoked_at IS NULL AND used_at IS NULL AND expires_at > ?`,
        )
        .get(sub.client_id, at, sub.client_id, at);

      if (live === undefined) {
        remove(id);
        return undefined;
      }
    }

    return sub;
  };

  async function deliver(id: string, item: FeedItem): Promise<void> {
    const isAssignment = item.todoId !== undefined;
    const body = JSON.stringify({
      eventId: item.id,
      name: isAssignment ? TODO_ASSIGNED : EVENT,
      timestamp: new Date(clock.now()).toISOString(),
      data: isAssignment
        ? { todoId: item.todoId, assignmentId: item.id }
        : {
            itemId: item.id,
            kind: item.kind,
            ...(item.threadId === undefined ? {} : { threadId: item.threadId }),
            title: item.title,
            body: item.body,
            ...(item.options === undefined ? {} : { options: item.options }),
            startedByDot: item.startedByDot,
            createdAt: item.createdAt,
          },
      cursor: String(item.seq),
    });

    for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt += 1) {
      const sub = stored(id);
      if (sub === undefined) return;
      if (
        item.todoId !== undefined &&
        getActiveTodoAssignment(db, item.todoId, item.id) === undefined
      )
        return;

      try {
        // A fresh timestamp and signature on every attempt, the same event id.
        const response = await post(id, sub.url, sub.secret, item.id, body);

        if (response.ok || response.status === 413) return;
        if (response.status === 410) {
          remove(id);
          return;
        }
      } catch (error) {
        logger.log("warn", "dot webhook delivery failed", {
          reason: error instanceof Error ? error.message : "unknown",
        });
      }

      const delay = BACKOFF_MS[attempt];
      if (delay === undefined) return;
      await sleep(delay);
    }
  }

  async function drain(id: string): Promise<void> {
    for (let item = queues.get(id)?.shift(); item !== undefined; item = queues.get(id)?.shift()) {
      await deliver(id, item);
    }
    draining.delete(id);
  }

  return {
    push(items) {
      const setting = deps.pushKinds();
      const subs = db.prepare(`SELECT * FROM dot_subscriptions`).all() as unknown as Subscription[];

      for (const item of items) {
        const assignment = item.kind === "todo_assigned";
        const wanted =
          assignment ||
          setting.includes(item.kind as PushKind) ||
          (item.kind === "finished" && item.startedByDot && setting.includes("finished_dot"));
        if (!wanted) continue;

        for (const sub of subs) {
          if (sub.event_name !== (assignment ? TODO_ASSIGNED : EVENT)) continue;
          const kinds = JSON.parse(sub.kinds_json) as string[];
          if (kinds.length > 0 && !kinds.includes(item.kind)) continue;

          queues.set(sub.id, [...(queues.get(sub.id) ?? []), item]);
          if (!draining.has(sub.id)) draining.set(sub.id, drain(sub.id));
        }
      }
    },

    async verify(id, url, secret) {
      const challenge = randomUUID();
      let response: Response;

      try {
        response = await post(id, url, secret, randomUUID(), JSON.stringify({ type: "verification", challenge }));
      } catch {
        throw callbackError("timeout");
      }

      const text = response.ok ? await response.text().catch(() => "") : "";
      let echoed = text.trim();

      try {
        const parsed = JSON.parse(text) as { challenge?: unknown };
        if (typeof parsed.challenge === "string") echoed = parsed.challenge;
      } catch {
        // A plain-text echo is accepted as it stands.
      }

      if (!response.ok || !same(echoed, challenge)) throw callbackError("challenge_failed");
    },

    async idle() {
      while (draining.size > 0) await Promise.all(draining.values());
    },
  };
}

/** Registers the capability and the three methods on one request's Dot server. */
export function registerDotEvents(
  server: McpServer,
  deps: EventsDeps,
  pusher: ReturnType<typeof createPusher>,
  clientId: string,
): void {
  const { db, clock } = deps.kernel;

  server.server.registerCapabilities({ events: {} } as ServerCapabilities);

  server.server.setRequestHandler(
    z.object({ method: z.literal("events/list"), params: z.looseObject({}).optional() }),
    () => ({ events: [DEFINITION, ASSIGNMENT_DEFINITION] }),
  );

  const Subscribe = z.object({
    method: z.literal("events/subscribe"),
    params: z.looseObject({
      name: z.string(),
      arguments: z.unknown().optional(),
      delivery: z.looseObject({ mode: z.string(), url: z.string(), secret: z.string() }),
      ttlMs: z.number().nullable().optional(),
    }),
  });

  server.server.setRequestHandler(Subscribe, async ({ params }) => {
    if (params.name !== EVENT && params.name !== TODO_ASSIGNED)
      throw invalid(`Unknown event ${params.name}.`);

    const args = KindsArgument.safeParse(params.arguments ?? {});
    const { mode, url, secret } = params.delivery;

    if (!args.success)
      throw invalid("kinds must be a list of needs_you, failed, finished or task_done.");
    if (params.name === TODO_ASSIGNED && !NoArguments.safeParse(args.data).success)
      throw invalid("The to-do assignment event takes no arguments.");
    if (mode !== "webhook") throw invalid("Only webhook delivery is supported.");

    const hook = allowedWebhook(url);

    if (hook === undefined)
      throw invalid("The webhook must be an https address on an OpenAI or ChatGPT host.");
    if (secretKey(secret) === undefined) {
      throw invalid("The secret must be whsec_ followed by base64 that decodes to 24 to 64 bytes.");
    }

    const id = subscriptionId(clientId, params.name, args.data, hook.href);
    const existing = db.prepare(`SELECT secret FROM dot_subscriptions WHERE id = ?`).get(id) as
      { secret: string } | undefined;
    const now = clock.now();

    // Verified once per identity and secret: a refresh does not repeat the challenge.
    if (existing === undefined || existing.secret !== secret) {
      await pusher.verify(id, hook.href, secret);
    }

    const ttl = Math.min(TTL_MAX_MS, Math.max(TTL_MIN_MS, params.ttlMs ?? TTL_DEFAULT_MS));
    const refreshBefore = new Date(now + ttl).toISOString();

    db.prepare(
      `INSERT INTO dot_subscriptions (id, client_id, url, secret, kinds_json, verified_at, expires_at, created_at, event_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET secret = excluded.secret, kinds_json = excluded.kinds_json,
         verified_at = excluded.verified_at, expires_at = excluded.expires_at`,
    ).run(
      id,
      clientId,
      hook.href,
      secret,
      JSON.stringify(args.data.kinds ?? []),
      new Date(now).toISOString(),
      refreshBefore,
      new Date(now).toISOString(),
      params.name,
    );

    // There is no replay: a refresh starts from now, and the pull tool covers what was missed.
    return { id, refreshBefore, cursor: null, truncated: false };
  });

  server.server.setRequestHandler(
    z.object({
      method: z.literal("events/unsubscribe"),
      params: z.looseObject({
        name: z.string(),
        arguments: z.unknown().optional(),
        delivery: z.looseObject({ url: z.string() }),
      }),
    }),
    ({ params }) => {
      const args = KindsArgument.safeParse(params.arguments ?? {});
      const hook = allowedWebhook(params.delivery.url);

      if (args.success && hook !== undefined) {
        db.prepare(`DELETE FROM dot_subscriptions WHERE id = ? AND client_id = ?`).run(
          subscriptionId(clientId, params.name, args.data, hook.href),
          clientId,
        );
      }

      return {};
    },
  );
}

