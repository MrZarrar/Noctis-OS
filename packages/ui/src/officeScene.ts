import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

import type { OfficeModels } from "@noctis/contracts";

export type DeskActivity = {
  state: "Working" | "Queued" | "Open" | "Idle" | "Unknown";
  count: number | undefined;
};
type View = {
  angle: number;
  selected: string | undefined;
  zoom: boolean;
  activity: ReadonlyMap<string, DeskActivity>;
};
export type OfficeViewer = { setView: (v: View) => void; dispose: () => void };
type Seat = { id: string; name: string; bubble: HTMLButtonElement | undefined };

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
  // A soft pool of light under each reading lamp, without a dynamic light per desk.
  const glow = document.createElement("canvas");
  glow.width = glow.height = 64;
  const paint = glow.getContext("2d");
  if (paint) {
    const fade = paint.createRadialGradient(32, 32, 0, 32, 32, 32);
    fade.addColorStop(0, "white");
    fade.addColorStop(1, "transparent");
    paint.fillStyle = fade;
    paint.fillRect(0, 0, 64, 64);
  }
  const glowMap = new T.CanvasTexture(glow);
  const people = seats.map(({ id, name, bubble }, i) => {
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
    const desk = bake(group);
    const figure = new T.Group();
    const head = new T.Group();
    const parts = Object.hasOwn(models, id) ? models[id] : undefined;
    if (parts) {
      for (const [kind, color, px, py, pz, w, h, d, rx, ry, rz] of parts) {
        shape(figure, primitives[kind], color, px, py + 2.19, pz - 0.405, w, h, d).rotation.set(
          rx,
          ry,
          rz,
        );
      }
    } else {
      shape(figure, round, ink, 0, 0.72, -0.51, 0.91, 0.21, 0.82);
      shape(figure, round, navy, 0, 1.2, -0.89, 0.92, 1.15, 0.21);
      shape(figure, round, suit, 0, 1.27, -0.45, 0.86, 0.97, 0.55);
      shape(figure, round, ivory, 0, 1.57, -0.166, 0.23, 0.33, 0.046);
      shape(figure, box, gold, 0, 1.46, -0.134, 0.083, 0.32, 0.03);
      for (const side of [-1, 1]) {
        shape(figure, round, suit, side * 0.47, 1.36, -0.18, 0.26, 0.34, 0.76).rotation.x = 0.4;
        shape(figure, ball, skin, side * 0.41, 1.22, 0.24, 0.28, 0.21, 0.34);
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
        figure.add(child);
      }
    }
    // Pivot above the seat so the desk and its lamp stay still as the figure leans.
    const body = bake(figure);
    body.geometry.translate(0, -1.2, 0.4);
    body.position.set(0, 1.2, -0.4);
    group.add(body);
    const light = new T.Sprite(
      new T.SpriteMaterial({
        map: glowMap,
        transparent: true,
        blending: T.AdditiveBlending,
        depthWrite: false,
      }),
    );
    light.position.set(-1.1, 1.49, 0.62);
    light.scale.set(1.26, 0.94, 1);
    group.add(light);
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
    return {
      id,
      x,
      z,
      group,
      desk,
      body,
      tag,
      outline,
      light,
      bubble,
      phase: i * 2.4,
      custom: !!parts,
    };
  });
  const floor = bake(room);
  const targets = people.flatMap((p) => [p.body, p.desk, p.tag]);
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
    return people.find((p) => p.group === object?.parent);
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
  let view: View = { angle: 0, zoom: false, selected: undefined, activity: new Map() };
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const look = new T.Vector3(),
    projected = new T.Vector3();
  const pose = { x: 0, z: 0, zoom: 0, yaw: 0 };
  let start = { ...pose },
    departing: string | undefined,
    since = 0,
    frame = 0,
    last = 0,
    visible = true;
  const duration = 620;
  canvas.dataset.models = String(people.filter((p) => p.custom).length);

  function schedule() {
    if (visible && !frame) frame = requestAnimationFrame(draw);
  }

  function draw(now: number) {
    frame = 0;
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!visible || !w || !h) return;
    const focus = people.find((p) => p.id === view.selected);
    const close = view.zoom && focus;
    const progress = reduced.matches ? 1 : T.MathUtils.clamp((now - since) / duration, 0, 1);
    const moving = progress < 1;
    if (!reduced.matches) schedule();
    const busy = people.some((p) => view.activity.get(p.id)?.state === "Working");
    if (!moving && canvas.dataset.view && now - last < (busy ? 40 : 95)) return;
    last = now;
    const mix = T.MathUtils.smootherstep(progress, 0, 1);
    pose.x = T.MathUtils.lerp(start.x, close ? focus.x : 0, mix);
    pose.z = T.MathUtils.lerp(start.z, close ? focus.z : 0, mix);
    // Pull back between desks so the camera never travels through a row of figures.
    const arc = departing ? Math.sin(Math.PI * mix) * start.zoom * 0.82 : 0;
    pose.zoom = T.MathUtils.lerp(start.zoom, close ? 1 : 0, mix) - arc;
    pose.yaw = T.MathUtils.lerp(start.yaw, view.angle * (close ? 0.47 : 0.265), mix);
    const { yaw, zoom } = pose;
    const ratio = w / h;
    const c = Math.abs(Math.cos(yaw)),
      s = Math.abs(Math.sin(yaw));
    const tilt = T.MathUtils.lerp(0.83, 0.16, zoom);
    const wide = Math.max(
      (width * c + depth * s + 0.95) / ratio,
      (depth * c + width * s) * Math.sin(0.83) + 4.4,
    );
    const size = T.MathUtils.lerp(wide, Math.max(4.32, 4.75 / ratio), zoom);
    look.set(pose.x, 1.48 + 0.23 * zoom, pose.z);
    camera.left = (-size * ratio) / 2;
    camera.right = -camera.left;
    camera.top = size / 2;
    camera.bottom = -camera.top;
    camera.position.copy(look).add(projected.setFromSphericalCoords(45, Math.PI / 2 - tilt, yaw));
    camera.lookAt(look);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const others = 1 - T.MathUtils.smoothstep(zoom, 0.12, 0.58);
    for (const p of people) {
      const active = p === focus;
      const featured = departing && mix < 0.5 ? p.id === departing : active;
      const scale = featured ? 1 : others;
      p.group.visible = scale > 0;
      p.group.scale.setScalar(scale);
      if (p.bubble) {
        const hide = moving || !p.group.visible;
        if (p.bubble.hidden !== hide) p.bubble.hidden = hide;
        if (!hide) {
          projected.set(p.x, close ? 2.78 : 2.29, p.z - 0.42).project(camera);
          const x = Math.min(
            w - (close ? 52 : 14),
            ((projected.x + 1) * w) / 2 + ((close ? 1.21 : 1.06) * h) / size,
          );
          const y = Math.max(18, ((1 - projected.y) * h) / 2);
          p.bubble.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px) translate(-50%,-50%)`;
        }
      }
      if (!p.group.visible) continue;
      const state = view.activity.get(p.id)?.state;
      const working = state === "Working";
      const t = now / 1000 + p.phase;
      const breath = Math.sin(t * 1.65);
      if (reduced.matches) {
        p.body.position.y = 1.2;
        p.body.rotation.set(0, 0, 0);
      } else {
        p.body.position.y = 1.2 + (working ? Math.sin(t * 10) * 0.028 : breath * 0.023);
        p.body.rotation.x = working ? 0.11 + 0.048 * Math.sin(t * 5) : 0.025 * breath;
        p.body.rotation.y = working ? Math.sin(t * 2.4) * 0.09 : Math.sin(t * 0.74) * 0.105;
        p.body.rotation.z =
          state === "Queued" ? Math.sin(t * 3) * 0.055 : Math.sin(t * 0.93) * 0.022;
      }
      p.light.material.color.set(working ? "#7affdf" : "#ffbd65");
      p.light.material.opacity = working
        ? 0.68 + (reduced.matches ? 0 : breath * 0.14)
        : active
          ? 0.54
          : 0.27;
      p.outline.visible = active || working;
      p.outline.material.color.set(working ? "#76f5ce" : "#ffe59f");
      p.tag.material.color.set(active ? "#ffce78" : "#ffffff");
      p.tag.position.set(0, 0.96 - 0.37 * zoom, 0.88 + 0.3 * zoom);
      p.tag.visible = zoom < 0.8 || Math.abs(yaw) < 0.25;
    }
    renderer.render(scene, camera);
    canvas.dataset.rendered = "true";
    if (!moving) canvas.dataset.view = close ? "desk" : "floor";
  }
  function invalidate() {
    delete canvas.dataset.view;
    schedule();
  }
  const resize = new ResizeObserver(() => {
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    invalidate();
  });
  resize.observe(canvas);
  const visibility = new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting;
    if (visible) invalidate();
  });
  visibility.observe(canvas);
  reduced.addEventListener("change", invalidate);
  return {
    setView: (v) => {
      if (
        v.angle !== view.angle ||
        v.zoom !== view.zoom ||
        (v.zoom && v.selected !== view.selected)
      ) {
        start = { ...pose };
        departing = view.zoom && v.zoom && v.selected !== view.selected ? view.selected : undefined;
        since = performance.now();
      }
      view = v;
      invalidate();
    },
    dispose: () => {
      cancelAnimationFrame(frame);
      reduced.removeEventListener("change", invalidate);
      visibility.disconnect();
      resize.disconnect();
      canvas.removeEventListener("click", click);
      canvas.removeEventListener("pointermove", move);
      for (const p of people) {
        p.body.geometry.dispose();
        p.desk.geometry.dispose();
        p.light.material.dispose();
        p.tag.material.map?.dispose();
        p.tag.material.dispose();
        p.outline.geometry.dispose();
        p.outline.material.dispose();
      }
      for (const resource of [
        glowMap,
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
