import * as T from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

type View = { angle: number; selected: string | undefined; zoom: boolean };
export type OfficeViewer = { setView: (v: View) => void; dispose: () => void };
type Seat = { id: string; name: string };

export function mountOffice(
  canvas: HTMLCanvasElement,
  seats: Seat[],
  select: (id: string) => void,
): OfficeViewer {
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-8, 8, 5, -5, 0.1, 120);
  const sky = new T.HemisphereLight(0xfff4e3, 0xadc7ee, 1.85);
  const sun = new T.DirectionalLight(0xffead1, 2.1);
  sun.position.set(-6, 12, 7);
  const rim = new T.DirectionalLight(0x9acafa, 1.3);
  rim.position.set(6, 7, -8);
  scene.add(sky, sun, rim);
  const box = new T.BoxGeometry(),
    round = new RoundedBoxGeometry(1, 1, 1, 2, 0.14),
    ball = new T.SphereGeometry(0.5, 14, 10),
    tube = new T.CylinderGeometry(0.5, 0.5, 1, 16);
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
  const navy = "#203650",
    ink = "#132334",
    gold = "#d6aa62",
    wood = "#b97e53",
    ivory = "#fff2d9",
    glass = "#85bacb";
  const cols = Math.min(5, Math.ceil(Math.sqrt(seats.length * 1.25)));
  const rows = Math.ceil(seats.length / cols),
    width = cols * 3.35 + 1.6,
    depth = rows * 3.2 + 1;
  const room = new T.Group();
  scene.add(room);
  shape(room, round, ink, 0, -0.27, 0, width + 0.28, 0.46, depth + 0.28);
  shape(room, box, gold, 0, -0.08, 0, width + 0.08, 0.055, depth + 0.08);
  for (let i = 0; i < rows * 8 + 2; i++)
    shape(
      room,
      box,
      i % 3 === 0 ? "#815d49" : "#93694f",
      0,
      0,
      (i + 0.5) * 0.4 - depth / 2,
      width,
      0.055,
      0.389,
    );
  shape(room, box, navy, 0, 1.58, -depth / 2, width, 3.2, 0.16);
  for (let i = 0; i < cols; i++) {
    const x = (i - (cols - 1) / 2) * 3.35;
    shape(room, box, ink, x, 1.9, -depth / 2 + 0.12, 2.94, 2.12, 0.1);
    for (const side of [-1, 1]) {
      shape(room, box, glass, x + side * 0.69, 1.92, -depth / 2 + 0.19, 1.32, 1.94, 0.06);
      for (let k = 0; k < 4; k++) {
        const high = 0.26 + ((i + k * 3 + side + 1) % 5) * 0.16;
        shape(
          room,
          box,
          k % 2 ? "#517a96" : "#628ba5",
          x + side * (0.22 + k * 0.304),
          0.95 + high / 2,
          -depth / 2 + 0.24,
          0.32,
          high,
          0.04,
        );
      }
    }
    shape(room, box, gold, x, 0.84, -depth / 2 + 0.22, 3, 0.075, 0.35);
  }
  for (const side of [-1, 1]) {
    const x = side * (width / 2 - 0.52);
    for (const z of [-depth / 2 + 0.95, depth / 2 - 1]) {
      shape(room, tube, ivory, x, 0.38, z, 0.59, 0.7, 0.59);
      for (let i = 0; i < 8; i++) {
        const a = i * 2.4;
        const leaf = shape(
          room,
          ball,
          i % 2 ? "#418466" : "#609873",
          x + Math.cos(a) * 0.24,
          1.02 + (i % 3) * 0.15,
          z + Math.sin(a) * 0.24,
          0.27,
          1.05,
          0.23,
        );
        leaf.rotation.set(Math.sin(a) * 0.63, 0, -Math.cos(a) * 0.63);
      }
    }
  }
  // Merge the furniture and each moving head separately to keep draw calls low.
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
  const colours = [
    "#36747c",
    "#bc5355",
    "#e49336",
    "#4b7bb1",
    "#82a853",
    "#b5648d",
    "#5c68a2",
    "#815345",
    "#267862",
    "#e4b942",
    "#578dd6",
  ];
  const people = seats.map(({ id, name }, i) => {
    const x =
      ((i % cols) - (Math.min(cols, seats.length - Math.floor(i / cols) * cols) - 1) / 2) * 3.35;
    const z = (Math.floor(i / cols) - (rows - 1) / 2) * 3.2;
    const group = new T.Group();
    scene.add(group);
    group.position.set(x, 0, z);
    const suit = colours[i % colours.length] ?? navy;
    const skin = ["#c98a62", "#f1b480", "#895739", "#e2a17a", "#ad6b49"][i % 5] ?? ivory;
    const hair = ["#382837", "#793c28", "#242031", "#d49850", "#442a25", "#212233"][i % 6] ?? ink;
    shape(group, round, "#35495a", 0, 0.05, 0, 2.94, 0.045, 2.68);
    shape(group, round, "#293f51", 0, 0.08, 0, 2.83, 0.025, 2.57);
    for (const sign of [-1, 1]) {
      shape(group, box, ink, sign * 1.09, 0.51, 0.56, 0.1, 0.92, 0.85);
      shape(group, round, ink, sign * 0.18, 0.46, 0.03, 0.26, 0.63, 0.3);
      shape(group, round, navy, sign * 0.18, 0.22, 0.2, 0.28, 0.18, 0.45);
    }
    shape(group, round, wood, 0, 1, 0.56, 2.6, 0.16, 1.03);
    shape(group, round, "#e6bb84", 0, 1.09, 0.56, 2.56, 0.04, 1);
    shape(group, round, ink, 0, 1.15, 0.51, 0.9, 0.05, 0.26);
    shape(group, round, navy, 0, 1.18, 0.87, 0.96, 0.09, 0.34);
    shape(group, box, ink, 0, 1.4, 0.87, 0.095, 0.5, 0.07);
    shape(group, round, ink, 0, 1.55, 0.9, 1.05, 0.62, 0.08);
    shape(group, box, "#5ac8cc", 0, 1.55, 0.946, 0.17, 0.045, 0.01);
    shape(group, tube, suit, 0.92, 1.25, 0.51, 0.25, 0.28, 0.25);
    shape(group, tube, "#382322", 0.92, 1.393, 0.51, 0.198, 0.014, 0.198);
    for (let k = 0; k < 3; k++)
      shape(
        group,
        box,
        k === 2 ? ivory : suit,
        -0.91,
        1.15 + k * 0.055,
        0.6,
        0.42,
        0.05,
        0.58,
      ).rotation.y = k * 0.15;
    shape(group, round, ink, 0, 0.72, -0.51, 0.91, 0.21, 0.82);
    shape(group, round, navy, 0, 1.2, -0.89, 0.92, 1.15, 0.21);
    shape(group, round, suit, 0, 1.27, -0.45, 0.86, 0.97, 0.55);
    shape(group, round, ivory, 0, 1.57, -0.166, 0.23, 0.33, 0.046);
    shape(group, box, gold, 0, 1.46, -0.134, 0.083, 0.32, 0.03);
    for (const side of [-1, 1]) {
      shape(group, round, suit, side * 0.47, 1.36, -0.18, 0.26, 0.34, 0.76).rotation.x = 0.4;
      shape(group, ball, skin, side * 0.41, 1.22, 0.24, 0.28, 0.21, 0.34);
    }
    const body = bake(group);
    const head = new T.Group();
    group.add(head);
    head.position.set(0, 2.03, -0.43);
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
    const face = bake(head);
    const outline = new T.Mesh(
      new T.RingGeometry(0.87, 0.94, 48),
      new T.MeshBasicMaterial({ color: gold, side: T.DoubleSide }),
    );
    outline.rotation.x = -Math.PI / 2;
    outline.position.y = 0.102;
    group.add(outline);
    const label = document.createElement("canvas");
    label.width = 320;
    label.height = 72;
    const ctx = label.getContext("2d");
    if (ctx) {
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.roundRect(2, 2, 316, 68, 19);
      ctx.fill();
      ctx.fillStyle = ivory;
      ctx.font = "600 42px system-ui";
      ctx.textAlign = "center";
      ctx.fillText(name, 160, 51, 295);
    }
    const map = new T.CanvasTexture(label);
    map.colorSpace = T.SRGBColorSpace;
    const tag = new T.Sprite(new T.SpriteMaterial({ map, depthTest: false, transparent: true }));
    tag.position.set(0, 2.99, -0.45);
    tag.scale.set(1.65, 0.37, 1);
    tag.renderOrder = 3;
    group.add(tag);
    return { id, x, z, group, head, body, face, tag, outline };
  });
  const floor = bake(room);
  const targets = people.flatMap((p) => [p.body, p.face, p.tag]);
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
    return people.find((p) => p.body === object || p.face === object || p.tag === object);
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
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let view: View = { angle: 0, zoom: false, selected: undefined },
    frame = 0,
    last = 0;
  const look = new T.Vector3(),
    offset = new T.Vector3(),
    aim = new T.Vector3();
  let visible = true;
  const visibility = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true;
  });
  visibility.observe(canvas);
  let yaw = 0,
    size = 0;
  function draw(time: number) {
    frame = requestAnimationFrame(draw);
    if (
      !visible ||
      time - last < 40 ||
      document.hidden ||
      !canvas.clientWidth ||
      !canvas.clientHeight
    )
      return;
    const dt = Math.min(0.1, (time - last) / 1000);
    last = time;
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    const ratio = w / h;
    const focus = people.find((p) => p.id === view.selected);
    const close = view.zoom && focus;
    const speed = reduced.matches || size === 0 ? 1 : 1 - Math.exp(-dt * 9);
    yaw += (0.13 + view.angle * 0.28 - yaw) * speed;
    const c = Math.abs(Math.cos(yaw)),
      s = Math.abs(Math.sin(yaw));
    const tilt = close ? 0.32 : 0.62;
    const span = close
      ? Math.max(4.5, 4.8 / ratio)
      : Math.max(
          (width * c + depth * s + 0.65) / ratio,
          (depth * c + width * s) * Math.sin(tilt) + 4.4,
        );
    size += (span - size) * speed;
    look.lerp(aim.set(close ? focus.x : 0, close ? 1.42 : 1.05, close ? focus.z : 0), speed);
    camera.left = (-size * ratio) / 2;
    camera.right = -camera.left;
    camera.top = size / 2;
    camera.bottom = -camera.top;
    camera.position.copy(look).add(offset.setFromSphericalCoords(45, Math.PI / 2 - tilt, yaw));
    camera.lookAt(look);
    camera.updateProjectionMatrix();
    people.forEach((p, i) => {
      const active = p === focus;
      p.group.visible = !close || active;
      p.outline.visible = active;
      p.tag.visible = !close || active;
      p.tag.material.color.set(active ? "#ffce78" : "#ffffff");
      p.head.rotation.y = active ? yaw : Math.sin(i * 7) * 0.29;
      p.head.rotation.x =
        (active ? -0.24 : 0.08) + (reduced.matches ? 0 : 0.047 * Math.sin(time * 0.0017 + i));
    });
    renderer.render(scene, camera);
    if (!canvas.dataset.rendered) canvas.dataset.rendered = "true";
  }
  const resize = new ResizeObserver(() =>
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false),
  );
  resize.observe(canvas);
  frame = requestAnimationFrame(draw);
  return {
    setView: (v) => {
      view = v;
    },
    dispose: () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      visibility.disconnect();
      canvas.removeEventListener("click", click);
      canvas.removeEventListener("pointermove", move);
      for (const p of people) {
        p.body.geometry.dispose();
        p.face.geometry.dispose();
        p.tag.material.map?.dispose();
        p.tag.material.dispose();
        p.outline.geometry.dispose();
        p.outline.material.dispose();
      }
      for (const resource of [
        box,
        round,
        tube,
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
