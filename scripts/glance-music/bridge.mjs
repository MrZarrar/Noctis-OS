/* global AbortController, AbortSignal, URL, URLSearchParams, clearInterval, clearTimeout, console, fetch, setInterval, setTimeout */
// The Glance panel's music bridge, on this PC only. It joins the panel to the Spicetify
// extension and to the audio helper, and stores nothing. The core never sees any of it.
//
//   node bridge.mjs <Noctis address> [--lrclib]
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

import { WebSocketServer } from "ws";

const SPOTIFY = "https://xpui.app.spotify.com";
const TRACK = /^spotify:track:[A-Za-z0-9]{22}$/;
const COMMANDS = ["play", "pause", "next", "previous"];
const TICK_MS = 200;
/** How long Spicy Lyrics has to store a song before LRCLIB is asked. */
const LRCLIB_AFTER_MS = 5000;

/** LRC text as timed lines, each one ending where the next begins. */
export function lrc(text, duration) {
  const stamps = [];
  for (const line of text.split(/\r?\n/)) {
    const stamp = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
    const words = line.replace(stamp, "").trim();
    for (const [, minutes, seconds] of line.matchAll(stamp)) {
      const start = Math.round((Number(minutes) * 60 + Number(seconds)) * 1000);
      if (start < duration) stamps.push({ start, text: words });
    }
  }
  stamps.sort((a, b) => a.start - b.start);
  return stamps
    .map(({ start, text }, index) => {
      const end = Math.min(stamps[index + 1]?.start ?? duration, start + 10_000);
      return { start, end, words: [{ start, end, text }] };
    })
    .filter((line) => line.words[0].text !== "" && line.end > line.start);
}

async function fromLrclib(track, signal) {
  const query = new URLSearchParams({
    artist_name: track.artist,
    track_name: track.title,
    album_name: track.album ?? "",
    duration: String(Math.round(track.duration / 1000)),
  });
  const response = await fetch(`https://lrclib.net/api/get?${query}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  });
  if (!response.ok) return [];
  const { syncedLyrics } = await response.json();
  return syncedLyrics ? lrc(syncedLyrics, track.duration) : [];
}

export function listen({ origin, port = 47637, audio = true, lrclib = false }) {
  let player;
  let panel;
  let track;
  let lookup;
  let ticking;
  let helper;
  let retry;

  const send = (client, text) => {
    if (client?.readyState === 1 && client.bufferedAmount < 1024 * 1024) client.send(text);
  };

  function startAudio() {
    if (!audio) return;
    const child = spawn(fileURLToPath(new URL("./noctis-levels.exe", import.meta.url)), [], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "inherit"],
    });
    helper = child;
    createInterface({ input: child.stdout }).on("line", (line) => send(panel, line));
    child.on("error", () => console.warn("noctis-levels.exe is missing: run build.cmd first"));
    child.on("exit", () => {
      if (helper === child) retry = setTimeout(startAudio, 5000);
    });
  }
  function stopAudio() {
    clearTimeout(retry);
    const child = helper;
    helper = undefined;
    child?.kill();
  }

  function forget() {
    lookup?.abort();
    track = undefined;
  }
  function askLrclib(song) {
    lookup = new AbortController();
    const { signal } = lookup;
    const timer = setTimeout(() => {
      fromLrclib(song, signal).then(
        (lines) => {
          if (lines.length > 0 && !signal.aborted) {
            send(panel, JSON.stringify({ type: "lyrics", uri: song.uri, lines }));
          }
        },
        () => undefined, // No match or no network: the song plays without lyrics.
      );
    }, LRCLIB_AFTER_MS);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  }

  function fromSpotify(raw) {
    let message;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (message?.type === "clear") forget();
    else if (!TRACK.test(message?.uri)) return;
    else if (message.type === "track") {
      forget();
      track = message;
      if (lrclib) askLrclib(message);
    } else if (message.uri !== track?.uri) return;
    else if (message.type === "lyrics") lookup?.abort();
    else if (message.type !== "time" && message.type !== "cover") return;
    send(panel, raw);
  }

  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 512 * 1024,
    perMessageDeflate: false,
  });
  const server = createServer((_, response) => response.writeHead(404).end());
  server.on("upgrade", (request, socket, head) => {
    const from = request.headers.origin;
    const spotify = request.url === "/spotify" && from === SPOTIFY;
    const glance = request.url === "/glance" && from === origin;
    if (!spotify && !glance) return socket.destroy();
    sockets.handleUpgrade(request, socket, head, (client) => {
      client.on("error", () => client.terminate());
      // A reload can connect before its old socket is seen to close, so the newest one wins.
      if (spotify) {
        player?.terminate();
        player = client;
        client.on("message", (raw) => fromSpotify(raw.toString()));
        client.on("close", () => {
          if (player !== client) return;
          player = undefined;
          forget();
          send(panel, '{"type":"clear"}');
        });
      } else {
        const before = panel;
        panel = client;
        before?.terminate();
        client.on("message", (raw) => {
          if (COMMANDS.includes(raw.toString())) send(player, raw.toString());
        });
        client.on("close", () => {
          if (panel !== client) return;
          panel = undefined;
          clearInterval(ticking);
          forget();
          stopAudio();
        });
        if (before === undefined) {
          ticking = setInterval(() => send(player, "tick"), TICK_MS);
          startAudio();
        }
      }
      if (panel !== undefined) send(player, "start");
    });
  });
  server.on("close", () => {
    clearInterval(ticking);
    stopAudio();
  });
  process.once("exit", stopAudio);
  return server.listen(port, "127.0.0.1");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  listen({ origin: new URL(process.argv[2]).origin, lrclib: process.argv.includes("--lrclib") });
  // Started by the node agent, it leaves with it.
  process.on("disconnect", () => process.exit());
}
