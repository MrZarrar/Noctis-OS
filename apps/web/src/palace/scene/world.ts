import * as T from "three";
import type { PalaceEntry } from "@noctis/contracts";
import type { PalaceApi } from "../api.js";
import { buildHall } from "./architecture.js";
import { cameraPose, exhibitPose } from "./camera.js";
import { cover, paint } from "./painting.js";
import { openPages, originalBlob } from "./originals.js";
import { ROOMS } from "./rooms.js";
import type { RoomId } from "./rooms.js";

export interface Exhibit {
  room: RoomId;
  entry?: PalaceEntry;
  label: string;
}
const gold = 0xdba956;
function dispose(root: T.Object3D) {
  const materials = new Set<T.Material>();
  root.traverse((obj) => {
    if (obj instanceof T.InstancedMesh) obj.dispose();
    if (obj instanceof T.Mesh || obj instanceof T.Points || obj instanceof T.Sprite) {
      (obj.geometry as T.BufferGeometry).dispose();
      const material = obj.material as T.Material;
      materials.add(material);
    }
  });
  for (const mat of materials) {
    if ("map" in mat && mat.map instanceof T.Texture) mat.map.dispose();
    mat.dispose();
  }
  root.clear();
}
function stand(item: Exhibit, index: number, count: number) {
  const group = new T.Group();
  const { x, z, angle } = exhibitPose(index, count);
  group.position.set(x, 0, z);
  group.rotation.y = angle;
  const accent = ROOMS[item.room].color;
  function place(geo: T.BufferGeometry, color: number, x: number, y: number, z: number) {
    const mesh = new T.Mesh(
      geo,
      new T.MeshPhongMaterial({
        color,
        specular: color === gold ? 0x916e40 : 0x25201b,
        shininess: 34,
        emissive: color === gold ? 0x623408 : 0,
      }),
    );
    mesh.position.set(x, y, z);
    group.add(mesh);
    return mesh;
  }
  function block(color: number, x: number, y: number, z: number, w: number, h: number, d: number) {
    return place(new T.BoxGeometry(w, h, d), color, x, y, z);
  }
  for (const [y, w, h, color] of [
    [0.11, 1.88, 0.22, 0x28262a],
    [0.245, 1.79, 0.055, gold],
    [0.71, 1.58, 0.9, 0x34252a],
    [1.15, 1.82, 0.085, gold],
    [1.24, 1.95, 0.12, 0x503328],
  ] as const)
    block(color, 0, y, 0, w, h, w * 0.55);
  block(gold, 0, 0.73, 0.444, 1.4, 0.49, 0.036);
  block(0x221d21, 0, 0.73, 0.47, 1.34, 0.43, 0.03);
  const door = !item.entry;
  const y = door ? 2.09 : 2.33;
  if (door) {
    block(accent, 0, 2.03, 0, 1.34, 1.46, 0.23);
    place(new T.CylinderGeometry(0.67, 0.67, 0.23, 48), accent, 0, 2.76, 0).rotation.x =
      Math.PI / 2;
    for (const r of [0.69, 0.78])
      place(new T.TorusGeometry(r, 0.043, 8, 40, Math.PI), gold, 0, 2.76, 0.129);
    for (const side of [-1, 1]) {
      place(new T.CylinderGeometry(0.075, 0.087, 1.5, 12), gold, side * 0.73, 2.03, 0.13);
      for (const gy of [1.37, 2.73]) block(gold, side * 0.73, gy, 0.13, 0.22, 0.11, 0.22);
      block(gold, side * 0.55, 2.04, 0.126, 0.017, 1.31, 0.02);
      place(new T.SphereGeometry(0.052, 12, 8), gold, side * 0.1, 1.91, 0.16);
    }
    for (let i = 0; i < 13; i++) {
      const a = (i * Math.PI) / 12;
      const rib = block(
        gold,
        0.32 * Math.cos(a),
        2.76 + 0.32 * Math.sin(a),
        0.13,
        0.017,
        0.54,
        0.025,
      );
      rib.rotation.z = a - Math.PI / 2;
    }
    block(gold, 0, 2.76, 0.14, 1.38, 0.047, 0.06);
    block(0x181921, 0, 2.02, 0.13, 0.028, 1.4, 0.02);
    const seal = paint(256, 256, (c) => {
      const icon = {
        atrium: "",
        library:
          "M128 78 Q92 48 39 63 L39 177 Q91 162 128 193 Q165 162 217 177 L217 63 Q164 48 128 78 V193",
        gallery:
          "M42 53 H214 V203 H42 Z M43 178 L102 106 L145 154 L169 131 L214 181 M160 91 a16 16 0 1 0 32 0 a16 16 0 1 0 -32 0",
        screening:
          "M46 58 H210 V198 H46 Z M46 85 H210 M46 170 H210 M110 104 L154 128 L110 152 Z M85 58 V85 M170 58 V85 M85 170 V198 M170 170 V198",
        lists:
          "M45 74 L63 93 L92 50 M113 74 H209 M45 133 L63 152 L92 109 M113 133 H209 M45 192 L63 211 L92 168 M113 192 H209",
        french:
          "M55 212 Q112 125 128 37 Q144 125 201 212 H164 Q128 147 92 212 Z M77 166 H179 M93 124 H163 M128 37 V19",
      }[item.room];
      c.strokeStyle = "#ffdb96";
      c.lineWidth = 9;
      c.lineJoin = "round";
      c.lineCap = "round";
      c.stroke(new Path2D(icon));
    });
    place(new T.TorusGeometry(0.312, 0.019, 6, 40), gold, 0, 2.32, 0.154);
    const icon = new T.Mesh(
      new T.PlaneGeometry(0.55, 0.55),
      new T.MeshBasicMaterial({ map: seal, transparent: true }),
    );
    icon.position.set(0, 2.32, 0.178);
    group.add(icon);
    for (const side of [-1, 1]) {
      block(gold, side * 0.29, 1.467, 0.14, 0.41, 0.014, 0.018);
      block(gold, side * 0.29, 1.765, 0.14, 0.41, 0.014, 0.018);
      for (const x of [0.09, 0.49]) block(gold, side * x, 1.617, 0.14, 0.014, 0.31, 0.018);
    }
  } else {
    const book = item.entry?.kind === "book";
    block(book ? accent : gold, 0, y, 0, 1.56, 2.09, book ? 0.32 : 0.14);
    block(0x302023, 0, y, 0.16, 1.48, 2.01, 0.04);
    block(gold, 0, y, 0.19, 1.419, 1.957, 0.034);
    if (book) place(new T.CylinderGeometry(0.18, 0.18, 2.1, 20), accent, -0.73, y, 0);
  }
  const face = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ color: 0xfff6e5 }));
  face.position.set(0, y, 0.213);
  face.scale.set(1.385, 1.91, 1);
  if (!door) {
    face.material.map = cover(item.room, item.entry);
    group.add(face);
  }
  if (door) group.scale.setScalar(0.83);
  const label = new T.Vector3(0, 0.73, 0.51)
    .multiplyScalar(door ? 0.83 : 1)
    .applyAxisAngle(new T.Vector3(0, 1, 0), angle)
    .add(group.position);
  group.traverse((mesh) => {
    mesh.userData.index = index;
  });
  return { group, label, face };
}

export function startWorld(
  canvas: HTMLCanvasElement,
  room: RoomId,
  reduced: boolean,
  activate: (index: number) => void,
  failed: () => void,
) {
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: "low-power",
  });
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(58, 1, 0.1, 70);
  const hall = buildHall(scene, room, canvas.clientWidth < 700);
  const displays = new T.Group();
  scene.add(displays);
  let stands: ReturnType<typeof stand>[] = [];
  let buttons: HTMLButtonElement[] = [];
  let generation = 0,
    frame = 0,
    elapsed = 0,
    last = 0;
  let yaw = 0,
    pitch = 0,
    zoom = 0,
    hover = -1;
  let drag: { x: number; y: number; yaw: number; pitch: number } | undefined;
  const ray = new T.Raycaster(),
    pointer = new T.Vector2();
  const clamp = T.MathUtils.clamp;
  const controller = new AbortController(),
    options = { signal: controller.signal };
  const invalidate = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  function draw(now: number) {
    frame = 0;
    if (!canvas.clientWidth || !canvas.clientHeight || document.hidden) return;
    const delta = Math.min(0.06, (now - last) / 1000);
    if (!reduced && delta < 0.03) {
      invalidate();
      return;
    }
    last = now;
    elapsed += delta;
    const pose = cameraPose(camera.aspect);
    const arriving = reduced ? 0 : Math.pow(Math.max(0, 1 - elapsed / 1.45), 3);
    camera.position.set(
      -Math.sin(yaw) * 1.6,
      (pose.count === 1 ? 2.76 : 2.94) + (reduced ? 0 : Math.sin(elapsed * 0.47) * 0.037),
      pose.z - zoom + arriving * 2.6,
    );
    camera.rotation.set(0.055 + pitch, yaw, 0, "YXZ");
    camera.updateMatrixWorld();
    hall.animate(reduced ? 0 : elapsed);
    for (const [i, s] of stands.entries()) {
      const point = s.label.clone().project(camera);
      const button = buttons[i];
      if (button) {
        button.style.left = (point.x + 1) * 50 + "%";
        button.style.top = (1 - point.y) * 50 + "%";
        button.dataset.lit = String(hover === i);
      }
      s.group.scale.setScalar((room === "atrium" ? 0.83 : 1) * (hover === i ? 1.035 : 1));
    }
    renderer.render(scene, camera);
    if (!reduced) invalidate();
  }
  function resize() {
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    camera.aspect = canvas.clientWidth / canvas.clientHeight;
    camera.fov = cameraPose(camera.aspect).fov;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5, 1800 / canvas.clientWidth));
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    invalidate();
  }
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  function hit(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    pointer.set((2 * (e.clientX - r.left)) / r.width - 1, 1 - (2 * (e.clientY - r.top)) / r.height);
    ray.setFromCamera(pointer, camera);
    return (
      (ray.intersectObjects(displays.children, true)[0]?.object.userData.index as
        number | undefined) ?? -1
    );
  }
  function look(x: number, y: number) {
    yaw = clamp(x, -0.85, 0.85);
    pitch = clamp(y, -0.32, 0.66);
    invalidate();
  }
  canvas.addEventListener(
    "pointerdown",
    (e) => {
      canvas.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, yaw, pitch };
    },
    options,
  );
  canvas.addEventListener(
    "pointermove",
    (e) => {
      if (drag)
        look(drag.yaw + (e.clientX - drag.x) * 0.0024, drag.pitch + (e.clientY - drag.y) * 0.0024);
      else {
        hover = hit(e);
        canvas.style.cursor = hover >= 0 ? "pointer" : "grab";
        invalidate();
      }
    },
    options,
  );
  canvas.addEventListener(
    "pointercancel",
    () => {
      drag = undefined;
    },
    options,
  );
  canvas.addEventListener(
    "pointerup",
    (e) => {
      if (drag && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) {
        const index = hit(e);
        if (index >= 0) activate(index);
      }
      drag = undefined;
    },
    options,
  );
  canvas.addEventListener(
    "pointerleave",
    () => {
      hover = -1;
      invalidate();
    },
    options,
  );
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      zoom = clamp(zoom - e.deltaY * 0.005, -2, 3.9);
      invalidate();
    },
    { ...options, passive: false },
  );
  function reset() {
    zoom = 0;
    look(0, 0);
  }
  canvas.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Home") reset();
      else if (e.key === "w" || e.key === "s") {
        zoom = clamp(zoom + (e.key === "w" ? 0.45 : -0.45), -2, 3.9);
        invalidate();
      } else if (e.key.startsWith("Arrow"))
        look(
          yaw + (e.key === "ArrowLeft" ? 0.1 : e.key === "ArrowRight" ? -0.1 : 0),
          pitch + (e.key === "ArrowUp" ? 0.1 : e.key === "ArrowDown" ? -0.1 : 0),
        );
      else return;
      e.preventDefault();
    },
    options,
  );
  canvas.addEventListener("webglcontextlost", failed, options);
  document.addEventListener("visibilitychange", invalidate, options);
  return {
    reset,
    set(items: Exhibit[], labels: HTMLButtonElement[], api: PalaceApi | undefined) {
      const version = ++generation;
      dispose(displays);
      buttons = labels;
      hover = -1;
      reset();
      stands = items.map((item, i) => {
        const s = stand(item, i, items.length);
        displays.add(s.group);
        const entry = item.entry,
          file = entry?.originals?.find((original) => original.type !== "video/mp4");
        if (file && entry && api)
          void (async () => {
            const blob = await originalBlob(api, entry.id, file);
            if (version !== generation) return;
            const pages = await openPages(blob);
            try {
              if (version !== generation) return;
              const image = await pages.draw(1, 768);
              if (version !== generation) return;
              const texture = new T.CanvasTexture(image);
              texture.colorSpace = T.SRGBColorSpace;
              texture.anisotropy = 4;
              s.face.material.map?.dispose();
              s.face.material.map = texture;
              const scale = Math.min(1.385 / image.width, 1.91 / image.height);
              s.face.scale.set(image.width * scale, image.height * scale, 1);
              invalidate();
            } finally {
              pages.close();
            }
          })().catch(() => {
            /* Keep the title card when an original is offline. */
          });
        return s;
      });
    },
    destroy() {
      generation++;
      observer.disconnect();
      controller.abort();
      cancelAnimationFrame(frame);
      hall.floor.dispose();
      dispose(scene);
      renderer.dispose();
    },
  };
}
