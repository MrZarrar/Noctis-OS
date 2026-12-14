import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";
import { createLogger } from "../../core/dist/logging.js";
import { startCore } from "../../core/dist/server.js";
import { TOKEN, coreRead, launchOptions, waitFor } from "./harness.mjs";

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
      join(directory, "office.json"),
      JSON.stringify({
        marketing: { name: "Example Hero", parts: [["orb", "#abcdef", 0, 1, 0, 1, 1, 1, 0, 0, 0]] },
      }),
    );
    writeFileSync(
      join(directory, "business.json"),
      JSON.stringify({
        name: "Example Joinery",
        company: { status: "pending" },
        vaultTag: "example-joinery",
        roles: [
          "manager",
          "marketing",
          "estimator",
          "scheduler",
          "compliance",
          "accountant",
          "tech-lead",
          "bookkeeper",
          "lead-finder",
          "customer-support",
          "lawyer",
        ].map((id) => ({
          id,
          name: id,
          character:
            id === "marketing" ? { name: "Example Hero", from: "Example Film" } : undefined,
          summary: "Handle " + id,
          runner: "noctis",
          model: "gpt-6.1-sol",
        })),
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
      args: [
        "--enable-unsafe-swiftshader",
        "--enable-logging=stderr",
        `--log-file=${join(directory, "chromium.log")}`,
      ],
    });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    await page.goto(origin);
    await page.getByLabel("Core token").fill(TOKEN);
    await page.getByRole("button", { name: "Sign in" }).click();
    const rail = page.getByRole("navigation", { name: "Primary" });
    const mode = rail.getByRole("switch", { name: "Business", exact: true });
    await mode.waitFor();
    assert.equal(await mode.getAttribute("aria-checked"), "false");
    assert.equal((await rail.boundingBox()).width, 84);
    assert.equal(await page.getByRole("button", { name: "Jobs", exact: true }).count(), 0);
    const shots = process.env.NOCTIS_E2E_BUSINESS_SHOTS;
    if (shots) {
      mkdirSync(shots, { recursive: true });
      await rail.screenshot({ path: join(shots, "personal-rail.png"), animations: "disabled" });
    }

    await page.setViewportSize({ width: 1440, height: 820 });
    const settings = rail.getByRole("button", { name: "Settings", exact: true });
    await rail.getByRole("button", { name: "Notes", exact: true }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await mode.evaluate((button) => button === document.activeElement), true);
    await page.keyboard.press("Tab");
    assert.equal(await settings.evaluate((button) => button === document.activeElement), true);

    await mode.focus();
    await page.keyboard.press("Space");
    await rail.getByRole("switch", { name: "Business", checked: true }).waitFor();
    assert.equal(await mode.evaluate((button) => button === document.activeElement), true);
    assert.equal((await rail.boundingBox()).width, 84);
    const home = rail.getByRole("button", { name: "Home", exact: true });
    assert.equal(await home.getAttribute("aria-current"), "page");
    assert.equal(
      await home.evaluate((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
      true,
      "Home is visible after switching from the bottom of a scrolled rail",
    );
    const logo = rail.getByRole("img", { name: "Example Joinery" });
    await logo.waitFor();
    assert.equal(await logo.getAttribute("title"), "Example Joinery");
    await logo.evaluate((image) => image.decode());
    if (shots) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.mouse.click(120, 8);
      await waitFor(
        () =>
          home.locator('span[aria-hidden="true"]').evaluate((marker) => {
            const button = marker.parentElement.getBoundingClientRect();
            return Math.abs(marker.getBoundingClientRect().top - button.top) < 1;
          }),
        (settled) => settled,
        "Home's rail marker did not settle",
      );
      await rail.screenshot({ path: join(shots, "business-rail.png"), animations: "disabled" });
    }
    await page.getByText("Registration pending", { exact: true }).waitFor();
    const office = page.getByRole("region", { name: "Office floor" });
    const marketing = office.getByRole("button", { name: "Select Example Hero", exact: true });
    await marketing.click();
    const canvas = office.locator("canvas[data-rendered]");
    await canvas.waitFor({ timeout: 15000 });
    const desk = office.getByRole("button", { name: "Desk view", pressed: true });
    await desk.waitFor();
    assert.equal(await page.getByText("Example Film").count(), 0);
    assert.equal(
      await office.getByRole("button", { name: "Select manager" }).locator("small, img").count(),
      0,
    );
    const sidebar = page.getByRole("article", { name: "marketing" });
    await sidebar.getByText("Idle", { exact: true }).waitFor();
    await page.waitForFunction(
      () => document.querySelector("canvas[data-models]")?.dataset.models === "1",
    );
    await office.locator('canvas[data-view="desk"]').waitFor();
    await canvas.click({
      position: await canvas.evaluate((el) => ({
        x: el.clientWidth / 2,
        y: el.clientHeight * 0.68,
      })),
    });
    await office.locator('canvas[data-view="floor"]').waitFor();
    // The first figure's head sits one bubble offset to the left of its indicator.
    const manager = office.getByRole("button", { name: "manager · Idle", exact: true });
    await manager.waitFor();
    const point = await manager.evaluate((el) => {
      const board = el.parentElement.querySelector("canvas").getBoundingClientRect();
      const marker = el.getBoundingClientRect();
      const next = el.nextElementSibling.getBoundingClientRect();
      return {
        x: marker.x + marker.width / 2 - board.x - (next.x - marker.x) * 0.29,
        y: marker.y + marker.height / 2 - board.y + 5,
      };
    });
    await canvas.click({ position: point });
    await page.getByRole("article", { name: "manager" }).waitFor();
    await desk.waitFor();
    await office.locator('canvas[data-view="desk"]').waitFor();
    await canvas.click({
      position: await canvas.evaluate((el) => ({
        x: el.clientWidth / 2,
        y: el.clientHeight * 0.41,
      })),
    });
    await office.locator('canvas[data-view="floor"]').waitFor();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await manager.click();
    await desk.waitFor();
    await marketing.click();
    await sidebar.waitFor();
    await office.locator('canvas[data-view="desk"]').waitFor();
    assert.equal(await office.locator(".office-bubble:visible").count(), 1);
    assert.ok(
      (await sidebar.boundingBox()).y >=
        (await office.boundingBox()).y + (await office.boundingBox()).height - 1,
    );
    assert.ok(
      await page.locator(".business-page").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    const fakeActivity = (route) =>
      route.fulfill({
        json: {
          turns: [
            {
              roleId: "marketing",
              threadId: "0199a000-0000-7000-8000-0000000000f1",
              status: "running",
              startedAt: "2026-06-01T10:00:00Z",
              request: "Prepare the campaign",
            },
          ],
        },
      });
    await page.route("**/business/activity", fakeActivity);
    const refresh = page.getByRole("button", { name: "Refresh", exact: true });
    await refresh.click();
    await sidebar.getByRole("button", { name: "Prepare the campaign" }).waitFor();
    await office.getByRole("button", { name: "Example Hero · Working" }).waitFor();
    await page.unroute("**/business/activity", fakeActivity);
    await refresh.click();
    await sidebar.getByText("Idle", { exact: true }).waitFor();
    await page.setViewportSize({ width: 1440, height: 820 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.keyboard.press("Escape");
    await desk.waitFor({ state: "hidden" });
    await marketing.click();
    await desk.waitFor();
    await office.getByRole("button", { name: "Turn right" }).click();
    await office.getByRole("button", { name: "Floor plan" }).click();
    await page.getByRole("form", { name: "Give work to marketing" }).waitFor();
    await page.getByRole("button", { name: "Status report", exact: true }).waitFor();
    const sent = page.waitForRequest((r) =>
      r.url().endsWith("/commands/conversation.create_thread"),
    );
    await page.getByRole("button", { name: "Status report", exact: true }).click();
    assert.equal((await sent).postDataJSON().roleId, "marketing");
    await rail.getByRole("button", { name: "Home", exact: true }).click();
    await page.getByRole("button", { name: "Subcontractors", exact: true }).click();
    const directoryDialog = page.getByRole("dialog", { name: "Subcontractors" });
    await directoryDialog.getByLabel("Name", { exact: true }).fill("Sam Builder");
    await directoryDialog.getByLabel("Trades", { exact: true }).fill("Joinery");
    await directoryDialog.getByRole("button", { name: "Save subcontractor" }).click();
    await directoryDialog.getByRole("button", { name: "Sam Builder" }).waitFor();
    await directoryDialog.getByRole("button", { name: "Close" }).click();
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
    await details.getByLabel("Agreement terms").fill("Two site visits");
    await details.getByLabel("Number", { exact: true }).fill("INV-01");
    await details.getByLabel("Amount (£)", { exact: true }).last().fill("250");
    await details.getByLabel("Issued", { exact: true }).fill("2026-12-01");
    await details.getByRole("button", { name: "Add cost" }).click();
    const cost = details.getByRole("group", { name: "Cost 1" });
    await cost.getByLabel("Type").selectOption("trade");
    await cost.getByLabel(/Amount/).fill("120");
    await cost.getByLabel("Tradesperson").selectOption({ label: "Sam Builder" });
    await details.getByRole("button", { name: "Save job" }).click();
    await details.getByText("Fit and finish").waitFor();
    const pdf = await details
      .getByRole("link", { name: "Draft contract PDF" })
      .evaluate(async (a) => (await fetch(a.href)).headers.get("content-type"));
    assert.equal(pdf, "application/pdf");
    assert.equal(
      await details
        .getByRole("link", { name: "Draft work order for Sam Builder" })
        .evaluate(async (a) => (await fetch(a.href)).headers.get("content-type")),
      "application/pdf",
    );
    await details.getByLabel("Amount received (GBP)").fill("50");
    await details.getByRole("button", { name: "Record payment" }).click();
    await details.getByRole("heading", { name: /Outstanding .*200.00/ }).waitFor();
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
    const moreButton = page.getByRole("button", { name: "More", exact: true });
    const more = page.getByRole("dialog", { name: "More" });
    const mobileMode = more.getByRole("switch", { name: "Business", exact: true });
    const closeMore = more.getByRole("button", { name: "Close", exact: true });
    await page.getByRole("banner").getByRole("img", { name: "Example Joinery" }).waitFor();
    assert.equal(await page.getByRole("banner").getByRole("button").count(), 1);
    await page.getByRole("banner").getByRole("button", { name: "Settings", exact: true }).waitFor();
    assert.equal(await page.getByRole("switch", { name: "Business", exact: true }).count(), 0);
    await moreButton.click();
    await more.getByRole("button", { name: "Jobs", exact: true }).click();
    await page.getByRole("heading", { name: "Jobs board" }).waitFor();

    await moreButton.click();
    await more.getByRole("switch", { name: "Business", checked: true }).waitFor();
    if (shots) {
      await more.screenshot({ path: join(shots, "business-more.png"), animations: "disabled" });
    }
    await mobileMode.focus();
    await page.keyboard.press("Tab");
    assert.equal(await closeMore.evaluate((button) => button === document.activeElement), true);
    await mobileMode.click();
    await more.getByRole("switch", { name: "Business", checked: false }).waitFor();
    if (shots) {
      await more.screenshot({ path: join(shots, "personal-more.png"), animations: "disabled" });
    }
    assert.equal(await more.getByRole("button", { name: /^(Jobs|Books)$/ }).count(), 0);
    await closeMore.click();
    await page.getByRole("heading", { name: "Jobs board" }).waitFor({ state: "hidden" });
    await page.getByRole("banner").getByText("NOCTIS", { exact: true }).waitFor();
    await moreButton.click();
    await more.getByRole("button", { name: "Settings", exact: true }).click();
    await more.waitFor({ state: "hidden" });
    assert.equal(await moreButton.getAttribute("aria-current"), "page");

    await moreButton.click();
    await mobileMode.click();
    await more.getByRole("switch", { name: "Business", checked: true }).waitFor();
    assert.equal(
      await more.getByRole("button", { name: "Home", exact: true }).getAttribute("aria-current"),
      "page",
    );
    await closeMore.click();
  },
);
