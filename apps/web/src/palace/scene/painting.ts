import * as T from "three";
import type { PalaceEntry } from "@noctis/contracts";
import type { RoomId } from "./rooms.js";
import { ROOMS } from "./rooms.js";

export function randomSource(seed = 52) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}
export function paint(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext("2d")!);
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
export function halo() {
  return paint(128, 128, (c) => {
    const g = c.createRadialGradient(64, 64, 0, 64, 64, 64);
    for (const [t, a] of [
      [0, 1],
      [0.08, 0.74],
      [0.25, 0.31],
      [0.6, 0.08],
      [1, 0],
    ] as const)
      g.addColorStop(t, "rgba(255,255,255," + a + ")");
    c.fillStyle = g;
    c.fillRect(0, 0, 128, 128);
  });
}
export function sky(room: RoomId) {
  const random = randomSource();
  return paint(1024, 1024, (c) => {
    const g = c.createLinearGradient(0, 0, 0, 1000);
    g.addColorStop(0, "#10224d");
    g.addColorStop(0.51, room === "french" ? "#c69078" : "#4981a0");
    g.addColorStop(0.83, "#f6bc7b");
    g.addColorStop(1, "#313042");
    c.fillStyle = g;
    c.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 1600; i++) {
      const x = random() * 1024,
        y = random() * 740,
        size = random() ** 6 * 2 + 0.45;
      c.fillStyle = "rgba(255,249,217," + random() + ")";
      c.fillRect(x, y, size, size);
    }
    c.fillStyle = "#ffefcb";
    c.shadowColor = "#ffefcb";
    c.shadowBlur = 80;
    c.beginPath();
    c.arc(512, 345, 121, 0, Math.PI * 2);
    c.fill();
    c.fill();
    c.shadowBlur = 0;
    for (let i = 0; i < 480; i++) {
      const x = random() * 1050,
        y = random() * 470 + 335;
      c.fillStyle = "rgba(254,225,195," + random() * 0.08 + ")";
      c.beginPath();
      c.ellipse(x, y, random() * 184, random() * 7, -0.08, 0, Math.PI * 2);
      c.fill();
    }
    for (let i = 0; i < 5; i++) {
      c.fillStyle = ["#857c80", "#655d6a", "#424458", "#263449", "#111f33"][i]!;
      c.beginPath();
      c.moveTo(0, 1024);
      for (let x = 0; x <= 1030; x += 6)
        c.lineTo(
          x,
          668 + i * 63 + Math.sin(x * 0.02 + i) * 34 + Math.sin(x * 0.008 - i) * 53 + random() * 15,
        );
      c.lineTo(1030, 1024);
      c.fill();
    }
  });
}
export function marble() {
  const rand = randomSource();
  return paint(1024, 1024, (c) => {
    c.fillStyle = "#283039";
    c.fillRect(0, 0, 1024, 1024);
    for (let i = 0; i < 340; i++) {
      c.strokeStyle = "rgba(186,195,179," + rand() * 0.16 + ")";
      c.lineWidth = rand() * 1.6;
      let y = rand() * 1280 - 480;
      c.beginPath();
      c.moveTo(0, y);
      for (let x = 0; x <= 1024; x += 6) {
        y += rand() * 12 - 3;
        c.lineTo(x, y + Math.sin(x / 60 + i) * 27);
      }
      c.stroke();
    }
    for (let i = 0; i < 4; i++)
      for (let j = 0; j < 4; j++) {
        c.lineWidth = 3;
        c.strokeStyle = "#10151b";
        c.strokeRect(i * 256, j * 256, 256, 256);
        c.lineWidth = 1;
        c.strokeStyle = "#978062";
        c.strokeRect(i * 256 + 3, j * 256 + 3, 250, 250);
        c.fillStyle = "#af8550";
        c.beginPath();
        c.moveTo(i * 256 - 14, j * 256);
        c.lineTo(i * 256, j * 256 + 14);
        c.lineTo(i * 256 + 14, j * 256);
        c.lineTo(i * 256, j * 256 - 14);
        c.fill();
      }
  });
}
export function cover(room: RoomId, entry?: PalaceEntry) {
  const dark = !entry || entry.kind === "book" || entry.kind === "film" || entry.kind === "show";
  const accent = "#" + ROOMS[room].color.toString(16).padStart(6, "0");
  return paint(512, 704, (c) => {
    const rand = randomSource();
    const g = c.createLinearGradient(0, 0, 504, 668);
    g.addColorStop(0, dark ? accent : "#fff3d6");
    g.addColorStop(1, dark ? "#121421" : "#c7ad82");
    c.fillStyle = g;
    c.fillRect(0, 0, 512, 704);
    for (let i = 0; i < 36000; i++) {
      c.fillStyle = rand() > 0.5 ? "#fff2" : "#0002";
      c.fillRect(rand() * 512, rand() * 704, rand() * 5, 1);
    }
    c.strokeStyle = dark ? "#dfbc7c" : "#76542d";
    c.fillStyle = dark ? "#ffdc99" : "#34281b";
    c.lineWidth = 4;
    c.strokeRect(25, 25, 462, 654);
    c.lineWidth = 1;
    c.strokeRect(33, 33, 446, 638);
    c.save();
    c.translate(256, 135);
    for (let i = 0; i < 12; i++) {
      c.rotate(Math.PI / 6);
      c.beginPath();
      c.ellipse(0, -25, 10, 35, 0, 0, Math.PI * 2);
      c.stroke();
    }
    c.restore();
    c.textAlign = "center";
    function lines(text: string, y: number, height: number, limit: number) {
      let line = "";
      for (const word of text.split(/\s+/)) {
        if (c.measureText(line + " " + word).width > 390 && line) {
          c.fillText(line, 256, y, 390);
          y += height;
          line = "";
          if (y > limit) return;
        }
        line += (line ? " " : "") + word;
      }
      if (line) c.fillText(line, 256, y, 390);
    }
    c.font = "44px Georgia";
    lines(entry?.title ?? entry?.body.slice(0, 74) ?? ROOMS[room].name, 285, 51, 400);
    c.font = "italic 26px Georgia";
    lines((entry?.author || entry?.transcript || entry?.body || "").slice(0, 126), 480, 33, 610);
  });
}
