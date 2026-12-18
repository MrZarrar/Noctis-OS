import { chord } from "./win32.js";

/** One command line from the agent. Coordinates are screenshot pixels; #N is a listed control. */
export type Step =
  | {
      action: "click";
      at: { x: number; y: number } | { n: number };
      button: "left" | "right" | "middle";
      count: number;
    }
  | { action: "move"; x: number; y: number }
  | { action: "scroll"; x: number; y: number; notches: number }
  | { action: "type"; text: string; into?: number }
  | { action: "press"; keys: string[] }
  | { action: "wait"; ms: number }
  | { action: "open"; target: string };

export const GRAMMAR = `click X Y [right|middle] [x2] | click #N | double X Y | double #N | press #N (presses a listed button without moving the pointer) | type "text" | type #N "text" (clicks #N first) | press KEY[+KEY] (ctrl+s, enter, alt+tab) | scroll X Y N (N notches, negative is up) | move X Y | wait MS | open "chrome" | open "https://..."`;

const quoted = (rest: string): string | undefined => {
  const match = /^"((?:[^"\\]|\\.)*)"$/.exec(rest.trim());
  if (!match) return undefined;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return undefined;
  }
};
const integer = (value: string | undefined) =>
  value !== undefined && /^-?\d+$/.test(value) ? Number(value) : undefined;

/** Parse one line, or throw with what is wrong. */
export function parseLine(input: string): Step {
  const line = input.trim();
  const [verb = "", ...words] = line.split(/\s+/);
  const command = verb.toLowerCase();
  const rest = line.slice(verb.length).trim();
  const element = /^#(\d+)$/.exec(words[0] ?? "");

  if (command === "click" || command === "double") {
    const at = element
      ? { n: Number(element[1]) }
      : integer(words[0]) !== undefined && integer(words[1]) !== undefined
        ? { x: integer(words[0])!, y: integer(words[1])! }
        : undefined;
    if (!at) throw new Error(`${command} needs X Y or #N`);
    const options = words.slice(element ? 1 : 2).map((w) => w.toLowerCase());
    const button = options.find((w) => w === "right" || w === "middle") ?? "left";
    const times = options.map((w) => /^x(\d)$/.exec(w)?.[1]).find((n) => n !== undefined);
    if (options.some((w) => w !== button && !/^x\d$/.test(w) && w !== "left"))
      throw new Error(`unknown ${command} option`);
    return {
      action: "click",
      at,
      button,
      count: command === "double" ? 2 : Math.min(3, Math.max(1, Number(times ?? 1))),
    };
  }
  if (command === "press" && element) {
    if (words.length !== 1) throw new Error("press #N takes nothing else");
    return { action: "click", at: { n: Number(element[1]) }, button: "left", count: 1 };
  }
  if (command === "press") {
    const keys = chord(rest);
    if (!keys) throw new Error(`unknown key in "${rest}"`);
    return { action: "press", keys };
  }
  if (command === "type") {
    const into = element ? Number(element[1]) : undefined;
    const text = quoted(element ? rest.slice(words[0]!.length) : rest);
    if (text === undefined) throw new Error('type needs "text" in double quotes');
    if (text.length > 2000) throw new Error("type at most 2000 characters at a time");
    return into === undefined ? { action: "type", text } : { action: "type", text, into };
  }
  if (command === "scroll") {
    const [x, y, notches] = words.map(integer);
    if (x === undefined || y === undefined || notches === undefined || words.length !== 3)
      throw new Error("scroll needs X Y N");
    return { action: "scroll", x, y, notches: Math.max(-30, Math.min(30, notches)) };
  }
  if (command === "move") {
    const [x, y] = words.map(integer);
    if (x === undefined || y === undefined || words.length !== 2) throw new Error("move needs X Y");
    return { action: "move", x, y };
  }
  if (command === "wait") {
    const ms = integer(words[0]);
    if (ms === undefined || ms < 0 || words.length !== 1) throw new Error("wait needs MS");
    return { action: "wait", ms: Math.min(ms, 10_000) };
  }
  if (command === "open") {
    const target = quoted(rest);
    if (!target) throw new Error('open needs "name" in double quotes');
    return { action: "open", target };
  }
  throw new Error(`unknown command "${verb}"`);
}
