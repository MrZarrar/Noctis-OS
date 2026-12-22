import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { it } from "node:test";

import { chromium } from "playwright";

import { launchOptions, startProcess, stopProcess, waitForHttp } from "./harness.mjs";

const ROOT = resolve(import.meta.dirname, "../../..");
const URL = "http://localhost:4197";
const CORE = "http://localhost:4198";
const id = (suffix) => `0199a000-0000-7000-8000-0000000000${suffix}`;
const at = "2026-12-22T15:00:00.000Z";
const model = { providerId: "codex", model: "fixture", label: "Local verification" };

it(
  "the talk key records, then sends what was said to a new chat",
  { timeout: 90_000 },
  async () => {
    const web = startProcess(
      process.execPath,
      [join(ROOT, "node_modules/vite/bin/vite.js"), "--port", "4197", "--strictPort"],
      {
        cwd: join(ROOT, "apps/web"),
        env: { ...process.env, VITE_CORE_URL: CORE, VITE_CORE_TOKEN: "fixture" },
      },
    );
    let browser;
    try {
      await waitForHttp(URL, "talk key preview", web);
      browser = await chromium.launch({
        ...launchOptions(),
        args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
      });
      const page = await browser.newPage({ viewport: { width: 1200, height: 860 } });
      const commands = [];
      const thread = {
        id: id("f1"),
        identityId: "vesper",
        kind: "free",
        revision: 0,
        createdAt: at,
        updatedAt: at,
      };
      const turn = {
        id: id("d1"),
        threadId: thread.id,
        identityId: "vesper",
        userMessageId: id("b1"),
        jobId: id("c1"),
        model,
        status: "running",
        items: [],
        startedAt: at,
      };
      await page.route(`${CORE}/**`, async (route) => {
        const request = route.request();
        const path = new globalThis.URL(request.url()).pathname;
        const cors = {
          "access-control-allow-origin": URL,
          "access-control-allow-headers": "*, authorization, content-type",
          "access-control-allow-credentials": "true",
        };
        const reply = (body) => route.fulfill({ status: 200, headers: cors, json: body });
        if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
        if (path === "/voice/transcribe") {
          commands.push("transcribe");
          return reply({ text: "Open my notes" });
        }
        if (path.startsWith("/commands/")) {
          const name = path.slice("/commands/".length);
          commands.push(
            name === "conversation.send" ? `send: ${request.postDataJSON().text}` : name,
          );
          return reply(name === "conversation.send" ? turn : thread);
        }
        if (path === "/identities") return reply({ activeIdentityId: "vesper", threads: [] });
        if (path === "/events") return reply({ events: [], latestSequence: 0 });
        if (path === "/models")
          return reply({ catalogue: [model], defaults: { vesper: model }, roots: [] });
        if (path.endsWith("/messages")) return reply({ messages: [] });
        // Still running, so Presence itself does not start a new chat.
        if (path.endsWith("/turns")) return reply({ turns: [turn] });
        if (path.endsWith("/children")) return reply({ threads: [] });
        if (path === "/approvals") return reply({ approvals: [] });
        if (path.startsWith("/threads")) return reply(thread);
        return reply({});
      });
      // As the Noctis window does it: its own script, and a press before the page listens.
      const events = readFileSync(join(ROOT, "crates/noctis-window/src/shell-events.js"), "utf8");
      await page.addInitScript(`${events}
      if (window === window.top) window.__noctisDispatch("noctis:open", "${URL}/?talk");`);

      await page.goto(URL);
      await page.getByRole("button", { name: "Done", exact: true }).waitFor();
      assert.equal(await page.locator("h1").textContent(), "Presence");
      assert.ok(!commands.some((command) => command.startsWith("send")));
      await page.waitForTimeout(600);

      await page.evaluate((url) => globalThis.__noctisDispatch("noctis:open", url), `${URL}/?talk`);
      await page.getByRole("button", { name: "Talk", exact: true }).waitFor();
      for (let i = 0; i < 50 && !commands.some((c) => c.startsWith("send")); i += 1)
        await page.waitForTimeout(100);
      assert.deepEqual(
        commands.filter((c) => /^(transcribe|send|conversation\.start_fresh)/.test(c)),
        ["transcribe", "conversation.start_fresh", "send: Open my notes"],
      );
    } finally {
      await browser?.close();
      await stopProcess(web);
    }
  },
);
