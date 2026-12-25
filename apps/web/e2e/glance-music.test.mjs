/* global clearInterval, setInterval */
import assert from "node:assert/strict";
import { test } from "node:test";

import { chromium } from "playwright";

import { launchOptions, startProcess, stopProcess, waitFor, waitForHttp } from "./harness.mjs";

const PORT = 4293;
const URL = `http://127.0.0.1:${String(PORT)}/e2e/glance-music.html`;
const BRIDGE = "ws://127.0.0.1:47637/glance";
const ONE = "spotify:track:1111111111111111111111";
const TWO = "spotify:track:2222222222222222222222";
/** Set to a folder to keep a picture of each state for a look. */
const SHOTS = process.env.NOCTIS_GLANCE_SHOTS;

const syllables = (start, ...parts) => {
  const words = parts.map((text, index) => ({
    text,
    start: start + index * 400,
    end: start + index * 400 + 380,
  }));
  return { start, end: words.at(-1).end, words };
};
const LINES = [
  syllables(1_000, "Lan", "terns ", "over ", "the ", "river"),
  syllables(4_000, "Every ", "win", "dow ", "turning ", "gold"),
  syllables(8_000, "Hold ", "the ", "night ", "a ", "little ", "longer"),
  syllables(40_000, "Morning ", "finds ", "us ", "slow"),
];

/** A cover of two colours, drawn in the page so nothing binary is committed. */
const cover = (page, [ground, mark]) =>
  page.evaluate(
    ([one, two]) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 240;
      const context = canvas.getContext("2d");
      context.fillStyle = one;
      context.fillRect(0, 0, 240, 240);
      context.fillStyle = two;
      context.beginPath();
      context.arc(150, 95, 62, 0, 7);
      context.fill();
      return canvas.toDataURL("image/jpeg", 0.85);
    },
    [ground, mark],
  );

test("THE GATE (Glance music): playing, seeking, skipping, pausing, no lyrics and a lost bridge", async () => {
  const web = startProcess(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "apps/web", "--host", "127.0.0.1", "--port", String(PORT)],
    { cwd: process.cwd(), env: process.env },
  );
  let browser;
  let beat;
  try {
    await waitForHttp(URL, "fixture", web);
    browser = await chromium.launch(launchOptions());
    const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "warning" && message.text().includes("aurora")) {
        errors.push(message.text());
      }
    });

    let bridge;
    let calls = 0;
    const commands = [];
    await page.routeWebSocket(BRIDGE, (socket) => {
      calls += 1;
      bridge = socket;
      socket.onMessage((message) => commands.push(message));
    });
    const say = (message) => bridge.send(JSON.stringify(message));
    const time = (uri, position, playing = true) => say({ type: "time", uri, playing, position });
    const shot = async (name) => {
      if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/${name}.png` });
    };
    const lyric = page.locator('.glance-lyrics p[data-place="0"]');
    const sphereBottom = () =>
      page.locator(".glance-sphere").evaluate((sphere) => sphere.getBoundingClientRect().bottom);

    // The glance window starts with music on; no one has to find the button.
    const shell = await browser.newPage();
    let shellCalls = 0;
    await shell.routeWebSocket(BRIDGE, () => (shellCalls += 1));
    await shell.addInitScript(() => {
      globalThis.__noctisWindow = "glance";
      globalThis.ipc = { postMessage: () => undefined };
    });
    await shell.goto(URL);
    await waitFor(
      () => shellCalls,
      (count) => count > 0,
      "the glance window did not start with music on",
    );
    await shell.close();

    // In a browser it is off until the owner asks: no connection is even tried.
    await page.goto(URL);
    await page.getByText("Glance panel music").waitFor();
    await page.waitForTimeout(1_500);
    assert.equal(calls, 0);
    const resting = await sphereBottom();
    await shot("1-off");

    await page.evaluate(() => {
      globalThis.dragged = 0;
      globalThis.__noctisWindow = "glance";
      globalThis.ipc = { postMessage: (said) => (globalThis.dragged += said === "drag" ? 1 : 0) };
    });
    await page.getByRole("button", { name: "Turn on music" }).click();
    await waitFor(
      () => calls,
      (count) => count === 1,
      "the panel never called the bridge",
    );

    // A beat at 120 a minute under everything that follows.
    let frame = 0;
    let loud = 0.75;
    beat = setInterval(() => {
      frame += 1;
      const hit = Math.exp(-(frame % 15) / 4);
      if (loud > 0) {
        say({
          type: "levels",
          low: loud * (0.35 + 0.65 * hit),
          mid: loud * (0.6 + 0.3 * Math.sin(frame / 20)),
          high: loud * (0.3 + 0.7 * Math.exp(-((frame + 7) % 7) / 2)),
          beat: hit,
        });
      }
    }, 33);

    const song = { type: "track", artist: "The Fixtures", duration: 180_000 };
    say({ ...song, uri: ONE, title: "Lanterns" });
    say({ type: "cover", uri: ONE, src: await cover(page, ["#8a1c2c", "#f0a13a"]) });
    say({ type: "lyrics", uri: ONE, lines: LINES });
    time(ONE, 4_100);
    await lyric.getByText("window").waitFor();
    await page
      .getByRole("region", { name: "Now playing" })
      .getByRole("img")
      .or(page.locator(".glance-disc img"))
      .first()
      .waitFor();
    await page.waitForTimeout(700);
    const sung = await lyric
      .locator("[data-sung]")
      .evaluateAll((all) => all.map((word) => word.dataset.sung));
    assert.equal(sung[0], "yes");
    assert.equal(sung.at(-1), "no", `the last word is not lit early: ${sung.join()}`);
    for (let i = 0; i < 12; i += 1) {
      time(ONE, 4_100 + ((i * 250) % 1_900));
      await page.waitForTimeout(250);
    }
    // The beat changes his size. That must not redraw him between frames: each extra draw restarted
    // his clock, and he froze and then jumped.
    const drawn = await page.evaluate(async () => {
      const core = document.querySelector(".noctis-intelligence");
      const next = () => new Promise((done) => globalThis.requestAnimationFrame(done));
      await next();
      const before = Number(core.dataset.coreFrames);
      for (let i = 0; i < 60; i += 1) await next();
      return Number(core.dataset.coreFrames) - before;
    });
    assert.ok(drawn > 0 && drawn <= 62, `60 frames drew him ${String(drawn)} times`);
    await shot("2-playing");
    for (const part of ["a", "b", "c"]) await shot(`2-playing-${part}`);

    // Lyrics keep clear of the footer and of every session, once the orbit has lifted.
    time(ONE, 4_600);
    await page.waitForTimeout(300);
    const clear = await page.evaluate(() => {
      const box = (element) => element.getBoundingClientRect();
      const lines = [
        ...document.querySelectorAll(
          '.glance-lyrics p:is([data-place="-1"], [data-place="0"], [data-place="1"])',
        ),
      ].map(box);
      const cards = [...document.querySelectorAll(".glance-card")].map(box);
      return {
        shown: lines.length,
        footer:
          box(document.querySelector(".glance-list h2")).top -
          Math.max(...lines.map((line) => line.bottom)),
        cards:
          Math.min(...lines.map((line) => line.top)) -
          Math.max(...cards.map((card) => card.bottom)),
      };
    });
    assert.equal(clear.shown, 3);
    assert.ok(clear.footer >= 0, `the lyrics overlap the footer by ${String(-clear.footer)}`);
    assert.ok(clear.cards >= 0, `a session overlaps the lyrics by ${String(-clear.cards)}`);
    assert.ok((await sphereBottom()) < resting - 60, "the sphere drew up to make room");

    // Seeking forward to an interlude clears them; back again brings the line back.
    time(ONE, 20_000);
    await lyric.waitFor({ state: "detached" });
    time(ONE, 8_600);
    await lyric.getByText("night").waitFor();

    // Controls work, and neither they nor the note button move the window.
    await page.locator(".glance-record").hover();
    await page.waitForTimeout(500);
    await shot("3-controls");
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await page.getByRole("button", { name: "Next song" }).click();
    await page.getByRole("button", { name: "Previous song" }).click();
    assert.deepEqual(commands, ["pause", "next", "previous"]);
    assert.equal(await page.evaluate(() => globalThis.dragged), 0);
    await page.mouse.click(1_000, 560);
    assert.equal(await page.evaluate(() => globalThis.dragged), 1, "the glass itself still drags");

    // The next song has no lyrics: new colours, the old words gone, the layout back as it was.
    say({ ...song, uri: TWO, title: "A Rather Long Title for a Song Without Any Words" });
    say({ type: "cover", uri: TWO, src: await cover(page, ["#0f5f5a", "#d9e6f2"]) });
    time(TWO, 1_000);
    time(ONE, 4_600);
    await lyric.waitFor({ state: "detached" });
    // A quiet stretch, and then it breaks.
    loud = 0.22;
    await page.waitForTimeout(13_000);
    assert.ok(Math.abs((await sphereBottom()) - resting) < 26, "the sphere settled back");
    await shot("4-no-lyrics-quiet");
    loud = 1;
    await page.waitForTimeout(900);
    await shot("5-drop");
    await page.waitForTimeout(700);
    await shot("6-drop-later");

    // Paused: the sound stops and the record runs down, but the song is still there.
    loud = 0;
    time(TWO, 30_000, false);
    await page.getByRole("button", { name: "Play", exact: true }).waitFor();
    await page.waitForTimeout(6_000);
    const still = await page.locator(".glance-disc").evaluate((disc) => disc.style.transform);
    await page.waitForTimeout(400);
    const later = await page.locator(".glance-disc").evaluate((disc) => disc.style.transform);
    assert.ok(
      Math.abs(Number.parseFloat(still.slice(7)) - Number.parseFloat(later.slice(7))) < 0.5,
    );
    await shot("7-paused");

    // The bridge goes: the panel is its old self, and it calls again by itself.
    await bridge.close();
    await page.getByRole("region", { name: "Now playing" }).waitFor({ state: "detached" });
    await waitFor(
      () => calls,
      (count) => count === 2,
      "the panel never called the bridge again",
    );
    assert.deepEqual(errors, []);
  } finally {
    clearInterval(beat);
    await browser?.close();
    await stopProcess(web);
  }
});
