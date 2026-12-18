import { MAX_ORIGINAL_BYTES, PalaceOriginalSchema } from "@noctis/contracts";
import type { PalaceOriginal } from "@noctis/contracts";
import type { PalaceApi } from "../api.js";

export async function prepareOriginal(file: File, role: PalaceOriginal["role"]) {
  const type = PalaceOriginalSchema.shape.type.safeParse(file.type);
  if (!type.success || file.size === 0)
    throw new Error("Choose a PDF, JPEG, PNG, WebP or MP4 file.");
  if ((type.data === "video/mp4") !== (role === "video"))
    throw new Error("Use Add video for an MP4 and Add artwork for an image.");
  if (file.size > MAX_ORIGINAL_BYTES) throw new Error("Choose a file under 18 MB.");
  const bytes = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  let raw = "";
  for (let i = 0; i < bytes.byteLength; i += 32768)
    raw += String.fromCharCode(...new Uint8Array(bytes.slice(i, i + 32768)));
  return {
    file: PalaceOriginalSchema.parse({ name: file.name, type: type.data, role, hash }),
    upload: { hash, data: btoa(raw) },
  };
}

export async function originalBlob(
  api: PalaceApi,
  id: string,
  file: PalaceOriginal,
  pending?: string,
) {
  const data = pending ?? (await api.original(id, file.hash)).data;
  return new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: file.type });
}

export async function openPages(blob: Blob) {
  if (blob.type === "application/pdf") {
    const [pdf, worker] = await Promise.all([
      import("pdfjs-dist"),
      import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
    ]);
    pdf.GlobalWorkerOptions.workerSrc = worker.default;
    const task = pdf.getDocument({
      data: await blob.arrayBuffer(),
      useWasm: false,
      isOffscreenCanvasSupported: false,
    });
    task.onPassword = () => {
      void task.destroy();
    };
    try {
      const doc = await task.promise;
      return {
        count: doc.numPages,
        close: () => {
          void task.destroy();
        },
        draw: async (page: number, extent: number) => {
          const sheet = await doc.getPage(page);
          const size = sheet.getViewport({ scale: 1 });
          const viewport = sheet.getViewport({ scale: extent / Math.max(size.width, size.height) });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          await sheet.render({ canvas, viewport }).promise;
          sheet.cleanup();
          return canvas;
        },
      };
    } catch (error) {
      void task.destroy();
      throw error;
    }
  }
  const bitmap = await createImageBitmap(blob);
  return {
    count: 1,
    close: () => bitmap.close(),
    draw: (_page: number, extent: number) => {
      const scale = Math.min(1, extent / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return Promise.resolve(canvas);
    },
  };
}
