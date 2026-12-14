import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { ok } from "@noctis/domain";
import { afterEach, expect, it } from "vitest";

import { loadBusiness } from "../business/config.js";
import { listNotes, listReminders } from "../productivity/service.js";
import { searchSetup } from "../vault/search-fixture.js";
import { registerDotBusiness } from "./dot-business.js";
import { handleMcpRequest } from "./server.js";
import type { McpDeps } from "./server.js";
import { mintMcpToken } from "./tokens.js";

const THREAD = "0199a000-0000-7000-8000-0000000000e1";
let servers: Server[] = [];
afterEach(() => {
  for (const server of servers) server.close();
  servers = [];
});

function business(): string {
  const dir = mkdtempSync(join(tmpdir(), "noctis-dot-business-"));
  writeFileSync(join(dir, "logo.svg"), "<svg xmlns='http://www.w3.org/2000/svg'/>");
  mkdirSync(join(dir, "skills", "bookkeeper"), { recursive: true });
  writeFileSync(
    join(dir, "skills", "bookkeeper", "SKILL.md"),
    "# Bookkeeper\n\nRecord every receipt.\n",
  );
  writeFileSync(
    join(dir, "business.json"),
    JSON.stringify({
      name: "Example Joinery",
      vaultTag: "example-joinery",
      brand: {
        colors: { background: "#101820", surface: "#1b2633", text: "#f4efe6", accent: "#b08d57" },
        logo: "logo.svg",
      },
      roles: [
        {
          id: "marketing",
          name: "Marketing",
          character: { name: "Example Hero", from: "Example Film" },
          summary: "Inbound channels",
          runner: "jarvis",
          model: "gpt-6.1-sol",
        },
        {
          id: "bookkeeper",
          name: "Bookkeeper",
          summary: "The books",
          runner: "jarvis",
          model: "gpt-6.1-terra",
        },
      ],
    }),
  );
  return dir;
}

async function setup() {
  const fixture = searchSetup([
    {
      path: "inbox/prices.md",
      contents: "---\ntags: [example-joinery]\n---\n# Prices\n\nOak doors.\n",
    },
    { path: "inbox/family.md", contents: "# Family\n\nOak tree.\n" },
  ]);
  const loaded = loadBusiness({ NOCTIS_BUSINESS_DIR: business() });
  if (loaded === undefined) throw new Error("no business");
  const calls: Array<{ kind: string; command: Record<string, unknown> }> = [];
  const deps: McpDeps = {
    kernel: fixture.kernel,
    vaultRoot: fixture.root,
    dotEnabled: () => true,
    businessTag: "example-joinery",
    registerDotBusiness: (server, subject) =>
      registerDotBusiness(
        server,
        {
          kernel: fixture.kernel,
          business: loaded,
          conversations: {
            createThread: (_context, command) => {
              calls.push({ kind: "thread", command });
              return ok({ id: THREAD } as never);
            },
            sendMessage: (_context, command) => {
              calls.push({ kind: "message", command });
              return ok({ id: "turn-1" } as never);
            },
          },
        },
        subject,
      ),
  };
  const server = createServer((req, res) => void handleMcpRequest(deps, req, res));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  const connect = async (scope: "agent" | "dot") => {
    const client = new Client({ name: "test", version: "1" });
    const token = mintMcpToken(
      fixture.kernel.db,
      scope,
      3_600_000,
      "client-1",
      fixture.kernel.clock.now(),
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${String(port)}/mcp`), {
        requestInit: { headers: { authorization: `Bearer ${token}` } },
      }) as Transport,
    );
    return client;
  };
  return { ...fixture, calls, connect };
}

const text = (result: unknown): string =>
  ((result as { content: Array<{ text: string }> }).content[0] as { text: string }).text;
const call = (client: Client, name: string, args: Record<string, unknown> = {}) =>
  client.callTool({ name, arguments: args });

it("gives Jarvis the business tools, and agents none of them", async () => {
  const t = await setup();
  const dot = await t.connect("dot");
  const names = (await dot.listTools()).tools.map((tool) => tool.name);
  for (const name of [
    "business_status",
    "business_role",
    "business_vault_search",
    "create_business_todo",
    "create_business_note",
    "list_business_todos",
    "start_role_session",
    "list_jobs",
    "read_job",
    "add_enquiry",
    "update_job",
    "move_job",
    "record_payment",
    "add_expense",
    "books_summary",
    "list_customers",
    "add_customer",
    "list_tradespeople",
    "add_tradesperson",
  ])
    expect(names).toContain(name);
  expect(names).not.toContain("delete_customer");
  const agent = await t.connect("agent");
  expect((await agent.listTools()).tools.map((tool) => tool.name)).not.toContain("business_status");
});

it("keeps contacts out of job summaries and records a received payment once", async () => {
  const t = await setup();
  const dot = await t.connect("dot");
  const customer = JSON.parse(
    text(
      await call(dot, "add_customer", {
        name: "Sam Example",
        email: "sam@example.test",
        phone: "07700 900123",
        idempotencyKey: "customer",
      }),
    ),
  ) as { id: string };
  const job = JSON.parse(
    text(
      await call(dot, "add_enquiry", {
        idempotencyKey: "job",
        customerId: customer.id,
        title: "Oak door",
        trade: "Joinery",
        source: "phone",
        invoice: { number: "1", amount: 25000, issuedAt: "2026-12-01" },
      }),
    ),
  ) as { id: string };
  expect(text(await call(dot, "list_jobs"))).toContain("Oak door");
  expect(text(await call(dot, "list_jobs"))).not.toContain("sam@example.test");
  expect(text(await call(dot, "read_job", { jobId: job.id }))).toContain("sam@example.test");
  const payment = {
    jobId: job.id,
    idempotencyKey: "payment",
    expectedRevision: 0,
    paidAt: "2026-12-08",
  };
  expect((await call(dot, "record_payment", payment)).isError).toBeFalsy();
  expect((await call(dot, "record_payment", payment)).isError).toBeFalsy();
  expect(JSON.parse(text(await call(dot, "books_summary")))).toMatchObject({ income: 25000 });
});

it("hands Jarvis a role's skill to run on his own quota", async () => {
  const t = await setup();
  const dot = await t.connect("dot");
  const role = text(await call(dot, "business_role", { roleId: "bookkeeper" }));
  expect(role).toContain("Example Joinery");
  expect(role).toContain("Record every receipt.");
  expect((await call(dot, "business_role", { roleId: "astronaut" })).isError).toBe(true);
});

it("puts a named employee on the line without launching a session", async () => {
  const t = await setup();
  const dot = await t.connect("dot");
  const card = text(await call(dot, "business_role", { roleId: " example HERO " }));
  expect(card).toContain("Example Hero");
  expect(card).toContain("customer-facing drafts");
  expect(card).toContain("owner alone spends money");
  expect(text(await call(dot, "business_role_report", { roleId: "Example" }))).toContain(
    "Example Hero",
  );
  expect((await call(dot, "business_role", { roleId: "Ex" })).isError).toBe(true);
  expect(t.calls).toEqual([]);
});

it("captures to-dos and notes into the business", async () => {
  const t = await setup();
  const dot = await t.connect("dot");
  expect(text(await call(dot, "create_business_todo", { text: "Chase the oak supplier" }))).toMatch(
    /^{"id"/,
  );
  await call(dot, "create_business_note", { title: "Prices", body: "Oak is up 5%." });
  expect(listReminders(t.kernel.db, 50, undefined, "business").map((r) => r.text)).toEqual([
    "Chase the oak supplier",
  ]);
  expect(listNotes(t.kernel.db, 50, "", "business").map((n) => n.title)).toEqual(["Prices"]);
  expect(text(await call(dot, "list_business_todos"))).toContain("Chase the oak supplier");
});

it("searches the business's notes only", async () => {
  const t = await setup();
  const dot = await t.connect("dot");
  const hits = JSON.parse(
    text(await call(dot, "business_vault_search", { query: "oak" })),
  ) as Array<{
    path: string;
  }>;
  expect(hits.map((hit) => hit.path)).toEqual(["inbox/prices.md"]);
});

it("starts a role session on the role's ChatGPT model", async () => {
  const t = await setup();
  const dot = await t.connect("dot");
  await call(dot, "start_role_session", { roleId: "bookkeeper", prompt: "Do the month-end." });
  expect(t.calls[0]).toMatchObject({ kind: "thread", command: { roleId: "bookkeeper" } });
  expect(t.calls[1]).toMatchObject({
    kind: "message",
    command: { threadId: THREAD, model: { providerId: "codex", model: "gpt-6.1-terra" } },
  });
});

it("reports only this role's work and recorded lead sources without launching a session", async () => {
  const t = await setup();
  const dot = await t.connect("dot");
  for (const body of ["Bookkeeper: Reconcile", "Manager: Unrelated"])
    await call(dot, "create_business_todo", { text: body });
  const customer = JSON.parse(
    text(await call(dot, "add_customer", { name: "Private Client", idempotencyKey: "client" })),
  ) as { id: string };
  await call(dot, "add_enquiry", {
    customerId: customer.id,
    title: "Fit door",
    source: "website",
    trade: "Joinery",
    idempotencyKey: "lead",
  });
  const result = text(await call(dot, "business_role_report", { roleId: "bookkeeper" }));
  expect(result).toContain("Record every receipt.");
  expect(result).toContain("Reconcile");
  expect(result).toContain('"website":1');
  expect(result).not.toContain("Unrelated");
  expect(result).not.toContain("Private Client");
  const marketing = text(await call(dot, "business_role_report", { roleId: "marketing" }));
  expect(marketing).toContain("Example Hero");
  expect(marketing).toContain('"website":1');
  expect(marketing).not.toContain("Reconcile");
  expect(marketing).not.toContain("unpaidPence");
  expect(t.calls).toEqual([]);
  expect((await call(dot, "business_role_report", { roleId: "unknown" })).isError).toBe(true);
});
