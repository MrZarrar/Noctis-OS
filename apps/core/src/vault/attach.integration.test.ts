import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createTestVault } from "@noctis/test-kit";
import { afterEach, describe, expect, it } from "vitest";

import { ATTACHMENT_FILENAME_HEADER, ATTACHMENT_UPLOAD_PATH } from "../api/http.js";
import { createLogger } from "../logging.js";
import type { RunningCore } from "../server.js";
import { startCore } from "../server.js";

const TOKEN = "0123456789abcdef0123456789abcdef";
const CV = Buffer.from("%PDF-1.4 a cv");
const auth = { authorization: `Bearer ${TOKEN}` };

const started: Array<{ core: RunningCore; directory: string }> = [];

afterEach(async () => {
  while (started.length > 0) {
    const entry = started.pop();
    if (entry !== undefined) {
      await entry.core.close();
      rmSync(entry.directory, { recursive: true, force: true });
    }
  }
});

async function boot(): Promise<{ base: string; vault: string }> {
  const directory = mkdtempSync(join(tmpdir(), "noctis-attach-core-"));
  const vault = join(directory, "vault");
  createTestVault(vault);
  const core = await startCore({
    config: {
      bindAddress: "127.0.0.1",
      port: 0,
      token: TOKEN,
      databasePath: join(directory, "core.db"),
      allowedOrigins: [],
      logLevel: "error",
      sessionTtlHours: 720,
    },
    env: { NOCTIS_VAULT_ROOT: vault, NOCTIS_VAULT_ALLOW_WRITES: "true" },
    logger: createLogger({ sink: () => undefined, level: "error" }),
  });
  started.push({ core, directory });
  return { base: `http://127.0.0.1:${String(core.port)}`, vault };
}

async function upload(base: string, filename: string, mediaType: string): Promise<string> {
  const response = await fetch(`${base}${ATTACHMENT_UPLOAD_PATH}`, {
    method: "POST",
    headers: { ...auth, "content-type": mediaType, [ATTACHMENT_FILENAME_HEADER]: filename },
    body: CV,
  });
  const body = (await response.json()) as { id: string };
  expect(JSON.stringify({ status: response.status, body })).toContain('"status":200');
  return body.id;
}

const attach = (base: string, key: string, path: string, attachmentId: string): Promise<Response> =>
  fetch(`${base}/commands/vault.attach`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ idempotencyKey: key, path, attachmentId }),
  });

describe("attaching a file to a Vault note over HTTP", () => {
  it("accepts a Word document upload, stores it in the Vault, embeds it, and serves it back", async () => {
    const { base, vault } = await boot();
    const docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const id = await upload(base, "Dad CV.docx", docx);

    const response = await attach(base, "a-1", "people/alex-kerr.md", id);
    const edit = (await response.json()) as { status: string };

    expect(response.status).toBe(200);
    expect(edit.status).toBe("applied");
    expect(readFileSync(join(vault, "attachments", "Dad CV.docx")).equals(CV)).toBe(true);
    expect(readFileSync(join(vault, "people", "alex-kerr.md"), "utf8")).toContain(
      "![[attachments/Dad CV.docx]]",
    );

    const served = await fetch(`${base}/vault/files/attachments/Dad%20CV.docx`, { headers: auth });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-disposition")).toContain("attachment");
    expect(Buffer.from(await served.arrayBuffer()).equals(CV)).toBe(true);
  });

  it("serves only what is under attachments/", async () => {
    const { base } = await boot();

    for (const path of [
      "people/alex-kerr.md",
      "attachments/../people/alex-kerr.md",
      "attachments/%2e%2e/people/alex-kerr.md",
      "attachments/missing.pdf",
    ]) {
      const response = await fetch(`${base}/vault/files/${path}`, { headers: auth });
      expect(response.status).toBe(404);
    }
  });

  it("needs the owner's credential to read a file", async () => {
    const { base } = await boot();
    const id = await upload(base, "cv.pdf", "application/pdf");
    await attach(base, "a-2", "people/alex-kerr.md", id);

    expect((await fetch(`${base}/vault/files/attachments/cv.pdf`)).status).toBe(401);
  });

  it("answers 404 for an upload that does not exist", async () => {
    const { base } = await boot();

    const response = await attach(
      base,
      "a-3",
      "people/alex-kerr.md",
      "01a0a621-07c7-7000-8000-01fc2a94e430",
    );

    expect(response.status).toBe(404);
  });
});
