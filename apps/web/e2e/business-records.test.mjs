import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import { createLogger } from "../../core/dist/logging.js";
import { startCore } from "../../core/dist/server.js";
import { TOKEN, coreRead, launchOptions } from "./harness.mjs";

test(
  "business navigation, keyboard and drag moves, invoice income and receipt export",
  { timeout: 90_000 },
  async (t) => {
    const directory = mkdtempSync(join(tmpdir(), "noctis-e2e-business-"));
    const previousProxy = process.env.NOCTIS_CORE_PROXY_TARGET;
    const previousToken = process.env.VITE_CORE_TOKEN;
    let core;
    let web;
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
        await web?.close();
        await core?.close();
      } finally {
        if (previousProxy === undefined) delete process.env.NOCTIS_CORE_PROXY_TARGET;
        else process.env.NOCTIS_CORE_PROXY_TARGET = previousProxy;
        if (previousToken === undefined) delete process.env.VITE_CORE_TOKEN;
        else process.env.VITE_CORE_TOKEN = previousToken;
        rmSync(directory, { recursive: true, force: true });
      }
    });

    writeFileSync(
      join(directory, "logo.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" fill="#b08d57"/></svg>',
    );
    writeFileSync(
      join(directory, "business.json"),
      JSON.stringify({
        name: "Example Joinery",
        vaultTag: "example-joinery",
        brand: {
          logo: "logo.svg",
          colors: { background: "#101820", surface: "#1b2633", text: "#f4efe6", accent: "#b08d57" },
        },
      }),
    );
    // Start Vite first to know the exact allowed origin before the core starts.
    delete process.env.VITE_CORE_TOKEN;
    web = await createServer({
      root: fileURLToPath(new URL("..", import.meta.url)),
      server: { host: "127.0.0.1", port: 0 },
    });
    await web.listen();
    const origin = new URL(web.resolvedUrls.local[0]).origin;
    core = await startCore({
      config: {
        bindAddress: "127.0.0.1",
        port: 0,
        token: TOKEN,
        databasePath: join(directory, "core.db"),
        allowedOrigins: [origin],
        logLevel: "error",
        sessionTtlHours: 720,
      },
      env: { NOCTIS_BUSINESS_DIR: directory },
      logger: createLogger({ sink: () => undefined }),
    });
    const coreUrl = `http://127.0.0.1:${core.port}`;
    // Restart Vite with its normal same-origin proxy pointed at the temporary core.
    await web.close();
    process.env.NOCTIS_CORE_PROXY_TARGET = coreUrl;
    web = await createServer({
      root: fileURLToPath(new URL("..", import.meta.url)),
      server: { host: "127.0.0.1", port: Number(new URL(origin).port), strictPort: true },
    });
    await web.listen();

    browser = await chromium.launch({
      ...launchOptions(),
      args: ["--enable-logging=stderr", `--log-file=${join(directory, "chromium.log")}`],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await page.goto(origin);
    await page.getByLabel("Core token").fill(TOKEN);
    await page.getByRole("button", { name: "Sign in" }).click();
    const mode = page.getByRole("switch", { name: "Business mode" });
    await mode.waitFor();
    assert.equal(await page.getByRole("button", { name: "Jobs", exact: true }).count(), 0);
    await mode.click();
    await page.getByRole("button", { name: "Jobs", exact: true }).click();
    await page.locator("[data-core-dock]").waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Add enquiry" }).click();
    const enquiry = page.getByRole("dialog", { name: "Add enquiry" });
    await enquiry.getByLabel("Job title").fill("Fit oak door");
    await enquiry.getByLabel("Trade", { exact: true }).fill("Joinery");
    await enquiry.getByLabel("Customer name").fill("Sam Example");
    await enquiry.getByRole("button", { name: "Save enquiry" }).click();
    const card = page.getByRole("button", { name: "Open Fit oak door" });
    await card.waitFor();
    await card.dragTo(page.getByRole("region", { name: "Quoted", exact: true }));
    await page
      .getByRole("region", { name: "Quoted", exact: true })
      .getByRole("button", { name: "Open Fit oak door" })
      .waitFor();
    await card.focus();
    await page.keyboard.press("Enter");
    const details = page.getByRole("dialog", { name: "Fit oak door" });
    await details.getByLabel("Move to").press("b");
    await details.getByRole("button", { name: "Move job", exact: true }).press("Enter");
    await details.getByText("Joinery · Booked").waitFor();
    await details.getByRole("button", { name: "Edit job" }).click();
    await details.getByRole("button", { name: "Add quote line" }).click();
    const line = details.getByRole("group", { name: "Quote line 1" });
    await line.getByLabel("Description").fill("Fit and finish");
    await line.getByLabel("Amount (£)").fill("250");
    await details.getByLabel("Number", { exact: true }).fill("INV-01");
    await details.getByLabel("Amount (£)", { exact: true }).last().fill("250");
    await details.getByLabel("Issued", { exact: true }).fill("2026-12-01");
    await details.getByRole("button", { name: "Save job" }).click();
    await details.getByText("Fit and finish").waitFor();
    await details.getByLabel("Move to").selectOption("paid");
    await details.getByRole("button", { name: "Move job", exact: true }).press("Enter");
    await details.getByText("Joinery · Paid").waitFor();
    await details.getByRole("button", { name: "Close", exact: true }).click();

    await page.getByRole("button", { name: "Books", exact: true }).click();
    await page.locator("[data-core-dock]").waitFor({ state: "hidden" });
    await page.getByText("Job invoice", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Add expense" }).click();
    const expense = page.getByRole("dialog", { name: "Add expense" });
    await expense.getByLabel("Amount (£)").fill("19.99");
    await expense.getByLabel("Category").fill("Timber");
    await expense.getByLabel("Job", { exact: true }).selectOption({ label: "Fit oak door" });
    await expense.getByLabel("Receipt").setInputFiles({
      name: "receipt.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
        "base64",
      ),
    });
    await expense.getByRole("button", { name: "Save expense" }).click();
    const receipt = page.getByRole("link", { name: "View receipt" });
    const photo = await receipt.evaluate(async (link) => {
      const response = await fetch(link.href);
      return { status: response.status, type: response.headers.get("content-type") };
    });
    assert.deepEqual(photo, { status: 200, type: "image/png" });
    const ledger = await coreRead(coreUrl, "/business/books");
    assert.deepEqual(ledger.body.summary, {
      income: 25000,
      expenses: 1999,
      tradePayments: 0,
      profit: 23001,
    });
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export CSV" }).click();
    const exported = await download;
    assert.equal(exported.suggestedFilename(), "books.csv");
    assert.match(readFileSync(await exported.path(), "utf8"), /,expense,1999,Timber,/);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page
      .getByRole("dialog", { name: "More" })
      .getByRole("button", { name: "Jobs", exact: true })
      .click();
    await page.getByRole("heading", { name: "Jobs board" }).waitFor();
    await mode.click();
    await page.getByRole("heading", { name: "Jobs board" }).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "More", exact: true }).click();
    const more = page.getByRole("dialog", { name: "More" });
    assert.equal(await more.getByRole("button", { name: /^(Jobs|Books)$/ }).count(), 0);
  },
);
