import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import {
  TOKEN,
  coreCommand,
  coreRead,
  launchOptions,
  runOnce,
  startFakeNode,
  startProcess,
  stopProcess,
  waitFor,
  waitForHttp,
} from "./harness.mjs";

/**
 * The glance panel, from the outside, as the second-monitor window sees it: the
 * production bundle served by the core, a cookie login, the live stream over
 * SSE. A real turn on the fake node runs, stops on an approval, and finishes;
 * the panel has to move it between its three lists by itself, say when it can
 * no longer trust what it shows, and catch up on what happened while it was cut off.
 */

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WEB_ROOT = join(REPO_ROOT, "apps/web");
const DIST = join(WEB_ROOT, "dist");
const AGENT_MAIN = join(REPO_ROOT, "apps/node-agent/dist/main.js");
const CORE_PORT = 8811;
const CORE_URL = `http://127.0.0.1:${CORE_PORT}`;
const MODEL = { providerId: "codex", model: "fake-model" };

let core;
let agent;
let browser;
let context;
let page;
let databaseDirectory;
let nodeHome;
let scratch;

function startCore() {
  return startProcess(process.execPath, [join(REPO_ROOT, "apps/core/dist/main.js")], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      NOCTIS_CORE_TOKEN: TOKEN,
      NOCTIS_CORE_PORT: String(CORE_PORT),
      NOCTIS_DATABASE_PATH: join(databaseDirectory, "core.db"),
      NOCTIS_WEB_ROOT: DIST,
      NOCTIS_ALLOWED_ORIGINS: CORE_URL,
      NOCTIS_LOG_LEVEL: "error",
    },
  });
}

/** The panel in the gate's terms: its trust level, and the row ids in each list. */
function readGlance() {
  return page.evaluate(() => {
    const rows = (name) =>
      [
        ...(document
          .querySelector(`section[aria-label="${name}"]`)
          ?.querySelectorAll("[data-glance-row]") ?? []),
      ].map((row) => ({ id: row.getAttribute("data-glance-row"), text: row.textContent ?? "" }));
    return {
      level: document.querySelector("[data-glance]")?.getAttribute("data-glance") ?? "",
      status: document.querySelector("[data-glance-status]")?.textContent ?? "",
      banner: document.querySelector("[data-glance-banner]")?.textContent ?? "",
      running: rows("Sessions"),
      needs: rows("Needs you"),
      finished: rows("Recently finished"),
      todos: rows("To-dos"),
    };
  });
}

async function send(key, text, threadId) {
  const sent = await coreCommand(CORE_URL, "conversation.send", {
    idempotencyKey: key,
    identityId: "vesper",
    text,
    model: MODEL,
    ...(threadId === undefined ? {} : { threadId }),
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  return sent.body;
}

async function turnOf(threadId) {
  const read = await coreRead(CORE_URL, `/threads/${threadId}/turns`);
  return read.body.turns.at(-1);
}

async function waitingApproval() {
  const read = await coreRead(CORE_URL, "/approvals");
  return read.body.approvals.find(
    (approval) => approval.confirmedAt === undefined && approval.declinedAt === undefined,
  );
}

describe("the glance panel: running, needs me, finished, and what it does when cut off", () => {
  before(async () => {
    for (const built of [
      "packages/ui/dist/index.js",
      "apps/core/dist/main.js",
      "apps/node-agent/dist/main.js",
    ]) {
      assert.ok(
        existsSync(join(REPO_ROOT, built)),
        `run \`npm run build\` first: ${built} is missing`,
      );
    }
    if (process.env.NOCTIS_E2E_SKIP_BUILD === undefined || !existsSync(join(DIST, "index.html"))) {
      const env = { ...process.env };
      delete env.VITE_CORE_TOKEN;
      delete env.VITE_CORE_URL;
      await runOnce(process.execPath, [join(REPO_ROOT, "node_modules/vite/bin/vite.js"), "build"], {
        cwd: WEB_ROOT,
        env,
      });
    }

    databaseDirectory = mkdtempSync(join(tmpdir(), "noctis-e2e-glance-db-"));
    nodeHome = mkdtempSync(join(tmpdir(), "noctis-e2e-glance-node-"));
    scratch = mkdtempSync(join(tmpdir(), "noctis-e2e-glance-scratch-"));
    core = startCore();
    await waitForHttp(`${CORE_URL}/health`, "the core", core);
    ({ agent } = await startFakeNode({
      coreUrl: CORE_URL,
      repoRoot: REPO_ROOT,
      agentMain: AGENT_MAIN,
      nodeHome,
      scratch,
      keyPrefix: "e2e-glance",
    }));

    browser = await chromium.launch(launchOptions());
    context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
    page = await context.newPage();
  });

  after(async () => {
    await page?.close();
    await context?.close();
    await browser?.close();
    await stopProcess(agent);
    await stopProcess(core);
    for (const directory of [databaseDirectory, nodeHome, scratch]) {
      if (directory !== undefined) rmSync(directory, { recursive: true, force: true });
    }
  });

  it(
    "THE GATE: follows a turn from running to an approval to finished, then survives a drop and a core restart",
    { timeout: 240_000 },
    async () => {
      // Logs in once at the core's own origin, as the glance window's Chrome profile does.
      await page.goto(`${CORE_URL}/?screen=Glance`);
      await page.getByLabel("Core token").fill(TOKEN);
      await page.keyboard.press("Enter");
      const empty = await waitFor(
        readGlance,
        (state) => state.level === "live",
        "the panel never went live",
      );
      assert.deepEqual([empty.running, empty.needs, empty.finished, empty.todos], [[], [], [], []]);
      assert.equal(await page.title(), "Noctis glance");

      // Open to-dos show; one with a time is a reminder and stays off the list.
      for (const [key, text, trigger] of [
        ["e2e-glance-todo-1", "Pick up the long black umbrella", null],
        ["e2e-glance-todo-2", "Send the Mains & Mortar quote", null],
        ["e2e-glance-todo-3", "Book the MOT for the DS 9", null],
        ["e2e-glance-reminder", "Gym at six", { kind: "at", at: "2099-01-01T18:00:00.000Z" }],
      ]) {
        const made = await coreCommand(CORE_URL, "reminder.create", {
          idempotencyKey: key,
          text,
          trigger,
        });
        assert.equal(made.status, 200, JSON.stringify(made.body));
      }
      const listed = await waitFor(
        readGlance,
        (state) => state.todos.length === 3,
        "the to-dos never showed",
      );
      assert.ok(
        !listed.todos.some((row) => row.text.includes("Gym at six")),
        "a timed reminder is not a to-do",
      );

      // Running, then stopped on the owner: the ask is in Needs me and the row says it waits.
      const first = await send("e2e-glance-first", "SLOW: ASK: glance first");
      const asking = await waitFor(
        readGlance,
        (state) => state.needs.length === 1 && state.running.length === 1,
        "the running turn and its approval never both showed",
        60_000,
      );
      assert.match(asking.needs[0].id, /^approval:/);
      assert.match(asking.needs[0].text, /Approve.*Decline/);
      assert.match(asking.running[0].text, /Chat with Vesper/);
      assert.match(asking.running[0].text, /Waiting on you/);
      assert.match(asking.running[0].text, /Vesper · Fake/);

      // Decided from the panel, the way a paddle does it: once arms, twice sends.
      const press = () =>
        page.evaluate(() =>
          window.dispatchEvent(new CustomEvent("noctis-glance-key", { detail: "approve" })),
        );
      await press();
      await page.getByRole("alertdialog", { name: "Confirm approve" }).waitFor();
      assert.ok(await waitingApproval(), "one press must decide nothing");
      await page.screenshot({ path: join(scratch, "glance-confirm.png") });
      await new Promise((resolve) => setTimeout(resolve, 600));
      await press();
      const done = await waitFor(
        readGlance,
        (state) =>
          state.running.length === 0 && state.needs.length === 0 && state.finished.length === 1,
        "the confirmed turn never moved to Finished",
        60_000,
      );
      assert.equal(done.finished[0].id, `turn:${(await turnOf(first.threadId)).id}`);
      assert.match(done.finished[0].text, /Done/);

      // A second ask, and another conversation busy at the same time: two sessions at once.
      await send("e2e-glance-second", "SLOW: ASK: glance second");
      const named = await coreCommand(CORE_URL, "conversation.create_thread", {
        idempotencyKey: "e2e-glance-thread",
        identityId: "vesper",
        title: "Portfolio site rebuild",
      });
      assert.equal(named.status, 200, JSON.stringify(named.body));
      await send(
        "e2e-glance-other",
        "SLOW: STEER: keep me company",
        named.body.id ?? named.body.threadId,
      );
      const busy = await waitFor(
        readGlance,
        (state) => state.needs.length === 1 && state.running.length === 2,
        "two sessions and the second ask never showed together",
        60_000,
      );
      assert.ok(
        busy.running.some((row) => /Portfolio site rebuild/.test(row.text)),
        "the second conversation's session is missing",
      );
      if (process.env.NOCTIS_GLANCE_SHOT !== undefined) {
        mkdirSync(dirname(process.env.NOCTIS_GLANCE_SHOT), { recursive: true });
        await page.waitForTimeout(800);
        await page.screenshot({ path: process.env.NOCTIS_GLANCE_SHOT });
      }

      // Then the panel's network drops while the owner approves elsewhere.
      await context.setOffline(true);
      const cut = await waitFor(
        readGlance,
        (state) => state.level === "reconnecting" || state.level === "offline",
        "the panel never said it had lost Noctis",
        40_000,
      );
      assert.match(cut.banner, /out of date/);
      assert.equal(cut.needs.length, 1, "the last known lists should stay visible, dimmed");

      const second = await waitingApproval();
      await coreCommand(CORE_URL, "authority.confirm", {
        idempotencyKey: "e2e-glance-confirm-2",
        requestId: second.id,
      });
      await waitFor(
        () => coreRead(CORE_URL, "/turns"),
        (read) => read.body.turns.every((turn) => turn.status === "completed"),
        "the turns never finished on the core",
        60_000,
      );

      // Back online: reconciled from a fresh snapshot, not from the events it missed.
      await context.setOffline(false);
      const caughtUp = await waitFor(
        readGlance,
        (state) =>
          state.level === "live" &&
          state.needs.length === 0 &&
          state.running.length === 0 &&
          state.finished.length === 3,
        "the panel did not catch up after the drop",
        40_000,
      );
      assert.equal(caughtUp.banner, "");

      // The core itself restarts: the panel says so, then comes back by itself.
      await stopProcess(core);
      await waitFor(
        readGlance,
        (state) => state.level === "reconnecting" || state.level === "offline",
        "the panel never noticed the core stopped",
        40_000,
      );
      core = startCore();
      await waitForHttp(`${CORE_URL}/health`, "the restarted core", core);
      const back = await waitFor(
        readGlance,
        (state) =>
          state.level === "live" && state.finished.length === 3 && state.todos.length === 3,
        "the panel did not reconnect after the core restarted",
        40_000,
      );
      assert.match(back.status, /Live/);
    },
  );
});
