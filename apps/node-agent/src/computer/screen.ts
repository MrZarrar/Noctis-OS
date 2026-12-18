import { createRequire } from "node:module";
import { crc32, deflateSync } from "node:zlib";

/**
 * A PNG of the primary screen, longest side at most 1440 px, through GDI with koffi.
 * Opensky (saadkamal/opensky@4c1b65e) captures with a PowerShell System.Drawing script; Windows
 * Defender blocks that script as malicious on the owner's PC, so this is GDI directly: the same
 * scaling (longest side 1440) without a script.
 */

type Fn = (...args: unknown[]) => unknown;

/** The size of the screenshot for a screen. */
export function fit(width: number, height: number) {
  const scale = Math.min(1, 1440 / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** BGRA rows, top-down, to an RGB PNG. */
export function png(bgra: Buffer, width: number, height: number): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      const to = row + 1 + x * 3;
      raw[to] = bgra[from + 2]!;
      raw[to + 1] = bgra[from + 1]!;
      raw[to + 2] = bgra[from]!;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8); // bit depth
  header.writeUInt8(2, 9); // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

let gdi:
  ((width: number, height: number) => { png: Buffer; width: number; height: number }) | undefined;

/** Capture the primary screen, given its size in physical pixels (from win32().screen()). */
export function captureScreen(screen: { width: number; height: number }) {
  if (gdi === undefined) {
    const koffi = createRequire(import.meta.url)("koffi") as {
      load(path: string): { func(signature: string): Fn };
    };
    const user = koffi.load("user32.dll");
    const g = koffi.load("gdi32.dll");
    const getDC = user.func("void *GetDC(void *)");
    const releaseDC = user.func("int ReleaseDC(void *, void *)");
    const memoryDC = g.func("void *CreateCompatibleDC(void *)");
    const bitmap = g.func("void *CreateCompatibleBitmap(void *, int, int)");
    const select = g.func("void *SelectObject(void *, void *)");
    const mode = g.func("int SetStretchBltMode(void *, int)");
    const origin = g.func("int SetBrushOrgEx(void *, int, int, void *)");
    const stretch = g.func(
      "int StretchBlt(void *, int, int, int, int, void *, int, int, int, int, uint32_t)",
    );
    const bits = g.func(
      "int GetDIBits(void *, void *, uint32_t, uint32_t, void *, void *, uint32_t)",
    );
    const remove = g.func("int DeleteObject(void *)");
    const removeDC = g.func("int DeleteDC(void *)");
    gdi = (width, height) => {
      const size = fit(width, height);
      const source = getDC(null);
      const target = memoryDC(source);
      const image = bitmap(source, size.width, size.height);
      try {
        select(target, image);
        mode(target, 4); // HALFTONE: smooth downscale
        origin(target, 0, 0, null);
        // SRCCOPY | CAPTUREBLT, so layered windows are in the picture.
        if (
          !stretch(target, 0, 0, size.width, size.height, source, 0, 0, width, height, 0x40cc0020)
        )
          throw new Error("Windows could not capture the screen");
        const info = Buffer.alloc(44); // BITMAPINFOHEADER + one colour
        info.writeUInt32LE(40, 0);
        info.writeInt32LE(size.width, 4);
        info.writeInt32LE(-size.height, 8); // top-down rows
        info.writeUInt16LE(1, 12);
        info.writeUInt16LE(32, 14);
        const pixels = Buffer.alloc(size.width * size.height * 4);
        if (!bits(target, image, 0, size.height, pixels, info, 0))
          throw new Error("Windows could not read the screen");
        return { png: png(pixels, size.width, size.height), ...size };
      } finally {
        remove(image);
        removeDC(target);
        releaseDC(null, source);
      }
    };
  }
  return gdi(screen.width, screen.height);
}
