import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";

import { afterEach, describe, expect, it } from "vitest";

import { createSession, SESSION_COOKIE } from "../api/session.js";
import { searchSetup } from "../vault/search-fixture.js";
import { createOAuth, revokeDotAccess } from "./oauth.js";
import { verifyMcpToken } from "./tokens.js";

const REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect";
let servers: Server[] = [];
afterEach(() => {
  for (const server of servers) server.close();
  servers = [];
});

async function setup(
  options: { enabled?: boolean; configured?: boolean; tailnet?: "self" | string } = {},
) {
  const fixture = searchSetup([]);
  let base = "";
  const oauth = createOAuth({
    kernel: fixture.kernel,
    publicUrl: () => (options.configured === false ? undefined : base),
    dotEnabled: () => options.enabled ?? true,
    tailnetUrl: () => (options.tailnet === "self" ? base : options.tailnet),
    redirectHosts: ["chatgpt.com"],
  });
  const server = createServer((req, res) => {
    void oauth.handle(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(418);
        res.end();
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  base = `http://127.0.0.1:${String(typeof address === "object" && address !== null ? address.port : 0)}`;

  const session = () =>
    `${SESSION_COOKIE}=${
      createSession(
        { db: fixture.kernel.db, clock: fixture.kernel.clock, ids: fixture.kernel.ids },
        1,
      ).cookieValue
    }`;
  const register = (redirect = REDIRECT, extra: object = {}) =>
    fetch(`${base}/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        redirect_uris: [redirect],
        client_name: "ChatGPT",
        token_endpoint_auth_method: "none",
        ...extra,
      }),
    });
  const pkce = () => {
    const verifier = randomBytes(32).toString("base64url");
    return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
  };
  const authorizeUrl = (clientId: string, challenge: string, redirect = REDIRECT) =>
    `${base}/authorize?${new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirect,
      code_challenge: challenge,
      code_challenge_method: "S256",
      state: "st4te",
    }).toString()}`;
  const token = (body: Record<string, string>) =>
    fetch(`${base}/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });
  const approve = (cookie: string, request: string, decision = "approve") =>
    fetch(`${base}/oauth/approve`, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...(cookie === "" ? {} : { cookie }),
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ request, decision }).toString(),
    });
  /** Registers, authorizes as the signed-in owner, approves, and returns what happened. */
  const approved = async (decision = "approve") => {
    const client = (await (await register()).json()) as { client_id: string };
    const { verifier, challenge } = pkce();
    const cookie = session();
    const page = await fetch(authorizeUrl(client.client_id, challenge), { headers: { cookie } });
    const html = await page.text();
    const request = /name="request" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const done = await approve(cookie, request, decision);
    return { client, verifier, challenge, cookie, request, page, html, done };
  };
  const requestFrom = async (cookie: string) => {
    const client = (await (await register()).json()) as { client_id: string };
    const page = await fetch(authorizeUrl(client.client_id, pkce().challenge), {
      headers: { cookie },
    });
    return /name="request" value="([^"]+)"/.exec(await page.text())?.[1] ?? "";
  };
  return {
    ...fixture,
    base,
    register,
    token,
    session,
    authorizeUrl,
    pkce,
    approve,
    approved,
    requestFrom,
  };
}

const grant = (
  t: Awaited<ReturnType<typeof setup>>,
  flow: Awaited<ReturnType<typeof t.approved>>,
) => {
  const code = new URL(flow.done.headers.get("location") ?? "").searchParams.get("code") ?? "";
  return {
    code,
    exchange: (verifier = flow.verifier) =>
      t.token({
        grant_type: "authorization_code",
        client_id: flow.client.client_id,
        code,
        code_verifier: verifier,
        redirect_uri: REDIRECT,
      }),
  };
};

describe("the Dot connector OAuth", () => {
  it("answers 404 on every route while the connector is off or has no public address", async () => {
    for (const options of [{ enabled: false }, { configured: false }]) {
      const t = await setup(options);
      for (const [method, path] of [
        ["POST", "/register"],
        ["GET", "/authorize"],
        ["POST", "/token"],
        ["POST", "/revoke"],
        ["POST", "/oauth/approve"],
        ["GET", "/.well-known/oauth-authorization-server"],
        ["GET", "/.well-known/oauth-protected-resource/mcp"],
      ] as const) {
        expect((await fetch(`${t.base}${path}`, { method })).status, path).toBe(404);
      }
    }
  });

  it("registers a public client with a ChatGPT redirect, and refuses any other redirect", async () => {
    const t = await setup();
    const ok = await t.register(REDIRECT, { token_endpoint_auth_method: "client_secret_post" });
    expect(ok.status).toBe(201);
    const client = (await ok.json()) as Record<string, unknown>;
    expect(client.token_endpoint_auth_method).toBe("none");
    expect(client.client_secret).toBeUndefined();
    expect((await t.register("https://evil.example/cb")).status).toBe(400);
    expect((await t.register("http://chatgpt.com/cb")).status).toBe(400);
  });

  it("advertises its metadata and requires PKCE S256", async () => {
    const t = await setup();
    const meta = (await (
      await fetch(`${t.base}/.well-known/oauth-authorization-server`)
    ).json()) as Record<string, unknown>;
    expect(meta.code_challenge_methods_supported).toEqual(["S256"]);
    expect(meta.registration_endpoint).toBe(`${t.base}/register`);
    const resource = await fetch(`${t.base}/.well-known/oauth-protected-resource/mcp`);
    expect(((await resource.json()) as { resource: string }).resource).toBe(`${t.base}/mcp`);
  });

  it("shows no Approve page to someone who is not signed in to Noctis", async () => {
    const t = await setup();
    const client = (await (await t.register()).json()) as { client_id: string };
    const page = await fetch(t.authorizeUrl(client.client_id, t.pkce().challenge));
    // "no-referrer" makes the browser send `Origin: null` with the Approve form,
    // which the origin gate refuses; same-origin still hides it from other sites.
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    const html = await page.text();
    expect(html).not.toContain('name="request"');
    expect(html).toContain("Sign in");
    expect(t.kernel.db.prepare(`SELECT COUNT(*) AS n FROM mcp_oauth_requests`).get()).toEqual({
      n: 0,
    });
  });

  it("refuses an authorize request with an unregistered redirect or without PKCE", async () => {
    const t = await setup();
    const client = (await (await t.register()).json()) as { client_id: string };
    const cookie = t.session();
    const { challenge } = t.pkce();
    const wrong = await fetch(
      t.authorizeUrl(client.client_id, challenge, "https://chatgpt.com/other"),
      { headers: { cookie } },
    );
    expect(wrong.status).toBe(400);
    const plain = await fetch(
      t.authorizeUrl(client.client_id, challenge).replace("S256", "plain"),
      {
        headers: { cookie },
        redirect: "manual",
      },
    );
    expect(await plain.text()).not.toContain('name="request"');
    const none = await fetch(
      `${t.base}/authorize?client_id=${client.client_id}&redirect_uri=${encodeURIComponent(REDIRECT)}&response_type=code`,
      { headers: { cookie }, redirect: "manual" },
    );
    expect(await none.text()).not.toContain('name="request"');
  });

  it("runs the whole flow: approve, code, token with the verifier, refresh once", async () => {
    const t = await setup();
    const flow = await t.approved();
    expect(flow.html).toContain("ChatGPT");
    expect(flow.done.status).toBe(302);
    const back = new URL(flow.done.headers.get("location") ?? "");
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("st4te");
    const { code, exchange } = grant(t, flow);

    expect((await exchange(t.pkce().verifier)).status).toBe(400);

    const issued = await exchange();
    expect(issued.status).toBe(200);
    const tokens = (await issued.json()) as { access_token: string; refresh_token: string };
    expect(verifyMcpToken(t.kernel.db, tokens.access_token, t.kernel.clock.now())).toEqual({
      scope: "dot",
      subject: flow.client.client_id,
    });
    const stored = JSON.stringify(t.kernel.db.prepare(`SELECT * FROM mcp_oauth_codes`).all());
    expect(stored).not.toContain(code);
    expect(
      JSON.stringify(t.kernel.db.prepare(`SELECT * FROM mcp_oauth_refresh`).all()),
    ).not.toContain(tokens.refresh_token);

    // A code is good once.
    expect((await exchange()).status).toBe(400);

    const refresh = (refreshToken: string) =>
      t.token({
        grant_type: "refresh_token",
        client_id: flow.client.client_id,
        refresh_token: refreshToken,
      });
    const refreshed = await refresh(tokens.refresh_token);
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string; refresh_token: string };
    expect(next.refresh_token).not.toBe(tokens.refresh_token);
    expect(verifyMcpToken(t.kernel.db, next.access_token, t.kernel.clock.now())?.scope).toBe("dot");
    expect((await refresh(tokens.refresh_token)).status).toBe(400);
  });

  it("refuses an approval from another session, a replay, and a lapsed request", async () => {
    const t = await setup();
    const flow = await t.approved();
    // The request was used up by the approval.
    expect((await t.approve(flow.cookie, flow.request)).status).toBe(400);

    const request = await t.requestFrom(flow.cookie);
    expect((await t.approve(t.session(), request)).status).toBe(400);
    expect((await t.approve("", request)).status).toBe(401);

    t.kernel.db
      .prepare(`UPDATE mcp_oauth_requests SET expires_at = '2000-01-01T00:00:00.000Z'`)
      .run();
    expect((await t.approve(flow.cookie, request)).status).toBe(400);
  });

  it("sends access_denied back when the owner declines", async () => {
    const t = await setup();
    const flow = await t.approved("deny");
    const back = new URL(flow.done.headers.get("location") ?? "");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.get("code")).toBeNull();
  });

  it("revokes a token on request", async () => {
    const t = await setup();
    const flow = await t.approved();
    const tokens = (await (await grant(t, flow).exchange()).json()) as { access_token: string };
    const revoked = await fetch(`${t.base}/revoke`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: flow.client.client_id,
        token: tokens.access_token,
      }).toString(),
    });
    expect(revoked.status).toBe(200);
    expect(verifyMcpToken(t.kernel.db, tokens.access_token, t.kernel.clock.now())).toBeUndefined();
  });

  it("prunes idle clients older than an hour before it counts the cap", async () => {
    const t = await setup();
    for (let i = 0; i < 20; i += 1) expect((await t.register()).status).toBe(201);
    expect((await t.register()).status).toBe(400);

    const old = new Date(t.kernel.clock.now() - 2 * 3_600_000).toISOString();
    t.kernel.db.prepare(`UPDATE mcp_oauth_clients SET created_at = ?`).run(old);
    const keep = (t.kernel.db.prepare(`SELECT client_id FROM mcp_oauth_clients`).get() as {
      client_id: string;
    }).client_id;
    t.kernel.db
      .prepare(`INSERT INTO mcp_oauth_refresh (token_hash, client_id, expires_at) VALUES ('h', ?, ?)`)
      .run(keep, new Date(t.kernel.clock.now() + 3_600_000).toISOString());

    expect((await t.register()).status).toBe(201);
    const left = t.kernel.db.prepare(`SELECT client_id FROM mcp_oauth_clients`).all();
    expect(left).toHaveLength(2);
    expect(left).toContainEqual({ client_id: keep });
  });

  it("sends the owner from the public address to the tailnet address to approve", async () => {
    const t = await setup({ tailnet: "https://noctis.tailnet.example" });
    const client = (await (await t.register()).json()) as { client_id: string };
    const url = t.authorizeUrl(client.client_id, t.pkce().challenge);
    const html = await (await fetch(url, { headers: { cookie: t.session() } })).text();
    const path = url.slice(t.base.length);

    expect(html).not.toContain('name="request"');
    expect(html).toContain(`href="https://noctis.tailnet.example${path.replaceAll("&", "&amp;")}"`);
    expect(t.kernel.db.prepare(`SELECT COUNT(*) AS n FROM mcp_oauth_requests`).get()).toEqual({
      n: 0,
    });
  });

  it("shows the Approve page on the tailnet address itself", async () => {
    const t = await setup({ tailnet: "self" });
    const flow = await t.approved();
    expect(flow.done.status).toBe(302);
  });

  it("disconnecting voids unused codes and pending approvals", async () => {
    const t = await setup();
    const flow = await t.approved();
    await t.requestFrom(flow.cookie);
    const { exchange } = grant(t, flow);

    revokeDotAccess(t.kernel.db, t.kernel.clock.now());

    expect(t.kernel.db.prepare(`SELECT COUNT(*) AS n FROM mcp_oauth_requests`).get()).toEqual({
      n: 0,
    });
    expect((await exchange()).status).toBe(400);
  });

  it("needs redirect_uri at the token exchange, and lasts a day per access token", async () => {
    const t = await setup();
    const flow = await t.approved();
    const code = grant(t, flow).code;
    const exchange = (extra: Record<string, string>) =>
      t.token({
        grant_type: "authorization_code",
        client_id: flow.client.client_id,
        code,
        code_verifier: flow.verifier,
        ...extra,
      });

    expect((await exchange({})).status).toBe(400);
    const issued = await exchange({ redirect_uri: REDIRECT });
    expect(((await issued.json()) as { expires_in: number }).expires_in).toBe(86_400);
  });

  it("revokes everything a client holds when a used refresh token comes back", async () => {
    const t = await setup();
    const flow = await t.approved();
    const first = (await (await grant(t, flow).exchange()).json()) as { refresh_token: string };
    const refresh = (refreshToken: string) =>
      t.token({
        grant_type: "refresh_token",
        client_id: flow.client.client_id,
        refresh_token: refreshToken,
      });
    const next = (await (await refresh(first.refresh_token)).json()) as {
      access_token: string;
      refresh_token: string;
    };

    expect((await refresh(first.refresh_token)).status).toBe(400);
    expect(verifyMcpToken(t.kernel.db, next.access_token, t.kernel.clock.now())).toBeUndefined();
    expect((await refresh(next.refresh_token)).status).toBe(400);
  });

  it("removes the client's event subscriptions when a used refresh token comes back", async () => {
    const t = await setup();
    const flow = await t.approved();
    const first = (await (await grant(t, flow).exchange()).json()) as { refresh_token: string };
    const refresh = () =>
      t.token({
        grant_type: "refresh_token",
        client_id: flow.client.client_id,
        refresh_token: first.refresh_token,
      });
    const add = (id: string, clientId: string) =>
      t.kernel.db
        .prepare(
          `INSERT INTO dot_subscriptions (id, client_id, url, secret, kinds_json, verified_at, expires_at, created_at)
           VALUES (?, ?, 'https://api.openai.com/x', 's', '[]', '2026-12-09T00:00:00.000Z', '2099-01-01T00:00:00.000Z', '2026-12-09T00:00:00.000Z')`,
        )
        .run(id, clientId);
    add("mine", flow.client.client_id);
    add("other", "someone-else");

    expect((await refresh()).status).toBe(200);
    expect((await refresh()).status).toBe(400);
    const left = t.kernel.db.prepare(`SELECT id FROM dot_subscriptions`).all();
    expect(left).toEqual([{ id: "other" }]);
  });
});
