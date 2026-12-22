/* global Image, WebSocket, caches, document, setTimeout */
// Spicetify extension: tells the Glance panel's local bridge what is playing, with the lyrics
// Spicy Lyrics already stored on this PC. It answers the bridge's ticks and keeps no timer of
// its own, because Chromium slows timers in a minimised window but not socket messages.
(() => {
  // Spicy Lyrics' own lyrics cache; version 7 keeps times in seconds.
  const CACHE = "SpicyLyrics_LyricsStore_g1";
  const CACHE_VERSION = 7;
  const COMMANDS = { play: "play", pause: "pause", next: "next", previous: "back" };
  let socket;
  let current;
  let nextRead = 0;

  const send = (message) => {
    if (socket.readyState === 1) socket.send(JSON.stringify(message));
  };

  function connect() {
    socket = new WebSocket("ws://127.0.0.1:47637/spotify");
    socket.onclose = () => setTimeout(connect, 4000);
    socket.onmessage = ({ data }) => {
      if (data === "start") current = undefined;
      else if (data === "tick") tick();
      else if (Object.hasOwn(COMMANDS, data)) globalThis.Spicetify?.Player?.[COMMANDS[data]]();
    };
  }

  const ms = (seconds) => Math.round(seconds * 1000);
  const timed = (part) =>
    typeof part?.Text === "string" &&
    Number.isFinite(part.StartTime) &&
    Number.isFinite(part.EndTime);

  async function stored(uri) {
    // Lyrics the owner uploaded to Spicy Lyrics come first, as they do there.
    const local = globalThis.SpicyLyrics?.db?.objectStores?.lyricsStore?.manager;
    const uploaded = await local?.get(uri);
    if (uploaded) return uploaded;
    const response = await caches.match("/" + uri.split(":")[2], { cacheName: CACHE });
    const entry = await response?.json();
    return entry?.CacheVersion === CACHE_VERSION ? entry.Content : undefined;
  }

  async function readLyrics(track) {
    const lyrics = await stored(track.uri);
    if (track !== current || !["Line", "Syllable"].includes(lyrics?.Type)) return;
    const lines = lyrics.Content.map((line) => {
      const lead = line.Lead ?? line;
      const parts = (lead.Syllables ?? [lead]).filter(timed);
      return {
        start: ms(lead.StartTime),
        end: ms(lead.EndTime),
        words: parts.map((part, index) => ({
          start: ms(part.StartTime),
          end: ms(part.EndTime),
          text: part.Text + (part.IsPartOfWord || index === parts.length - 1 ? "" : " "),
        })),
      };
    })
      .filter((line) => line.words.length > 0 && line.end > line.start)
      .sort((a, b) => a.start - b.start);
    if (lines.length === 0) return;
    nextRead = Infinity;
    send({ type: "lyrics", uri: track.uri, lines });
  }

  function sendCover(track, image) {
    const hash = /^(?:spotify:image:|https:\/\/i\.scdn\.co\/image\/)([a-f0-9]{40})$/i.exec(
      image,
    )?.[1];
    if (!hash) return;
    const picture = new Image();
    picture.crossOrigin = "anonymous";
    picture.onload = () => {
      if (current !== track) return;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 240;
      canvas.getContext("2d").drawImage(picture, 0, 0, 240, 240);
      send({ type: "cover", uri: track.uri, src: canvas.toDataURL("image/jpeg", 0.85) });
    };
    picture.src = "https://i.scdn.co/image/" + hash;
  }

  function tick() {
    const player = globalThis.Spicetify?.Player;
    const item = player?.data?.item;
    const uri = item?.uri;
    if (!/^spotify:track:[a-zA-Z0-9]{22}$/.test(uri)) {
      if (current !== null) send({ type: "clear" });
      current = null;
      return;
    }
    if (current?.uri !== uri) {
      const meta = item.metadata ?? {};
      current = { uri };
      nextRead = 0;
      send({
        type: "track",
        uri,
        title: item.name || meta.title || "",
        artist: item.artists?.map((artist) => artist.name).join(", ") || meta.artist_name || "",
        album: item.album?.name || meta.album_title || "",
        duration: Math.round(player.getDuration()),
      });
      sendCover(current, meta.image_url || meta.image_large_url || item.album?.images?.[0]?.url);
    }
    send({
      type: "time",
      uri,
      playing: player.isPlaying(),
      position: Math.max(0, Math.round(player.getProgress())),
    });
    // Spicy Lyrics stores a song a moment after it starts, so keep looking until it has.
    if (Date.now() >= nextRead) {
      nextRead = Date.now() + 2000;
      void readLyrics(current).catch(() => undefined);
    }
  }

  connect();
})();
