import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import { mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import express from "express";
import type { Express, Response } from "express";

import { SESSION_COOKIE, verifySession } from "../api/session.js";
import type { NoctisDatabase } from "../db/connection.js";
import type { Kernel } from "../kernel.js";
import { MCP_PATH } from "./server.js";
import { mintMcpToken, revokeMcpTokens, verifyMcpToken } from "./tokens.js";

/**
 * OAuth 2.1 for the Dot connector: authorization code with PKCE (S256 only) and
 * dynamic client registration, on the SDK's auth router with a provider backed by the
 * database. What this file adds to the SDK is the one thing it leaves to the host: who
 * may approve. Only the owner signed in to Noctis (the same session the web app uses)
 * sees the Approve page, and the approval is bound to that session.
 */

export interface OAuthDeps {
  kernel: Kernel;
  /** The address ChatGPT reaches the core at, or nothing when it is not set up. */
  publicUrl(): string | undefined;
  /**
   * The private tailnet address the owner's session lives on. The owner's cookie is bound to
   * it, so the Approve step has to happen there, not on the public address.
   */
  tailnetUrl?(): string | undefined;
  /** The `dotConnector` setting, read when a request arrives. */
  dotEnabled(): boolean;
  /** Hosts a client may register redirect addresses on. */
  redirectHosts?: readonly string[];
}

export const DEFAULT_REDIRECT_HOSTS: readonly string[] = ["chatgpt.com", "chat.openai.com"];
export const APPROVE_PATH = "/oauth/approve";

const DOT_TOKEN_TTL_MS = 86_400_000;
const REFRESH_TTL_MS = 90 * 86_400_000;
const STEP_TTL_MS = 10 * 60_000;
const MAX_CLIENTS = 20;
const IDLE_CLIENT_MS = 3_600_000;
const MAX_FORM_BYTES = 8 * 1024;

const digest = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");
const secret = (): string => randomBytes(32).toString("base64url");
const iso = (ms: number): string => new Date(ms).toISOString();

const OAUTH_PATHS = new Set(["/authorize", "/token", "/register", "/revoke", APPROVE_PATH]);

function isOAuthPath(pathname: string): boolean {
  return OAUTH_PATHS.has(pathname) || pathname.startsWith("/.well-known/oauth-");
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c,
  );
}

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
} as const;

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>body{font:16px/1.5 system-ui,sans-serif;background:#0b0d12;color:#e8eaf0;margin:0;display:grid;place-items:center;min-height:100vh}main{max-width:30rem;padding:2rem}h1{font-size:1.3rem}button,a.button{font:inherit;padding:.6rem 1.2rem;border-radius:.5rem;border:1px solid #3a4152;background:#1b2030;color:inherit;cursor:pointer;text-decoration:none;display:inline-block}button.primary{background:#3b5bdb;border-color:#3b5bdb}form{display:flex;gap:.75rem;margin-top:1.5rem}code{background:#1b2030;padding:.1rem .3rem;border-radius:.25rem}</style></head><body><main>${body}</main></body></html>`;
}

class Provider implements OAuthServerProvider {
  constructor(
    private readonly deps: OAuthDeps,
    private readonly sessionDeps: Parameters<typeof verifySession>[0],
  ) {}

  private get db(): NoctisDatabase {
    return this.deps.kernel.db;
  }

  private now(): number {
    return this.deps.kernel.clock.now();
  }

  private allowedRedirect(uri: string): boolean {
    let url: URL;
    try {
      url = new URL(uri);
    } catch {
      return false;
    }
    const hosts = this.deps.redirectHosts ?? DEFAULT_REDIRECT_HOSTS;
    const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";

    // https only; plain http is for a loopback address a test names in `redirectHosts`.
    return (
      (url.protocol === "https:" || (url.protocol === "http:" && loopback)) &&
      hosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`)) &&
      url.hash === ""
    );
  }

  readonly clientsStore = {
    getClient: (clientId: string): OAuthClientInformationFull | undefined => {
      const row = this.db
        .prepare(`SELECT info_json FROM mcp_oauth_clients WHERE client_id = ?`)
        .get(clientId) as { info_json: string } | undefined;

      return row === undefined
        ? undefined
        : (JSON.parse(row.info_json) as OAuthClientInformationFull);
    },
    registerClient: (
      client: Omit<OAuthClientInformationFull, "client_id" | "client_id_issued_at">,
    ): OAuthClientInformationFull => {
      // Registration is open to anyone, so clients that never got a token do not hold the cap.
      const cutoff = iso(this.now() - IDLE_CLIENT_MS);
      const live = iso(this.now());
      this.db
        .prepare(
          `DELETE FROM mcp_oauth_clients
            WHERE created_at < ?
              AND client_id NOT IN (SELECT client_id FROM mcp_oauth_refresh
                                     WHERE revoked_at IS NULL AND used_at IS NULL AND expires_at > ?)
              AND client_id NOT IN (SELECT subject FROM mcp_tokens
                                     WHERE scope = 'dot' AND revoked_at IS NULL AND expires_at > ?)`,
        )
        .run(cutoff, live, live);
      this.db
        .prepare(`DELETE FROM dot_subscriptions WHERE client_id NOT IN (SELECT client_id FROM mcp_oauth_clients)`)
        .run();

      const count = (
        this.db.prepare(`SELECT COUNT(*) AS n FROM mcp_oauth_clients`).get() as { n: number }
      ).n;

      if (count >= MAX_CLIENTS) {
        throw new InvalidClientMetadataError("Too many registered clients");
      }
      if (!client.redirect_uris.every((uri) => this.allowedRedirect(uri))) {
        throw new InvalidClientMetadataError("redirect_uris must be https addresses on ChatGPT");
      }

      // Public clients only: PKCE is what proves the caller, and no secret is kept.
      const full: OAuthClientInformationFull = {
        ...client,
        token_endpoint_auth_method: "none",
        client_id: randomUUID(),
        client_id_issued_at: Math.floor(this.now() / 1000),
      };
      delete full.client_secret;
      delete full.client_secret_expires_at;

      this.db
        .prepare(
          `INSERT INTO mcp_oauth_clients (client_id, info_json, created_at) VALUES (?, ?, ?)`,
        )
        .run(full.client_id, JSON.stringify(full), iso(this.now()));

      return full;
    },
  };

  authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    const session = verifySession(this.sessionDeps, res.req.headers.cookie);
    const headers = { ...PAGE_HEADERS };
    const tailnet = this.deps.tailnetUrl?.();

    if (tailnet !== undefined && new URL(tailnet).host !== res.req.headers.host) {
      // The owner's cookie belongs to the tailnet address, so approval happens there. The
      // link is a plain navigation: that page asks for Continue, which carries the cookie.
      res
        .status(200)
        .set(headers)
        .send(
          page(
            "Approve on your Noctis address",
            `<h1>Approve this on your own Noctis address</h1><p>${escapeHtml(client.client_name ?? "An app")} wants to connect to Noctis. You approve that on your private Noctis address, from a browser on your tailnet where you are signed in to Noctis.</p><p><a class="button primary" href="${escapeHtml(`${tailnet}${res.req.originalUrl}`)}">Continue to Noctis</a></p>`,
          ),
        );
      return Promise.resolve();
    }

    if (session === undefined) {
      // The session cookie is SameSite=Strict, so it is not sent when ChatGPT sends the
      // browser here. Continue is a link on this page, so following it carries the cookie.
      res
        .status(401)
        .set(headers)
        .send(
          page(
            "Sign in to Noctis",
            `<h1>Sign in to Noctis first</h1><p>${escapeHtml(client.client_name ?? "An app")} wants to connect to Noctis. Only you can allow that, from a browser where you are signed in to Noctis.</p><p>Already signed in? Press Continue. Otherwise sign in at Noctis in this browser, then come back to this page and press Continue.</p><p><a class="button primary" href="${escapeHtml(res.req.originalUrl)}">Continue</a> <a class="button" href="/">Open Noctis</a></p>`,
          ),
        );
      return Promise.resolve();
    }

    const id = secret();
    this.db
      .prepare(
        `INSERT INTO mcp_oauth_requests
           (id, session_id, client_id, redirect_uri, code_challenge, state, resource, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        session.id,
        client.client_id,
        params.redirectUri,
        params.codeChallenge,
        params.state ?? null,
        params.resource?.href ?? null,
        iso(this.now() + STEP_TTL_MS),
      );

    const name = escapeHtml(client.client_name ?? "An app");
    const where = escapeHtml(new URL(params.redirectUri).host);

    res
      .status(200)
      .set(headers)
      .send(
        page(
          "Connect to Noctis",
          `<h1>Connect ${name} to Noctis?</h1><p>${name} will be able to read your threads, tasks, reminders and notes, save inbox notes, create reminders and start or steer sessions. In Thought Palace, it can look up unarchived, non-sensitive thoughts, save or add to writing you choose, and link a pair you ask it to connect. Scheduled tasks, edits to your notes and approvals still need you to confirm out loud. Nothing here can change settings, delete things, spend money or post as you.</p><p>It sends you back to <code>${where}</code>. You can disconnect it any time in Settings.</p><form method="post" action="${APPROVE_PATH}"><input type="hidden" name="request" value="${escapeHtml(id)}"><button class="primary" name="decision" value="approve">Approve</button><button name="decision" value="deny">Cancel</button></form>`,
        ),
      );
    return Promise.resolve();
  }

  /** The owner's answer: a one-use code on the client's redirect, or access_denied. */
  approve(
    cookie: string | undefined,
    form: URLSearchParams,
  ): { status: number; location?: string } {
    const session = verifySession(this.sessionDeps, cookie);
    if (session === undefined) return { status: 401 };

    const id = form.get("request") ?? "";
    const now = this.now();
    const row = this.db
      .prepare(
        `SELECT session_id, client_id, redirect_uri, code_challenge, state, expires_at
           FROM mcp_oauth_requests WHERE id = ?`,
      )
      .get(id) as
      | {
          session_id: string;
          client_id: string;
          redirect_uri: string;
          code_challenge: string;
          state: string | null;
          expires_at: string;
        }
      | undefined;

    // One use whatever the answer, and only by the session that was shown the page.
    if (row === undefined || row.session_id !== session.id) return { status: 400 };
    this.db.prepare(`DELETE FROM mcp_oauth_requests WHERE id = ?`).run(id);
    if (Date.parse(row.expires_at) <= now) return { status: 400 };

    const back = new URL(row.redirect_uri);
    if (form.get("decision") === "approve") {
      const code = secret();
      this.db
        .prepare(
          `INSERT INTO mcp_oauth_codes (code_hash, client_id, redirect_uri, code_challenge, expires_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(
          digest(code),
          row.client_id,
          row.redirect_uri,
          row.code_challenge,
          iso(now + STEP_TTL_MS),
        );
      back.searchParams.set("code", code);
    } else {
      back.searchParams.set("error", "access_denied");
    }
    if (row.state !== null) back.searchParams.set("state", row.state);

    return { status: 302, location: back.href };
  }

  private liveCode(client: OAuthClientInformationFull, code: string) {
    const row = this.db
      .prepare(
        `SELECT client_id, redirect_uri, code_challenge, expires_at, used_at
           FROM mcp_oauth_codes WHERE code_hash = ?`,
      )
      .get(digest(code)) as
      | {
          client_id: string;
          redirect_uri: string;
          code_challenge: string;
          expires_at: string;
          used_at: string | null;
        }
      | undefined;

    if (
      row === undefined ||
      row.client_id !== client.client_id ||
      row.used_at !== null ||
      Date.parse(row.expires_at) <= this.now()
    ) {
      throw new InvalidGrantError("Invalid or expired authorization code");
    }

    return row;
  }

  challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    return Promise.resolve(this.liveCode(client, authorizationCode).code_challenge);
  }

  private issue(clientId: string): OAuthTokens {
    const now = this.now();
    const refresh = secret();

    this.db
      .prepare(`INSERT INTO mcp_oauth_refresh (token_hash, client_id, expires_at) VALUES (?, ?, ?)`)
      .run(digest(refresh), clientId, iso(now + REFRESH_TTL_MS));

    return {
      access_token: mintMcpToken(this.db, "dot", DOT_TOKEN_TTL_MS, clientId, now),
      token_type: "bearer",
      expires_in: DOT_TOKEN_TTL_MS / 1000,
      refresh_token: refresh,
    };
  }

  exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
  ): Promise<OAuthTokens> {
    const row = this.liveCode(client, authorizationCode);

    if (redirectUri !== row.redirect_uri) {
      throw new InvalidGrantError("redirect_uri does not match the authorization request");
    }

    // Marked used before anything is issued, so two racing exchanges cannot both win.
    const used = this.db
      .prepare(`UPDATE mcp_oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL`)
      .run(iso(this.now()), digest(authorizationCode));
    if (Number(used.changes) !== 1) throw new InvalidGrantError("Invalid authorization code");

    return Promise.resolve(this.issue(client.client_id));
  }

  private revokeClient(clientId: string): void {
    const at = iso(this.now());
    this.db
      .prepare(`UPDATE mcp_oauth_refresh SET revoked_at = ? WHERE client_id = ? AND revoked_at IS NULL`)
      .run(at, clientId);
    revokeMcpTokens(this.db, "dot", clientId, this.now());
    this.db.prepare(`DELETE FROM dot_subscriptions WHERE client_id = ?`).run(clientId);
  }

  exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
  ): Promise<OAuthTokens> {
    const hash = digest(refreshToken);
    const row = this.db
      .prepare(
        `SELECT client_id, expires_at, used_at, revoked_at FROM mcp_oauth_refresh WHERE token_hash = ?`,
      )
      .get(hash) as
      | { client_id: string; expires_at: string; used_at: string | null; revoked_at: string | null }
      | undefined;

    // A refresh token comes back only from a copy that was not rotated, so the pair is
    // compromised: nothing this client holds is left standing.
    if (row !== undefined && row.client_id === client.client_id && row.used_at !== null) {
      this.revokeClient(client.client_id);
      throw new InvalidGrantError("Refresh token already used");
    }

    if (
      row === undefined ||
      row.client_id !== client.client_id ||
      row.revoked_at !== null ||
      Date.parse(row.expires_at) <= this.now()
    ) {
      throw new InvalidGrantError("Invalid or expired refresh token");
    }

    const used = this.db
      .prepare(`UPDATE mcp_oauth_refresh SET used_at = ? WHERE token_hash = ? AND used_at IS NULL`)
      .run(iso(this.now()), hash);
    if (Number(used.changes) !== 1) {
      this.revokeClient(client.client_id);
      throw new InvalidGrantError("Invalid refresh token");
    }

    return Promise.resolve(this.issue(client.client_id));
  }

  verifyAccessToken(token: string): Promise<AuthInfo> {
    const found = verifyMcpToken(this.db, token, this.now());

    if (found?.scope !== "dot") throw new InvalidTokenError("Invalid access token");

    return Promise.resolve({ token, clientId: found.subject, scopes: [] });
  }

  revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    const found = verifyMcpToken(this.db, request.token, this.now());
    if (found?.scope === "dot" && found.subject === client.client_id) {
      this.db
        .prepare(`UPDATE mcp_tokens SET revoked_at = ? WHERE token_hash = ?`)
        .run(iso(this.now()), digest(request.token));
    }
    this.db
      .prepare(`UPDATE mcp_oauth_refresh SET revoked_at = ? WHERE token_hash = ? AND client_id = ?`)
      .run(iso(this.now()), digest(request.token), client.client_id);

    return Promise.resolve();
  }
}

/** Disconnects Dot: every token, refresh token, unused code and pending approval stops working. */
export function revokeDotAccess(db: NoctisDatabase, now: number): { tokens: number } {
  db.prepare(`UPDATE mcp_oauth_refresh SET revoked_at = ? WHERE revoked_at IS NULL`).run(iso(now));
  // An approval or code from before the disconnect must not turn into a token after it.
  db.prepare(`UPDATE mcp_oauth_codes SET used_at = ? WHERE used_at IS NULL`).run(iso(now));
  db.prepare(`DELETE FROM mcp_oauth_requests`).run();
  // ChatGPT's event subscriptions go with its access.
  db.prepare(`DELETE FROM dot_subscriptions`).run();

  return { tokens: revokeMcpTokens(db, "dot", undefined, now) };
}

function reply(
  res: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, headers);
  res.end(body);
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_FORM_BYTES) return undefined;
    chunks.push(chunk);
  }

  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

export function createOAuth(deps: OAuthDeps): {
  /** True when the request was one of OAuth's, answered whatever the answer was. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
} {
  const provider = new Provider(deps, {
    db: deps.kernel.db,
    clock: deps.kernel.clock,
    ids: deps.kernel.ids,
  });
  let built: { url: string; app: Express } | undefined;

  function appFor(publicUrl: string): Express {
    if (built?.url === publicUrl) return built.app;

    const issuerUrl = new URL(publicUrl);
    const app = express();
    // The SDK's own rate limiter keys on the client address, which behind Funnel is the proxy.
    // Registration is capped by count instead, and codes and tokens are single use.
    const off = { rateLimit: false as const };

    app.use(
      mcpAuthRouter({
        provider,
        issuerUrl,
        resourceServerUrl: new URL(MCP_PATH, issuerUrl),
        resourceName: "Noctis",
        authorizationOptions: off,
        clientRegistrationOptions: off,
        revocationOptions: off,
        tokenOptions: off,
      }),
    );
    built = { url: publicUrl, app };

    return app;
  }

  return {
    async handle(req, res) {
      const url = new URL(req.url ?? "/", "http://noctis.invalid");

      if (!isOAuthPath(url.pathname)) return false;

      const publicUrl = deps.publicUrl();

      if (!deps.dotEnabled() || publicUrl === undefined) {
        reply(res, 404, JSON.stringify({ error: "not_found" }), {
          "content-type": "application/json",
        });
        return true;
      }

      if (url.pathname === APPROVE_PATH) {
        const form = req.method === "POST" ? await readForm(req) : undefined;
        const cookie = req.headers.cookie;
        const outcome =
          form === undefined
            ? { status: 400 }
            : provider.approve(
                typeof cookie === "string" && cookie.includes(SESSION_COOKIE) ? cookie : undefined,
                form,
              );

        if (outcome.location === undefined) {
          reply(
            res,
            outcome.status,
            page(
              "Not approved",
              "<h1>That approval did not go through</h1><p>Start the connection again from ChatGPT.</p>",
            ),
            PAGE_HEADERS,
          );
        } else {
          reply(res, 302, "", { location: outcome.location, "cache-control": "no-store" });
        }
        return true;
      }

      appFor(publicUrl)(req, res);
      return true;
    },
  };
}
