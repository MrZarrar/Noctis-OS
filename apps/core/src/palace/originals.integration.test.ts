import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestVault } from "@noctis/test-kit";
import { expect, it } from "vitest";
import { startCore } from "../server.js";
import { createLogger } from "../logging.js";
import { hashOf } from "../vault/writes.js";

it("round-trips a large Palace original only through its authenticated entry", async () => {
  const directory = mkdtempSync(join(tmpdir(), "noctis-test-original-"));
  const vault = join(directory, "vault");
  createTestVault(vault);
  const token = "0123456789abcdef0123456789abcdef";
  const core = await startCore({
    config: {
      bindAddress: "127.0.0.1",
      port: 0,
      token,
      databasePath: join(directory, "core.db"),
      allowedOrigins: [],
      logLevel: "error",
      sessionTtlHours: 720,
    },
    env: { NOCTIS_VAULT_ROOT: vault, NOCTIS_VAULT_ALLOW_WRITES: "true" },
    logger: createLogger({ sink: () => undefined, level: "error" }),
  });
  try {
    const base = "http://127.0.0.1:" + core.port;
    const headers = { authorization: "Bearer " + token, "content-type": "application/json" };
    const bytes = Buffer.concat([Buffer.from("%PDF-1.7"), Buffer.alloc(1100000)]);
    const hash = hashOf(bytes),
      data = bytes.toString("base64");
    const entryId = "01a05c32-8000-7000-8000-000000000081";
    const contents = {
      kind: "thought",
      refined: true,
      transcript: "The first frost",
      body: "",
      tags: [],
      connections: [],
      archived: false,
      sensitive: false,
      originals: [{ name: "Scan.pdf", type: "application/pdf", role: "manuscript", hash }],
    };
    const body = JSON.stringify({
      idempotencyKey: "save-pages",
      entryId,
      contents,
      uploads: [{ hash, data }],
    });
    const save = await fetch(base + "/commands/palace.save", { method: "POST", headers, body });
    expect(save.status).toBe(200);
    const url = base + "/palace/entries/" + entryId + "/originals/" + hash;
    expect((await fetch(url)).status).toBe(401);
    expect(await (await fetch(url, { headers })).json()).toEqual({ data });
    const list = await fetch(base + "/palace/entries?query=frost", { headers });
    expect(await list.json()).toMatchObject({ entries: [contents] });
    expect(
      (await fetch(base + "/commands/palace.archive", { method: "POST", headers, body })).status,
    ).toBe(413);
  } finally {
    await core.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
