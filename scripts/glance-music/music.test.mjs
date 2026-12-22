/* global URL, setImmediate */
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import WebSocket from "ws";

import { listen, lrc } from "./bridge.mjs";

const id = "1234567890123456789012";
const uri = `spotify:track:${id}`;
const other = "spotify:track:abcdefghijklmnopqrstuv";
const origin = "https://core.example";
const extension = readFileSync(new URL("./noctis-glance.js", import.meta.url), "utf8");
const settled = () => new Promise((resolve) => setImmediate(resolve));
const types = (messages) => messages.map((message) => message.type);

function spotify(entry) {
  const sent = [];
  const calls = [];
  const item = { uri, name: "Sample", artists: [{ name: "Singer" }], metadata: {} };
  const Player = {
    data: { item },
    isPlaying: () => true,
    getProgress: () => 1250.4,
    getDuration: () => 10000,
    next: () => calls.push("next"),
  };
  let socket;
  runInNewContext(extension, {
    Spicetify: { Player },
    WebSocket: class {
      constructor() {
        socket = this;
        this.readyState = 1;
      }
      send(text) {
        sent.push(JSON.parse(text));
      }
    },
    caches: {
      match: async (path, { cacheName }) =>
        path === `/${id}` && cacheName === "SpicyLyrics_LyricsStore_g1"
          ? { json: async () => entry }
          : undefined,
    },
  });
  return { sent, item, calls, say: (data) => socket.onmessage({ data }) };
}

test("the extension sends the song and the stored Spicy Lyrics syllables, and drops them on a skip", async () => {
  const lead = {
    StartTime: 1,
    EndTime: 3,
    Syllables: [
      { Text: "Mu", StartTime: 1, EndTime: 1.4, IsPartOfWord: true },
      { Text: "sic", StartTime: 1.4, EndTime: 2, IsPartOfWord: false },
      { Text: "here", StartTime: 2, EndTime: 3, IsPartOfWord: false },
    ],
  };
  const { sent, item, calls, say } = spotify({
    CacheVersion: 7,
    Content: { uri, Type: "Syllable", Content: [{ Type: "Vocal", Lead: lead }] },
  });
  say("start");
  assert.equal(sent.length, 0, "it only speaks when asked");
  say("tick");
  await settled();
  assert.deepEqual(types(sent), ["track", "time", "lyrics"]);
  assert.equal(sent[1].position, 1250);
  const [line] = sent[2].lines;
  assert.equal(line.words.map((word) => word.text).join(""), "Music here");
  assert.equal(line.words[1].start, 1400);
  assert.equal(line.end, 3000);

  say("next");
  say("constructor");
  assert.deepEqual(calls, ["next"]);

  item.uri = other;
  say("tick");
  await settled();
  assert.equal(sent.findLast((message) => message.type === "track").uri, other);
  assert.equal(sent.filter((message) => message.type === "lyrics").length, 1);

  item.uri = "spotify:episode:abcdefghijklmnopqrstuv";
  say("tick");
  say("tick");
  assert.deepEqual(types(sent.slice(-2)), ["time", "clear"], "a podcast clears the song once");
});

test("the extension ignores untimed lyrics and cache formats it does not know", async () => {
  const line = { Type: "Vocal", Text: "Hello", StartTime: 1, EndTime: 2 };
  for (const entry of [
    { CacheVersion: 8, Content: { Type: "Line", Content: [line] } },
    { CacheVersion: 7, Content: { Type: "Static", Lines: [{ Text: "Hello" }] } },
    { CacheVersion: 7, Content: false },
  ]) {
    const { sent, say } = spotify(entry);
    say("tick");
    await settled();
    assert.deepEqual(types(sent), ["track", "time"]);
  }
});

test(
  "the bridge admits only Spotify and Noctis, passes only playback commands, and follows reloads",
  { timeout: 10_000 },
  async (t) => {
    const server = listen({ origin, port: 0, audio: false });
    await once(server, "listening");
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const open = (path, from) => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}${path}`, {
        origin: from,
      });
      const messages = [];
      socket.on("message", (raw) => messages.push(raw.toString()));
      t.after(() => socket.terminate());
      return {
        socket,
        next: async (wanted) => {
          for (;;) {
            const index = messages.findIndex(wanted);
            if (index >= 0) return messages.splice(0, index + 1).at(-1);
            await once(socket, "message");
          }
        },
      };
    };

    for (const [path, from] of [
      ["/glance", "https://other.example"],
      ["/spotify", origin],
      ["/glance", undefined],
    ]) {
      await assert.rejects(once(open(path, from).socket, "open"));
    }

    const player = open("/spotify", "https://xpui.app.spotify.com");
    await once(player.socket, "open");
    const panel = open("/glance", origin);
    await player.next((text) => text === "start");
    await player.next((text) => text === "tick");
    panel.socket.send("run");
    panel.socket.send("pause");
    assert.equal(await player.next((text) => text !== "tick"), "pause");

    const say = (message) => player.socket.send(JSON.stringify(message));
    say({ type: "track", uri, title: "Sample", artist: "Singer", duration: 20000 });
    say({ type: "time", uri: other, playing: true, position: 1 });
    say({ type: "time", uri, playing: true, position: 5 });
    assert.match(await panel.next(() => true), /"title":"Sample"/);
    assert.match(await panel.next(() => true), /"position":5/);

    const reloaded = open("/glance", origin);
    await player.next((text) => text === "start");
    if (panel.socket.readyState !== WebSocket.CLOSED) await once(panel.socket, "close");
    await player.next((text) => text === "tick");
    player.socket.close();
    await reloaded.next((text) => text === '{"type":"clear"}');
  },
);

test("the LRCLIB fallback parses line times and repeated verses", () => {
  const lines = lrc("[00:01.25][00:04.100]Again\n[00:02.50]Hello", 6000);
  assert.deepEqual(
    lines.map((line) => [line.start, line.end]),
    [
      [1250, 2500],
      [2500, 4100],
      [4100, 6000],
    ],
  );
});
