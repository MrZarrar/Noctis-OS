import { Music2, Pause, Play, SkipBack, SkipForward } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MutableRefObject,
  type RefObject,
} from "react";

import { shellWindow } from "../shell/host.js";
import {
  focusLine,
  palette,
  parseMusic,
  positionAt,
  resync,
  wordsOf,
  type Clock,
  type Colours,
  type Line,
  type MusicLight,
  type Track,
} from "./music.js";
import "./music.css";
import { onFrame, reducedMotion } from "./ticker.js";

/**
 * What Spotify is playing: a turning record under the clock and the lyrics
 * below the sphere. It listens to a bridge on this PC (`scripts/glance-music`),
 * on in the glance window unless the note button turned it off, and feeds the sound to
 * the aurora and the orbit through `light`.
 */

const SETTING = "noctis.glance.music";
const BRIDGE = "ws://127.0.0.1:47637/glance";
const RETRY_MS = 4_000;

interface Song extends Track {
  playing: boolean;
  cover: string | undefined;
  lines: Line[];
}

/** Turns the cover into a local picture and its colours. Returns a function that lets go of it. */
function readCover(src: string, apply: (url: string, colours: Colours) => void): () => void {
  const bytes = Uint8Array.from(atob(src.slice(src.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
  const image = new Image();
  image.onload = () => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    const context = canvas.getContext("2d");
    if (context === null) return;
    context.drawImage(image, 0, 0, 24, 24);
    apply(url, palette(context.getImageData(0, 0, 24, 24).data));
  };
  image.src = url;
  return () => {
    image.onload = null;
    URL.revokeObjectURL(url);
  };
}

/** Follows the bridge while the panel is on screen; hidden, it hangs up and the bridge goes idle. */
function useBridge(enabled: boolean, light: MutableRefObject<MusicLight>) {
  const [connected, setConnected] = useState(false);
  const [song, setSong] = useState<Song>();
  const clock = useRef<Clock>({ playing: false, position: 0, at: 0 });
  const socket = useRef<WebSocket>();

  useEffect(() => {
    if (!enabled) return;
    let retry = 0;
    let uri: string | undefined;
    let letGo: (() => void) | undefined;

    const clear = (): void => {
      uri = undefined;
      letGo?.();
      letGo = undefined;
      light.current.playing = false;
      light.current.lyrics = false;
      setSong(undefined);
    };
    const receive = (raw: unknown): void => {
      const message = typeof raw === "string" ? parseMusic(raw) : undefined;
      if (message === undefined) return;
      const now = performance.now();
      if (message.type === "levels") {
        light.current.sample = { ...message, at: now };
      } else if (message.type === "clear") {
        clear();
      } else if (message.type === "track") {
        uri = message.uri;
        clock.current = { playing: false, position: 0, at: now };
        light.current.lyrics = false;
        // The old cover stays up until the new one has loaded, so the record never goes blank.
        setSong((song) => ({
          ...message,
          playing: song?.playing ?? false,
          cover: song?.cover,
          lines: [],
        }));
      } else if (message.uri !== uri) {
        return;
      } else if (message.type === "time") {
        const { playing, position } = message;
        clock.current = resync(clock.current, playing, position, now);
        light.current.playing = playing;
        setSong((song) =>
          song === undefined || song.playing === playing ? song : { ...song, playing },
        );
      } else if (message.type === "lyrics") {
        light.current.lyrics = message.lines.length > 0;
        setSong((song) => song && { ...song, lines: message.lines });
      } else {
        const before = letGo;
        const cancel = readCover(message.src, (cover, colours) => {
          before?.();
          light.current.colours = colours;
          setSong((song) => song && { ...song, cover });
        });
        letGo = () => {
          before?.();
          cancel();
        };
      }
    };
    const hangUp = (): void => {
      window.clearTimeout(retry);
      const old = socket.current;
      socket.current = undefined;
      if (old !== undefined) {
        old.onclose = old.onopen = old.onmessage = null;
        old.close();
      }
      setConnected(false);
      clear();
    };
    const open = (): void => {
      hangUp();
      if (document.hidden) return;
      const next = new WebSocket(BRIDGE);
      socket.current = next;
      next.onopen = () => setConnected(true);
      next.onmessage = (event) => receive(event.data);
      next.onclose = () => {
        hangUp();
        retry = window.setTimeout(open, RETRY_MS);
      };
    };
    open();
    document.addEventListener("visibilitychange", open);
    return () => {
      document.removeEventListener("visibilitychange", open);
      hangUp();
    };
  }, [enabled, light]);

  const control = (command: string): void => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(command);
  };
  return { connected, song, clock, control };
}

/** Runs with the panel's clock, or a few times a second when motion is reduced: a song still moves on. */
function useFrame(frame: (delta: number) => void): void {
  const latest = useRef(frame);
  useEffect(() => {
    latest.current = frame;
  });
  useEffect(() => {
    const stop = onFrame((_, delta) => latest.current(delta));
    const slow = reducedMotion() ? window.setInterval(() => latest.current(0), 200) : 0;
    return () => {
      stop();
      window.clearInterval(slow);
    };
  }, []);
}

const minutes = (value: number): string => {
  const seconds = Math.max(0, Math.floor(value / 1_000));
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
};

function Toggle({
  enabled,
  waiting,
  onToggle,
}: {
  enabled: boolean;
  waiting: string | undefined;
  onToggle: () => void;
}): JSX.Element {
  const label = enabled ? "Turn off music" : "Turn on music";
  return (
    <button
      type="button"
      className="glance-music-toggle"
      aria-pressed={enabled}
      aria-label={label}
      title={waiting ?? label}
      onClick={onToggle}
    >
      <Music2 size={16} />
    </button>
  );
}

/** One turn of the record, in seconds. A real one takes 1.8, which is busy in the corner of an eye. */
const TURN_SECONDS = 7;

function Player({
  song,
  clock,
  control,
  toggle,
}: {
  song: Song;
  clock: RefObject<Clock>;
  control: (command: string) => void;
  toggle: JSX.Element;
}): JSX.Element {
  const hostRef = useRef<HTMLElement>(null);
  const discRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLProgressElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const turn = useRef({ angle: 0, speed: 0 });

  useFrame((delta) => {
    const now = clock.current!;
    const position = Math.min(positionAt(now, performance.now()), song.duration);
    // It spins up and runs down like a deck, rather than stopping dead.
    const spin = turn.current;
    spin.speed += ((now.playing ? 1 : 0) - spin.speed) * (1 - Math.exp(-delta / 0.7));
    spin.angle = (spin.angle + (delta * spin.speed * 360) / TURN_SECONDS) % 360;
    if (discRef.current !== null) {
      discRef.current.style.transform = `rotate(${spin.angle.toFixed(2)}deg)`;
    }
    const share = song.duration > 0 ? position / song.duration : 0;
    hostRef.current?.style.setProperty("--played", share.toFixed(4));
    if (barRef.current !== null) barRef.current.value = share;
    const text = `${minutes(position)} / ${minutes(song.duration)}`;
    if (timeRef.current !== null && timeRef.current.textContent !== text) {
      timeRef.current.textContent = text;
    }
  });

  return (
    <section
      ref={hostRef}
      aria-label="Now playing"
      className="glance-player"
      data-playing={song.playing}
    >
      <div className="glance-record">
        <div ref={discRef} className="glance-disc">
          {song.cover !== undefined && (
            <img key={song.cover} src={song.cover} alt="" draggable={false} />
          )}
        </div>
      </div>
      {/* Keyed by song, so the title shows itself for a few seconds when the song changes. */}
      <div key={song.uri} className="glance-song">
        <strong>{song.title}</strong>
        <span>{song.artist}</span>
        <div className="glance-song-more">
          <progress ref={barRef} aria-label="Song progress" max={1} />
          <div className="glance-controls">
            <button type="button" aria-label="Previous song" onClick={() => control("previous")}>
              <SkipBack size={17} fill="currentColor" />
            </button>
            <button
              type="button"
              aria-label={song.playing ? "Pause" : "Play"}
              onClick={() => control(song.playing ? "pause" : "play")}
            >
              {song.playing ? (
                <Pause size={20} fill="currentColor" />
              ) : (
                <Play size={20} fill="currentColor" />
              )}
            </button>
            <button type="button" aria-label="Next song" onClick={() => control("next")}>
              <SkipForward size={17} fill="currentColor" />
            </button>
            <span ref={timeRef} />
            {toggle}
          </div>
        </div>
      </div>
    </section>
  );
}

/** Roughly how wide a line is, in letters. Chinese, Japanese and Korean letters are twice as wide. */
const widthOf = (text: string): number =>
  [...text].reduce((sum, letter) => sum + (letter.codePointAt(0)! > 0x2e80 ? 2 : 1), 0);
const RIGHT_TO_LEFT = /[֐-ࣿיִ-ﻼ]/;

function Lyric({ line, place }: { line: Line; place: number }): JSX.Element {
  const words = useMemo(() => wordsOf(line), [line]);
  const text = words.map((word) => word.map((part) => part.text).join("")).join(" ");
  const rtl = RIGHT_TO_LEFT.test(text);
  return (
    <p
      data-place={place}
      data-rtl={rtl}
      dir={rtl ? "rtl" : "ltr"}
      aria-hidden={place !== 0}
      style={{ "--letters": Math.max(18, widthOf(text)) } as CSSProperties}
    >
      {words.map((word, index) => (
        <span key={index}>
          <span className="glance-word">
            {word.map((part, at) => (
              <span key={at} data-from={part.start} data-to={part.end}>
                {part.text}
              </span>
            ))}
          </span>{" "}
        </span>
      ))}
    </p>
  );
}

function Lyrics({ lines, clock }: { lines: Line[]; clock: RefObject<Clock> }): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<number>();

  useFrame(() => {
    const now = clock.current!;
    const position = positionAt(now, performance.now());
    setFocus(now.playing ? focusLine(lines, position) : undefined);
    for (const part of hostRef.current?.querySelectorAll<HTMLElement>("[data-from]") ?? []) {
      const from = Number(part.dataset.from);
      const to = Math.max(from + 60, Number(part.dataset.to));
      const lit = Math.min(1, Math.max(0, (position - from) / (to - from))).toFixed(3);
      if (part.style.getPropertyValue("--lit") === lit) continue;
      part.style.setProperty("--lit", lit);
      part.parentElement!.dataset.sung =
        lit === "0.000" && part.previousElementSibling === null
          ? "no"
          : lit === "1.000"
            ? "yes"
            : "now";
    }
  });

  // Two each side: the outer pair is invisible, so a line fades in and out where it stands.
  const first = Math.max(0, (focus ?? 0) - 2);
  return (
    <div
      ref={hostRef}
      role="group"
      aria-label="Lyrics"
      className="glance-lyrics"
      data-resting={focus === undefined}
    >
      {focus !== undefined &&
        lines
          .slice(first, focus + 3)
          .map((line, index) => (
            <Lyric key={first + index} line={line} place={first + index - focus} />
          ))}
    </div>
  );
}

export function Music({ light }: { light: MutableRefObject<MusicLight> }): JSX.Element {
  const [enabled, setEnabled] = useState(() => {
    // Running the setup was the opt-in, so the glance window starts with it on; a browser tab does not.
    const saved = localStorage.getItem(SETTING);
    return saved === null ? shellWindow() === "glance" : saved === "on";
  });
  const { connected, song, clock, control } = useBridge(enabled, light);
  const toggle = (
    <Toggle
      enabled={enabled}
      waiting={
        !enabled || song !== undefined
          ? undefined
          : connected
            ? "Music is on. Waiting for a song in Spotify."
            : "Music is on. Waiting for the music bridge on this PC."
      }
      onToggle={() => {
        localStorage.setItem(SETTING, enabled ? "off" : "on");
        setEnabled(!enabled);
      }}
    />
  );
  if (!enabled || song === undefined) return toggle;
  return (
    <>
      <Player song={song} clock={clock} control={control} toggle={toggle} />
      <Lyrics key={song.uri} lines={song.lines} clock={clock} />
    </>
  );
}
