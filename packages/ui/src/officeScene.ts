import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

import type { OfficeModels } from "@noctis/contracts";

type View = { angle: number; selected: string | undefined; zoom: boolean };
export type OfficeViewer = { setView: (v: View) => void; dispose: () => void };
type Seat = { id: string; name: string };

export function mountOffice(
  canvas: HTMLCanvasElement,
  seats: Seat[],
  select: (id: string) => void,
  models: OfficeModels = {},
): OfficeViewer {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-8, 8, 5, -5, 0.1, 120);
  const sky = new T.HemisphereLight(0xfff3df, 0x92acde, 1.46);
  const sun = new T.DirectionalLight(0xffe8cb, 1.92);
  sun.position.set(-6, 12, 7);
  const rim = new T.DirectionalLight(0x75cbff, 2.15);
  rim.position.set(6, 7, -8);
  scene.add(sky, sun, rim);
  const box = new T.BoxGeometry(),
    round = new RoundedBoxGeometry(1, 1, 1, 2, 0.14),
    ball = new T.SphereGeometry(0.5, 20, 14),
    tube = new T.CylinderGeometry(0.5, 0.5, 1, 24),
    cone = new T.ConeGeometry(0.5, 1, 24),
    torus = new T.TorusGeometry(0.46, 0.04, 8, 36);
  const materials = new Map<string, T.MeshStandardMaterial>();
  function shape(
    parent: T.Object3D,
    g: T.BufferGeometry,
    color: string,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
  ) {
    let mat = materials.get(color);
    if (!mat) {
      mat = new T.MeshStandardMaterial({ color, roughness: 0.74 });
      materials.set(color, mat);
    }
    const mesh = new T.Mesh(g, mat);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    parent.add(mesh);
    return mesh;
  }
  const navy = "#1c3643",
    ink = "#101827",
    gold = "#deb474",
    wood = "#60383a",
    ivory = "#fff2d9",
    glass = "#85bacb";
  const cols = Math.min(5, Math.max(1, Math.ceil(Math.sqrt(seats.length * 1.25))));
  const rows = Math.ceil(seats.length / cols),
    width = cols * 3.62 + 1.36,
    depth = rows * 4.04 + 1;
  const room = new T.Group();
  scene.add(room);
  const back = -depth / 2;
  // Three stepped courses of lacquer and brass under a dark tiled floor.
  shape(room, round, ink, 0, -0.32, 0, width + 0.38, 0.52, depth + 0.38);
  shape(room, box, gold, 0, -0.104, 0, width + 0.16, 0.07, depth + 0.16);
  shape(room, box, "#162433", 0, -0.034, 0, width, 0.08, depth);
  for (let i = 0; i < cols * 4; i++)
    for (let j = 0; j < rows * 3; j++) {
      const a = width / (cols * 4),
        b = depth / (rows * 3);
      shape(
        room,
        box,
        (i + j) % 2 ? "#1d3240" : "#223948",
        (i + 0.5) * a - width / 2,
        0.009,
        (j + 0.5) * b + back,
        a - 0.015,
        0.015,
        b - 0.015,
      );
    }
  for (const sign of [-1, 1]) {
    for (const gap of [0.16, 0.26]) {
      shape(room, box, gold, sign * (width / 2 - gap), 0.02, 0, 0.028, 0.018, depth - 0.32);
      shape(room, box, gold, 0, 0.02, sign * (depth / 2 - gap), width - 0.32, 0.018, 0.028);
    }
    for (let j = 0; j < rows * 2; j++) {
      const x = sign * (width / 2 - 0.27),
        z = back + 0.6 + j * 1.79;
      shape(room, box, ink, x, 0.245, z, 0.32, 0.48, 0.46);
      shape(room, box, gold, x, 0.494, z, 0.34, 0.032, 0.48);
      shape(room, box, "#f4c777", x, 0.59, z, 0.164, 0.183, 0.266);
    }
  }
  // A continuous night skyline behind stepped fluted columns.
  shape(room, box, "#102038", 0, 2.05, back, width, 4.1, 0.18);
  shape(room, box, gold, 0, 4.11, back, width + 0.08, 0.07, 0.27);
  shape(room, box, wood, 0, 0.49, back + 0.16, width, 0.98, 0.24);
  shape(room, box, gold, 0, 1, back + 0.16, width, 0.054, 0.31);
  shape(room, tube, "#ffdfa0", width * 0.245, 3.22, back + 0.11, 1.19, 0.03, 1.19).rotation.x =
    Math.PI / 2;
  for (let j = 0; j < cols * 9; j++) {
    const cell = width / (cols * 9),
      x = (j + 0.5) * cell - width / 2,
      h = 0.6 + ((j * 17 + j * j) % 13) * 0.137;
    shape(
      room,
      box,
      j % 2 ? "#25435a" : "#1a3349",
      x,
      1 + h / 2,
      back + 0.18,
      cell - 0.01,
      h,
      0.08,
    );
    if (j % 4 === 0) shape(room, box, glass, x, 1.2 + h, back + 0.18, 0.03, 0.4, 0.03);
    for (let k = 0; k < h / 0.23 - 1; k++)
      for (const side of [-1, 1]) {
        if ((j + k * 7 + side) % 3 !== 0)
          shape(
            room,
            box,
            (j + k) % 4 ? glass : gold,
            x + side * 0.082,
            1.14 + k * 0.23,
            back + 0.23,
            0.061,
            0.105,
            0.023,
          );
      }
  }
  for (let i = 0; i <= cols; i++) {
    const x = (width - 0.56) * (i / cols - 0.5);
    shape(room, box, ink, x, 2.05, back + 0.255, 0.51, 4.08, 0.45);
    for (let k = -2; k <= 2; k++) {
      const h = 4.56 - Math.abs(k) * 0.26;
      shape(room, box, k % 2 ? navy : gold, x + k * 0.105, h / 2, back + 0.513, 0.046, h, 0.061);
    }
    shape(room, box, "#ffd88c", x, 2.77, back + 0.57, 0.26, 0.26, 0.08).rotation.z = Math.PI / 4;
  }
  const material = new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 });
  function bake(group: T.Group) {
    const parts: T.BufferGeometry[] = [];
    for (const child of group.children) {
      if (!(child instanceof T.Mesh)) continue;
      const original = child as T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>;
      const geo = original.geometry.index
        ? original.geometry.toNonIndexed()
        : original.geometry.clone();
      original.updateMatrix();
      geo.applyMatrix4(original.matrix);
      geo.deleteAttribute("uv");
      const rgb = new Float32Array(geo.getAttribute("position").count * 3);
      for (let n = 0; n < rgb.length; n += 3) original.material.color.toArray(rgb, n);
      geo.setAttribute("color", new T.BufferAttribute(rgb, 3));
      parts.push(geo);
    }
    const geometry = mergeGeometries(parts);
    parts.forEach((p) => p.dispose());
    group.clear();
    const merged = new T.Mesh(geometry, material);
    group.add(merged);
    return merged;
  }
  const primitives = { orb: ball, block: round, box, tube, cone, ring: torus };
  const people = seats.map(({ id, name }, i) => {
    const x =
      ((i % cols) - (Math.min(cols, seats.length - Math.floor(i / cols) * cols) - 1) / 2) * 3.62;
    const z = (Math.floor(i / cols) - (rows - 1) / 2) * 4.04 + 0.18;
    const group = new T.Group();
    scene.add(group);
    group.position.set(x, 0, z);
    const suit = navy,
      skin = "#cd946b",
      hair = "#392633";
    shape(group, round, "#0d1b24", 0, 0.043, 0, 3.24, 0.045, 3.1);
    shape(group, round, "#184340", 0, 0.069, 0, 3.12, 0.024, 2.98);
    for (const side of [-1, 1]) {
      shape(group, box, gold, side * 1.46, 0.086, 0, 0.018, 0.012, 2.8);
      shape(group, box, gold, 0, 0.086, side * 1.38, 2.94, 0.012, 0.018);
    }
    // Recessed desk fronts, writing leather, raised brass rails and a shaded reading lamp.
    shape(group, round, wood, 0, 0.56, 0.7, 2.75, 0.99, 0.82);
    shape(group, round, ink, 0, 0.572, 1.109, 2.51, 0.766, 0.065);
    for (const s of [-1, 1]) {
      for (let j = 0; j < 3; j++)
        shape(
          group,
          box,
          gold,
          s * (1.01 + j * 0.073),
          0.563,
          1.156,
          0.035,
          0.658 - j * 0.118,
          0.028,
        );
      shape(group, box, gold, 0, 0.564 + s * 0.328, 1.154, 2.03, 0.022, 0.018);
    }
    shape(group, round, gold, 0, 1.031, 0.56, 2.96, 0.072, 1.32);
    shape(group, round, "#542f31", 0, 1.103, 0.56, 3, 0.106, 1.358);
    shape(group, round, "#164443", 0, 1.16, 0.61, 1.75, 0.018, 0.83);
    shape(group, box, ivory, -0.17, 1.182, 0.747, 0.609, 0.014, 0.347).rotation.y = -0.12;
    shape(group, box, gold, 0.276, 1.19, 0.725, 0.036, 0.033, 0.39).rotation.y = 0.273;
    for (let j = 0; j < 3; j++) {
      shape(
        group,
        box,
        j % 2 ? ivory : navy,
        1.12,
        1.193 + j * 0.075,
        0.64,
        0.471,
        0.075,
        0.62,
      ).rotation.y = j * 0.103;
    }
    shape(group, tube, gold, -1.109, 1.187, 0.47, 0.35, 0.058, 0.35);
    shape(group, tube, gold, -1.109, 1.415, 0.47, 0.05, 0.489, 0.05);
    shape(group, round, "#ffdf91", -1.109, 1.573, 0.47, 0.414, 0.048, 0.242);
    shape(group, round, "#186859", -1.109, 1.67, 0.47, 0.53, 0.169, 0.33);
    const head = new T.Group();
    const parts = Object.hasOwn(models, id) ? models[id] : undefined;
    if (parts) {
      for (const [kind, color, px, py, pz, w, h, d, rx, ry, rz] of parts) {
        shape(group, primitives[kind], color, px, py + 2.19, pz - 0.405, w, h, d).rotation.set(
          rx,
          ry,
          rz,
        );
      }
    } else {
      shape(group, round, ink, 0, 0.72, -0.51, 0.91, 0.21, 0.82);
      shape(group, round, navy, 0, 1.2, -0.89, 0.92, 1.15, 0.21);
      shape(group, round, suit, 0, 1.27, -0.45, 0.86, 0.97, 0.55);
      shape(group, round, ivory, 0, 1.57, -0.166, 0.23, 0.33, 0.046);
      shape(group, box, gold, 0, 1.46, -0.134, 0.083, 0.32, 0.03);
      for (const side of [-1, 1]) {
        shape(group, round, suit, side * 0.47, 1.36, -0.18, 0.26, 0.34, 0.76).rotation.x = 0.4;
        shape(group, ball, skin, side * 0.41, 1.22, 0.24, 0.28, 0.21, 0.34);
      }

      shape(head, round, skin, 0, 0, 0, 0.85, 0.79, 0.76);
      shape(head, round, hair, 0, 0.35, -0.035, 0.94, 0.32, 0.85);
      shape(head, round, hair, 0, 0.02, -0.33, 0.93, i % 3 === 0 ? 1.13 : 0.66, 0.29);
      shape(head, round, hair, -0.26, 0.25, 0.31, 0.42, 0.24, 0.21).rotation.z = 0.42;
      if (i % 4 === 0) shape(head, ball, hair, 0, 0.52, -0.25, 0.56, 0.5, 0.53);
      if (id === "compliance" || id === "estimator") {
        shape(head, ball, gold, 0, 0.41, 0, 1.06, 0.63, 1);
        shape(head, round, gold, 0, 0.36, 0.12, 1.09, 0.1, 1.1);
      }
      for (const side of [-1, 1]) {
        shape(head, ball, skin, side * 0.43, 0, 0, 0.16, 0.23, 0.19);
        shape(head, ball, ink, side * 0.18, 0.03, 0.385, 0.078, 0.12, 0.048);
        if (i % 3 === 1) {
          shape(head, round, ink, side * 0.18, 0.03, 0.387, 0.32, 0.24, 0.035);
          shape(head, round, glass, side * 0.18, 0.03, 0.411, 0.256, 0.17, 0.025);
        }
        if (id === "customer-support" || id === "tech-lead")
          shape(head, round, ink, side * 0.47, 0.06, 0, 0.17, 0.42, 0.38);
      }
      shape(head, round, "#83493e", 0, -0.17, 0.39, 0.17, 0.034, 0.018);
      for (const child of [...head.children]) {
        child.position.add(new T.Vector3(0, 2.03, -0.43));
        group.add(child);
      }
    }
    const body = bake(group);
    const outline = new T.Mesh(
      new T.RingGeometry(1.31, 1.38, 64),
      new T.MeshBasicMaterial({ color: "#ffe59f", side: T.DoubleSide }),
    );
    outline.rotation.x = -Math.PI / 2;
    outline.position.y = 0.101;
    group.add(outline);
    const label = document.createElement("canvas");
    label.width = 512;
    label.height = 96;
    const ctx = label.getContext("2d");
    if (ctx) {
      ctx.fillStyle = "#0d1522";
      ctx.beginPath();
      ctx.roundRect(2, 2, 508, 92, 12);
      ctx.fill();
      ctx.strokeStyle = gold;
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.fillStyle = ivory;
      ctx.font = "600 52px system-ui";
      ctx.textAlign = "center";
      ctx.fillText(name, 256, 66, 474);
    }
    const map = new T.CanvasTexture(label);
    map.colorSpace = T.SRGBColorSpace;
    const tag = new T.Sprite(new T.SpriteMaterial({ map, depthTest: false, transparent: true }));
    tag.position.set(0, 0.59, 1.18);
    tag.scale.set(2.04, 0.383, 1);
    tag.renderOrder = 3;
    group.add(tag);
    return { id, x, z, group, body, tag, outline, custom: !!parts };
  });
  const floor = bake(room);
  const targets = people.flatMap((p) => [p.body, p.tag]);
  const caster = new T.Raycaster();
  function hit(e: PointerEvent | MouseEvent) {
    const rect = canvas.getBoundingClientRect();
    caster.setFromCamera(
      new T.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        1 - ((e.clientY - rect.top) / rect.height) * 2,
      ),
      camera,
    );
    const object = caster
      .intersectObjects(targets, false)
      .find(
        (hit) =>
          hit.object.visible && hit.object.parent?.visible && hit.object.parent?.parent?.visible,
      )?.object;
    return people.find((p) => p.body === object || p.tag === object);
  }
  const click = (e: MouseEvent) => {
    const p = hit(e);
    if (p) select(p.id);
  };
  const move = (e: PointerEvent) => {
    canvas.style.cursor = hit(e) ? "pointer" : "default";
  };
  canvas.addEventListener("click", click);
  canvas.addEventListener("pointermove", move);
  let view: View = { angle: 0, zoom: false, selected: undefined };
  // The office is a still diorama. Redraw only on selection, camera changes or resize.
  function draw() {
    if (!canvas.clientWidth || !canvas.clientHeight) return;
    const ratio = canvas.clientWidth / canvas.clientHeight;
    const focus = people.find((p) => p.id === view.selected);
    const close = view.zoom && focus;
    const yaw = view.angle * (close ? 0.47 : 0.265);
    const c = Math.abs(Math.cos(yaw)),
      s = Math.abs(Math.sin(yaw));
    const tilt = close ? 0.11 : 0.83;
    const size = close
      ? Math.max(4.25, 4 / ratio)
      : Math.max(
          (width * c + depth * s + 0.95) / ratio,
          (depth * c + width * s) * Math.sin(tilt) + 4.4,
        );
    const look = new T.Vector3(close ? focus.x : 0, close ? 1.74 : 1.48, close ? focus.z : 0);
    camera.left = (-size * ratio) / 2;
    camera.right = -camera.left;
    camera.top = size / 2;
    camera.bottom = -camera.top;
    camera.position
      .copy(look)
      .add(new T.Vector3().setFromSphericalCoords(45, Math.PI / 2 - tilt, yaw));
    camera.lookAt(look);
    camera.updateProjectionMatrix();
    for (const p of people) {
      const active = p === focus;
      p.group.visible = !close || active;
      p.outline.visible = active;
      p.tag.material.color.set(active ? "#ffce78" : "#ffffff");
      p.tag.position.set(0, close ? 0.59 : 0.96, close ? 1.18 : 0.88);
      p.tag.visible = !close || view.angle === 0;
    }
    renderer.render(scene, camera);
    canvas.dataset.rendered = "true";
    canvas.dataset.models = String(people.filter((p) => p.custom).length);
  }
  const resize = new ResizeObserver(() => {
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    draw();
  });
  resize.observe(canvas);
  return {
    setView: (v) => {
      view = v;
      draw();
    },
    dispose: () => {
      resize.disconnect();
      canvas.removeEventListener("click", click);
      canvas.removeEventListener("pointermove", move);
      for (const p of people) {
        p.body.geometry.dispose();

        p.tag.material.map?.dispose();
        p.tag.material.dispose();
        p.outline.geometry.dispose();
        p.outline.material.dispose();
      }
      for (const resource of [
        box,
        round,
        tube,
        torus,
        cone,
        ball,
        material,
        floor.geometry,
        ...materials.values(),
      ])
        resource.dispose();
      renderer.dispose();
    },
  };
}
