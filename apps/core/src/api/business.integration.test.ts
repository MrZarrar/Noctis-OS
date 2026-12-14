import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
  for (const path of ["jobs", "jobs/missing", "customers", "tradespeople", "books", "books.csv"]) {
    expect((await fetch(`${base}/business/${path}`, { headers: owner })).status).toBe(404);
  }
  expect(
    (await fetch(`${base}/commands/business.job.create`, { method: "POST", headers: owner }))
      .status,
  ).toBe(404);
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
    roles: [],
    folders: [],
  });

  expect((await fetch(`${base}/business/logo`)).status).toBe(401);
  const logo = await fetch(`${base}/business/logo`, { headers: owner });
  expect(logo.status).toBe(200);
  expect(logo.headers.get("content-type")).toBe("image/svg+xml");
});

it("serves only validated models for the current cast to the owner", async () => {
  directory = mkdtempSync(join(tmpdir(), "noctis-business-api-"));
  writeFileSync(join(directory, "logo.svg"), "<svg/>");
  const parts = [["orb", "#abcdef", 0, 1, 0, 1, 1, 1, 0, 0, 0]];
  const figure = { name: "Example Hero", parts };
  writeFileSync(
    join(directory, "office.json"),
    JSON.stringify({
      manager: figure,
      unknown: figure,
      support: { ...figure, name: "Former Hero" },
      sales: { ...figure, parts: [["script", "url"]] },
    }),
  );
  writeFileSync(
    join(directory, "business.json"),
    JSON.stringify({
      name: "Example Joinery",
      vaultTag: "example-joinery",
      brand: { colors, logo: "logo.svg" },
      roles: ["manager", "support", "sales"].map((id) => ({
        id,
        name: id,
        summary: "Plans",
        model: "m",
        runner: "jarvis",
        character: { name: "Example Hero", from: "Example Film" },
      })),
    }),
  );
  const base = await start({ NOCTIS_BUSINESS_DIR: directory });
  const url = base + "/business/office";
  expect((await fetch(url)).status).toBe(401);
  expect(await (await fetch(url, { headers: owner })).json()).toEqual({ manager: parts });
});

it("takes an enquiry through payment and exports the resulting ledger", async () => {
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
  const send = (name: string, body: object) =>
    fetch(`${base}/commands/business.${name}`, {
      method: "POST",
      headers: { ...owner, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const made = await send("customer.create", { idempotencyKey: "customer", name: "Sam Example" });
  expect(made.status).toBe(200);
  const { id: customerId } = (await made.json()) as { id: string };
  const enquiry = {
    idempotencyKey: "enquiry",
    customerId,
    title: "Oak door",
    trade: "Joinery",
    source: "phone",
    invoice: { number: "1", amount: 25000, issuedAt: "2026-12-01" },
  };
  const job = await send("job.create", enquiry);
  expect(job.status).toBe(200);
  const { id } = (await job.json()) as { id: string };
  expect(await (await send("job.create", enquiry)).json()).toMatchObject({ id });
  expect(
    (
      await send("job.move", {
        idempotencyKey: "pay",
        jobId: id,
        stage: "paid",
        expectedRevision: 0,
      })
    ).status,
  ).toBe(200);
  const get = (path: string) => fetch(`${base}/business/${path}`, { headers: owner });
  expect(await (await get(`jobs/${id}`)).json()).toMatchObject({ id, stage: "paid" });
  expect(await (await get("jobs")).json()).toMatchObject({ jobs: [{ id }] });
  expect(await (await get("books")).json()).toMatchObject({
    summary: { income: 25000, profit: 25000 },
  });
  expect((await get("books?from=2026-12-03&to=2026-12-01")).status).toBe(400);
  const csv = await get("books.csv");
  expect(csv.headers.get("content-type")).toContain("text/csv");
  expect(await csv.text()).toContain(",income,25000,");
});

it("the Vault in business scope shows only business notes", async () => {
  directory = mkdtempSync(join(tmpdir(), "noctis-business-api-"));
  const vault = join(directory, "vault");
  mkdirSync(join(vault, "inbox"), { recursive: true });
  writeFileSync(
    join(vault, "inbox", "prices.md"),
    "---\ntags: [example-joinery]\n---\n# Prices\n\nOak doors. See [[Family plans]].\n",
  );
  writeFileSync(join(vault, "inbox", "family-plans.md"), "# Family plans\n\nOak tree.\n");
  writeFileSync(join(directory, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  writeFileSync(
    join(directory, "business.json"),
    JSON.stringify({
      name: "Example Joinery",
      vaultTag: "example-joinery",
      brand: { colors, logo: "logo.svg" },
    }),
  );
  const base = await start({ NOCTIS_BUSINESS_DIR: directory, NOCTIS_VAULT_ROOT: vault });
  const json = { ...owner, "content-type": "application/json" };
  const reindexed = await fetch(`${base}/commands/vault.reindex`, {
    method: "POST",
    headers: json,
    body: JSON.stringify({ idempotencyKey: "reindex" }),
  });
  expect(reindexed.status).toBe(200);
  const get = async (path: string) => fetch(`${base}${path}`, { headers: owner });

  const items = (await (await get("/vault?scope=business")).json()) as {
    items: Array<{ path: string }>;
  };
  expect(items.items.map((i) => i.path)).toEqual(["inbox/prices.md"]);

  const graph = (await (await get("/vault/graph?scope=business")).json()) as {
    nodes: Array<{ id: string; path: string | null }>;
    edges: unknown[];
  };
  expect(graph.nodes.map((n) => n.path)).toEqual(["inbox/prices.md"]);
  expect(graph.edges).toEqual([]);

  const all = (await (await get("/vault/graph")).json()) as {
    nodes: Array<{ id: string; path: string | null }>;
  };
  const personal = all.nodes.find((n) => n.path === "inbox/family-plans.md");
  expect(personal).toBeDefined();
  expect((await get(`/vault/notes/${personal?.id ?? ""}?scope=business`)).status).toBe(404);
  expect((await get(`/vault/notes/${personal?.id ?? ""}`)).status).toBe(200);

  const recall = (await (await get("/vault/recall?query=family&scope=business")).json()) as {
    entityIds: string[];
  };
  expect(recall.entityIds).toEqual([]);
});

it("business scope on the Vault is 404 without a business", async () => {
  directory = mkdtempSync(join(tmpdir(), "noctis-business-api-"));
  const base = await start({});
  expect((await fetch(`${base}/vault?scope=business`, { headers: owner })).status).toBe(404);
});
