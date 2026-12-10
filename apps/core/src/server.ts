import { createHealthService, type HealthService } from "./health/service.js";
import { createDexcomService } from "./health/dexcom-service.js";
import { fetchLatestReading } from "./health/dexcom.js";
import {
  createServer,
  STATUS_CODES,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { fileURLToPath } from "node:url";

import type { Clock } from "@noctis/domain";
import { createIdFactory, systemClock } from "@noctis/domain";
import webpush from "web-push";

import type { ApiDeps } from "./api/http.js";
import { loadBusiness } from "./business/config.js";
import { registerDotBusiness } from "./mcp/dot-business.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { handleRequest, isScreenUpload } from "./api/http.js";
import { attachClientSocket, refuseUpgrade } from "./api/ws.js";
import type { CoreConfig } from "./config/server.js";
import type { ConversationService } from "./conversation/service.js";
import { createConversationService } from "./conversation/service.js";
import type { NoctisDatabase } from "./db/connection.js";
import { openDatabase } from "./db/connection.js";
import { migrate } from "./db/migrate.js";
import { createEventBroker } from "./events/broker.js";
import type { LiveBroker } from "./events/live.js";
import { createLiveBroker } from "./events/live.js";
import type { Dispatcher } from "./nodes/dispatch.js";
import { createDispatcher } from "./nodes/dispatch.js";
import { createFileGateway } from "./files/gateway.js";
import { createLightsGateway } from "./lights/gateway.js";
import { createScreenGateway } from "./screen/gateway.js";
import type { RuntimeFrameHub } from "./nodes/runtime-frames.js";
import { createRuntimeFrameHub } from "./nodes/runtime-frames.js";
import { attachNodeSocket } from "./nodes/ws.js";
import { proposeSurfacesFromEvents } from "./objectives/proposed-surfaces.js";
import type { CommandContext, Kernel } from "./kernel.js";
import type { Logger } from "./logging.js";
import { createLogger } from "./logging.js";
import type { SendPush, VapidKeys } from "./notify/push.js";
import { ownerSetting, onSettingChange, readSetting } from "./config/settings.js";
import { createDailyTimer } from "./notify/daily.js";
import { briefNow, settleBrief } from "./vault/brief.js";
import { enrichNow, settleEnrichment } from "./vault/enrich.js";
import { promoteNow } from "./vault/promoter.js";
import { digestLine, readDigest } from "./notify/digest.js";
import { createNotifier } from "./notify/push.js";
import { createMemoryTokens } from "./mcp/agent.js";
import { registerDotTools } from "./mcp/dot-tools.js";
import { createPusher } from "./mcp/events.js";
import { recordFeed } from "./mcp/feed.js";
import type { DotDeps } from "./mcp/dot-tools.js";
import { createOAuth } from "./mcp/oauth.js";
import type { McpDeps } from "./mcp/server.js";
import { catalogue } from "./conversation/models.js";
import { listRuntimeRoots } from "./nodes/registry.js";
import { resolveVaultRoot } from "./vault/root.js";
import { createProductivityScheduler, type ProductivityScheduler } from "./productivity/tasks.js";

/**
 * Resolves the same directory whether this module is running from `src` under
 * vitest or from `dist` after a build, because `migrations/` sits beside both.
 */
export const MIGRATIONS_DIRECTORY = fileURLToPath(new URL("../migrations/", import.meta.url));

export interface StartCoreOptions {
  config: CoreConfig;
  clock?: Clock;
  logger?: Logger;
  migrationsDirectory?: string;
  /** Overridden by tests that would rather call `dispatcher.pass()` themselves. */
  dispatchIntervalMs?: number;
  productivityIntervalMs?: number;
  /**
   * Where the Vault environment is read from. Defaults to the real process
   * environment; a test passes its own so it can never pick up a developer's
   * `NOCTIS_VAULT_ROOT` and index real notes.
   */
  env?: Readonly<Record<string, string | undefined>>;
}

export interface RunningCore {
  address: string;
  port: number;
  kernel: Kernel;
  schemaVersion: number;
  /** Exposed so a test can drive a sweep instead of waiting for the interval. */
  dispatcher: Dispatcher;
  /** Where stream, delta and ask frames from nodes fan out. */
  runtimeFrames: RuntimeFrameHub;
  /** Token deltas on their way to clients. Ephemeral. */
  live: LiveBroker;
  conversation: ConversationService;
  productivity: ProductivityScheduler;
  health: HealthService;
  close: () => Promise<void>;
}

/**
 * The one place `web-push` is called, and the one place the VAPID private key
 * is handed to anything.
 *
 * It returns a status code rather than throwing one: `web-push` rejects with a
 * `WebPushError` carrying `statusCode` for every answer the push service gave,
 * which is a delivery *result*, not a failure of ours. Anything without a
 * status code is a real transport failure and stays a rejection, so the
 * notifier keeps the subscription instead of pruning a phone over a flaky
 * network.
 */
function webPushSender(vapid: VapidKeys): SendPush {
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

  return async (subscription, payload) => {
    try {
      const result = await webpush.sendNotification(
        {
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        },
        payload,
      );

      return { statusCode: result.statusCode };
    } catch (error) {
      const status: unknown = (error as { statusCode?: unknown }).statusCode;

      if (typeof status === "number") {
        return { statusCode: status };
      }

      throw error;
    }
  };
}

/** The configured public address without a trailing slash, or nothing if it is not a URL. */
function publicUrlFrom(raw: string | undefined): string | undefined {
  try {
    return raw === undefined || raw.trim() === "" ? undefined : new URL(raw.trim()).origin;
  } catch {
    return undefined;
  }
}

function currentSchemaVersion(db: NoctisDatabase): number {
  const row = db
    .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations")
    .get() as { version: number };

  return row.version;
}

export async function startCore(options: StartCoreOptions): Promise<RunningCore> {
  const { config } = options;
  const clock = options.clock ?? systemClock;
  const db = openDatabase(config.databasePath);

  try {
    migrate(db, { directory: options.migrationsDirectory ?? MIGRATIONS_DIRECTORY, clock });
  } catch (error) {
    db.close();
    throw error;
  }

  // After the migration, so the setting can be read: the owner's level when
  // they set one on the Settings page, the start-up level otherwise.
  const logger =
    options.logger ??
    createLogger({
      levelOf: () => ownerSetting(db, "logLevel") ?? config.logLevel,
      clock,
      base: { component: "core" },
    });

  const kernel: Kernel = {
    db,
    clock,
    ids: createIdFactory(clock),
    broker: createEventBroker({
      onListenerError: (error) => {
        logger.log("error", "event listener threw", {
          reason: error instanceof Error ? error.message : "unknown",
        });
      },
    }),
    logger,
  };

  const memoryTokens = createMemoryTokens(db);
  const dispatcher = createDispatcher({
    kernel,
    prepare: (job, payload) => memoryTokens.prepare(clock.now(), job, payload),
    ...(options.dispatchIntervalMs === undefined ? {} : { intervalMs: options.dispatchIntervalMs }),
  });

  // Resolved once at startup and refused loudly: a core that would have indexed
  // a live Vault must not get as far as listening.
  const env = options.env ?? process.env;
  const vaultRoot = resolveVaultRoot(env);

  if (vaultRoot !== undefined) {
    logger.log("info", "vault root resolved", { live: vaultRoot.live });
  }
  // Like the Vault root: a business.json that is there but wrong stops the core.
  const business = loadBusiness(env);

  const runtimeFrames = createRuntimeFrameHub((error) => {
    logger.log("error", "runtime frame subscriber threw", {
      reason: error instanceof Error ? error.message : "unknown",
    });
  });
  const live = createLiveBroker((error) => {
    logger.log("error", "live listener threw", {
      reason: error instanceof Error ? error.message : "unknown",
    });
  });
  const conversation = createConversationService({
    kernel,
    ...(business === undefined ? {} : { business }),
    tasksEnabled: config.tasksEnabled === true,
    dispatcher,
    live,
    runtimeFrames,
    ...(vaultRoot === undefined ? {} : { vaultRoot }),
    get vaultEnv() {
      return {
        ...env,
        NOCTIS_VAULT_ALLOW_WRITES: readSetting(db, env, "vaultWrites") ? "true" : "",
      };
    },
  });

  const files = createFileGateway({ kernel, dispatcher });
  const screen = createScreenGateway({ kernel, dispatcher });
  const lights = createLightsGateway({ kernel, dispatcher });

  const notifier = createNotifier({
    db,
    clock,
    ids: kernel.ids,
    vapid: config.vapid,
    // A core with no keys never sends, so it never needs a sender. Building one
    // anyway would call `setVapidDetails` with nothing to set.
    send:
      config.vapid === undefined
        ? () => Promise.resolve({ statusCode: 0 })
        : webPushSender(config.vapid),
    logger,
  });

  // Task 2.7: the core proposes the Surfaces an Objective is made of and the
  // ones a pending decision needs, rather than whichever page happened to be
  // open when it was activated.
  proposeSurfacesFromEvents({ kernel, ...(vaultRoot === undefined ? {} : { vaultRoot }) });

  // After the commit, never inside it: `kernel.broker` publishes only committed
  // events, so a push can never describe state a rollback erased.
  kernel.broker.subscribe((events) => {
    void notifier.notify(events).catch((error: unknown) => {
      logger.log("warn", "push delivery failed", {
        reason: error instanceof Error ? error.message : "unknown",
      });
    });
  });

  // Search enrichment: off unless the owner turns it on. A turn's reply is applied once it
  // completes, and a batch that wrote something is followed by the next until none is left.
  const upkeepContext = (): CommandContext => ({
    correlationId: kernel.ids.nextId(),
    actorType: "system",
    actorId: "vault-upkeep",
  });
  const enrichDeps = {
    kernel,
    conversations: conversation,
    root: vaultRoot,
    enabled: () => readSetting(db, env, "vaultEnrich"),
  };
  const briefDeps = {
    kernel,
    conversations: conversation,
    root: vaultRoot,
    get env() {
      return {
        ...env,
        NOCTIS_VAULT_ALLOW_WRITES: readSetting(db, env, "vaultWrites") ? "true" : "",
      };
    },
    enabled: () => readSetting(db, env, "vaultBrief"),
  };
  kernel.broker.subscribe((events) => {
    for (const event of events) {
      if (event.type !== "identity.turn_completed.v1") continue;
      const { turnId } = event.payload as { turnId: string };
      if (settleBrief(briefDeps, turnId).written) {
        logger.log("info", "vault memory brief written", {});
      }
      if (settleEnrichment(db, turnId) > 0) {
        enrichNow(enrichDeps, upkeepContext(), `enrich-after-${turnId}`);
      }
    }
  });

  // The daily digest: off unless the owner sets a time on the Settings page
  // (or NOCTIS_DIGEST_AT at start-up). It goes only to the owner's own phones.
  const digestTimer = createDailyTimer({
    clock,
    logger: logger.child({ job: "digest" }),
    at: () => readSetting(db, env, "digestAt"),
    run: () => {
      const to = clock.now();
      const digest = readDigest(
        db,
        new Date(to - 24 * 3_600_000).toISOString(),
        new Date(to).toISOString(),
      );

      void notifier
        .send({ title: "Today with Noctis", body: digestLine(digest), url: "/", tag: "digest" })
        .catch((error: unknown) => {
          logger.log("warn", "digest delivery failed", {
            reason: error instanceof Error ? error.message : "unknown",
          });
        });
    },
  });
  // The Vault promoter: off unless the owner sets "File the inbox nightly".
  // One run a day per set time; a restart the same day cannot run it twice.
  const promoterTimer = createDailyTimer({
    clock,
    logger: logger.child({ job: "vault promoter" }),
    at: () => readSetting(db, env, "promoterAt"),
    run: () => {
      // One run per day per set time: moving the time re-runs it, a restart does not.
      const day = `${new Date(clock.now()).toISOString().slice(0, 10)}-${readSetting(db, env, "promoterAt") ?? ""}`;
      const outcome = promoteNow(
        {
          kernel,
          conversations: conversation,
          root: vaultRoot,
          ...(business === undefined
            ? {}
            : {
                businessTag: business.config.vaultTag,
                registerDotBusiness: (server: McpServer, subject: string) =>
                  registerDotBusiness(
                    server,
                    { kernel, business, conversations: conversation },
                    subject,
                  ),
              }),
        },
        { correlationId: kernel.ids.nextId(), actorType: "system", actorId: "promoter" },
        `promoter-${day}`,
      );
      logger.log(outcome.ok ? "info" : "warn", "vault promoter run", {
        ...(outcome.ok ? outcome.value : { conflict: outcome.conflict.kind }),
      });
      const enriched = enrichNow(enrichDeps, upkeepContext(), `enrich-${day}`);
      if (enriched.ok && enriched.value.notes > 0) {
        logger.log("info", "vault enrichment run", enriched.value);
      }
      const brief = briefNow(briefDeps, upkeepContext(), `brief-${day}`);
      if (brief.ok && brief.value.started) {
        logger.log("info", "vault memory brief run", {});
      }
    },
  });
  const stopFollowingSettings = onSettingChange((key) => {
    if (key === "digestAt") {
      digestTimer.restart();
    }
    if (key === "promoterAt") {
      promoterTimer.restart();
    }
  });

  digestTimer.start();
  promoterTimer.start();

  const taskExecution = { conversation, dispatcher, enabled: config.tasksEnabled === true };
  const productivity = createProductivityScheduler(kernel, taskExecution, { recover: true });
  const dotHealthEnabled = () => env.NOCTIS_DOT_HEALTH_READ === "true";
  const health = createHealthService({
    kernel,
    dispatcher,
    notifier,
    weeklyAt: () => readSetting(db, env, "healthRunAt"),
    retainComparison: dotHealthEnabled,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  const dexcom = createDexcomService({
    db,
    databasePath: config.databasePath,
    clock,
    fetchLatestReading: (credentials) => fetchLatestReading(fetch, credentials),
  });
  const sweepProductivity = (): void => {
    try {
      productivity.pass();
      conversation.resumeAfterLimit();
      health.pass();
      dexcom.pass();
    } catch (error) {
      logger.log("error", "productivity sweep failed", {
        reason: error instanceof Error ? error.message : "unknown",
      });
    }
  };
  sweepProductivity();
  const productivityTimer = setInterval(sweepProductivity, options.productivityIntervalMs ?? 1000);
  productivityTimer.unref();

  // Where ChatGPT reaches the core. Set by the owner when they publish the address; without
  // it the OAuth routes stay 404 whatever the setting says.
  const publicUrl = publicUrlFrom(env.NOCTIS_PUBLIC_URL);
  const dotEnabled = (): boolean => readSetting(db, env, "dotConnector");
  const dotEvents = { kernel, pushKinds: () => readSetting(db, env, "dotPushKinds") };
  const dotPusher = createPusher(dotEvents);
  const dotDeps: DotDeps = {
    kernel,
    events: { deps: dotEvents, pusher: dotPusher },
    lights,
    health: {
      enabled: dotHealthEnabled,
      glucose: () => dexcom.live(),
      report: () => health.status(),
    },
    conversations: conversation,
    vaultRoot,
    vaultEnv: () => ({
      ...env,
      NOCTIS_VAULT_ALLOW_WRITES: readSetting(db, env, "vaultWrites") ? "true" : "",
    }),
    isConnected: (nodeId) => dispatcher.isConnected(nodeId),
    folders: () => listRuntimeRoots(db, (nodeId) => dispatcher.isConnected(nodeId), clock.now()),
    models: () => catalogue(db, (nodeId) => dispatcher.isConnected(nodeId)),
  };
  // The Dot feed: written from committed events, only while the connector is on, and the
  // items that are new are pushed to ChatGPT's subscriptions.
  kernel.broker.subscribe((events) => {
    if (dotEnabled()) dotPusher.push(recordFeed(db, events, clock.now()));
  });
  const mcp: McpDeps = {
    kernel,
    ...(vaultRoot === undefined ? {} : { vaultRoot }),
    ...(publicUrl === undefined ? {} : { publicUrl }),
    dotEnabled,
    registerDotTools: (server, subject) => registerDotTools(server, dotDeps, subject),
    ...(business === undefined ? {} : { businessTag: business.config.vaultTag }),
  };
  const oauth = createOAuth({
    kernel,
    publicUrl: () => publicUrl,
    tailnetUrl: () => publicUrlFrom(env.NOCTIS_TAILNET_URL),
    dotEnabled,
    ...(env.NOCTIS_DOT_REDIRECT_HOSTS === undefined
      ? {}
      : {
          redirectHosts: env.NOCTIS_DOT_REDIRECT_HOSTS.split(",")
            .map((host) => host.trim())
            .filter((host) => host !== ""),
        }),
  });
  const deps: ApiDeps = {
    kernel,
    mcp,
    oauth,
    config,
    schemaVersion: currentSchemaVersion(db),
    startedAt: clock.now(),
    dispatcher,
    conversation,
    files,
    lights,
    screen,
    live,
    notifier,
    taskExecution,
    health,
    dexcom,
    ...(vaultRoot === undefined ? {} : { vaultRoot }),
    ...(business === undefined ? {} : { business }),
    // Read on every use, so turning Vault writes off on the Settings page
    // refuses the very next write.
    get vaultEnv() {
      return {
        ...env,
        NOCTIS_VAULT_ALLOW_WRITES: readSetting(db, env, "vaultWrites") ? "true" : "",
      };
    },
    env,
  };

  const requests = new WeakMap<Duplex, { req: IncomingMessage; res: ServerResponse }>();
  // The 5-minute default would cut a 250 MB video upload from a phone's uplink.
  const server: Server = createServer({ requestTimeout: 30 * 60_000 }, (req, res) => {
    const socket = req.socket;
    requests.set(socket, { req, res });
    res.once("close", () => {
      if (requests.get(socket)?.res === res) requests.delete(socket);
    });
    void handleRequest(deps, req, res);
  });

  // A mirror has no final byte; the other requests still have a deadline.
  server.on("clientError", (error: NodeJS.ErrnoException, socket: Duplex) => {
    const active = requests.get(socket);

    if (
      error.code === "ERR_HTTP_REQUEST_TIMEOUT" &&
      active !== undefined &&
      isScreenUpload(active.req)
    ) {
      return;
    }

    if (socket.writable && (active === undefined || !active.res.headersSent)) {
      const status =
        error.code === "ERR_HTTP_REQUEST_TIMEOUT"
          ? 408
          : error.code === "HPE_HEADER_OVERFLOW"
            ? 431
            : error.code === "HPE_CHUNK_EXTENSIONS_OVERFLOW"
              ? 413
              : 400;
      // Destroying straight after a write can drop the status before it leaves.
      socket.end(
        `HTTP/1.1 ${String(status)} ${STATUS_CODES[status] ?? "Bad Request"}\r\nConnection: close\r\n\r\n`,
        () => socket.destroy(error),
      );
      return;
    }

    socket.destroy(error);
  });

  const clients = attachClientSocket(deps);
  const nodes = attachNodeSocket({ kernel, config, dispatcher, runtime: runtimeFrames });

  // One listener, offering the request to each realm in turn. Two listeners each
  // writing their own 404 would race to answer the other realm's paths.
  server.on("upgrade", (req, socket, head) => {
    if (clients.tryUpgrade(req, socket, head) || nodes.tryUpgrade(req, socket, head)) {
      return;
    }

    refuseUpgrade(socket, 404, "Not Found");
  });

  dispatcher.start();

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.bindAddress, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const listening = server.address();

  if (listening === null || typeof listening === "string") {
    throw new Error("Core server did not bind a TCP port");
  }

  logger.log("info", "core listening", {
    address: listening.address,
    port: listening.port,
    schemaVersion: deps.schemaVersion,
  });

  return {
    address: listening.address,
    port: listening.port,
    kernel,
    schemaVersion: deps.schemaVersion,
    dispatcher,
    runtimeFrames,
    live,
    conversation,
    productivity,
    health,
    async close() {
      digestTimer.stop();
      promoterTimer.stop();
      stopFollowingSettings();
      clearInterval(productivityTimer);
      productivity.close();
      health.close();
      conversation.close();
      files.close();
      lights.close();
      screen.close();
      dispatcher.stop();

      for (const realm of [clients, nodes]) {
        for (const socket of realm.sockets.clients) {
          socket.terminate();
        }

        realm.sockets.close();
      }

      server.closeAllConnections();

      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        });
      });

      db.close();
    },
  };
}
