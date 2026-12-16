import * as T from "three";
import { Reflector } from "three/examples/jsm/objects/Reflector.js";
import { halo, marble, randomSource, sky } from "./painting.js";
import type { RoomId } from "./rooms.js";
import { ROOMS } from "./rooms.js";

const gold = 0xd99b4f,
  bronze = 0x80522a,
  wood = 0x45251d,
  stone = 0x55494a,
  dark = 0x171a25,
  ivory = 0xe3c094;
const pi = Math.PI;
export function buildHall(scene: T.Scene, room: RoomId, small: boolean) {
  const rand = randomSource();
  const accent = ROOMS[room].color;
  const shapes = {
    box: new T.BoxGeometry(),
    shaft: new T.CylinderGeometry(1, 1, 1, 24),
    orb: new T.SphereGeometry(1, 16, 12),
    arc: new T.TorusGeometry(1, 0.056, 8, 48, pi),
    ring: new T.TorusGeometry(1, 0.013, 6, 80),
    band: new T.TorusGeometry(1, 0.041, 8, 80),
  };
  const batches = new Map<T.BufferGeometry, { color: number; matrix: T.Matrix4 }[]>();
  function add(
    geometry: T.BufferGeometry,
    color: number,
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rx = 0,
    ry = 0,
    rz = 0,
  ) {
    const batch = batches.get(geometry) ?? [];
    batch.push({
      color,
      matrix: new T.Matrix4().compose(
        new T.Vector3(x, y, z),
        new T.Quaternion().setFromEuler(new T.Euler(rx, ry, rz)),
        new T.Vector3(sx, sy, sz),
      ),
    });
    batches.set(geometry, batch);
  }
  const box = (
    color: number,
    x: number,
    y: number,
    z: number,
    w: number,
    h: number,
    d: number,
    angle = 0,
  ) => add(shapes.box, color, x, y, z, w, h, d, 0, angle);
  const column = (color: number, x: number, y: number, z: number, r: number, h: number) =>
    add(shapes.shaft, color, x, y, z, r, h, r);
  const bead = (color: number, x: number, y: number, z: number, r: number) =>
    add(shapes.orb, color, x, y, z, r, r, r);
  const ring = (
    color: number,
    x: number,
    y: number,
    z: number,
    r: number,
    horizontal = false,
    thick = false,
  ) => add(thick ? shapes.band : shapes.ring, color, x, y, z, r, r, r, horizontal ? pi / 2 : 0);
  const glow = halo();
  const lamps: T.Sprite[] = [];
  function light(x: number, y: number, z: number, size: number, color = 0xff992e) {
    const sprite = new T.Sprite(
      new T.SpriteMaterial({
        map: glow,
        color,
        blending: T.AdditiveBlending,
        transparent: true,
        depthWrite: false,
      }),
    );
    sprite.scale.setScalar(size);
    sprite.position.set(x, y, z);
    scene.add(sprite);
    lamps.push(sprite);
  }
  function point(x: number, y: number, z: number, color: number, power: number, range: number) {
    const bulb = new T.PointLight(color, power, range, 1.65);
    bulb.position.set(x, y, z);
    scene.add(bulb);
    return bulb;
  }
  scene.background = new T.Color(0x091320);
  scene.fog = new T.FogExp2(0x172439, 0.023);
  scene.add(new T.HemisphereLight(0xd6e2ff, 0xaf8461, 0.89));
  const moon = new T.DirectionalLight(0xa8d4ff, 1.7);
  moon.position.set(-4, 9, -8);
  scene.add(moon);
  point(0, 6, -9, 0x8bcaff, 64, 18);
  point(0, 4.6, 6.5, 0xffce99, 12, 12);
  const hearth = point(0, 3, -4, 0xff9938, 30, 10);
  const floor = new Reflector(new T.PlaneGeometry(23, 34), {
    textureWidth: small ? 320 : 768,
    textureHeight: small ? 320 : 512,
    color: 0x777b8a,
    clipBias: 0.002,
  });
  floor.rotation.x = -pi / 2;
  scene.add(floor);
  const tiles = marble();
  tiles.wrapS = tiles.wrapT = T.RepeatWrapping;
  tiles.repeat.set(3, 4);
  const tile = new T.Mesh(
    new T.PlaneGeometry(23, 34),
    new T.MeshPhongMaterial({
      map: tiles,
      transparent: true,
      opacity: 0.64,
      specular: 0x8e7660,
      shininess: 35,
    }),
  );
  tile.rotation.x = -pi / 2;
  tile.position.y = 0.006;
  scene.add(tile);
  for (const r of [2.8, 3.03, 4.12, 4.26]) ring(gold, 0, 0.018, 1.5, r, true);
  for (let i = 0; i < 48; i++) {
    const a = (i * pi) / 24;
    box(
      gold,
      3.6 * Math.sin(a),
      0.018,
      1.5 + 3.6 * Math.cos(a),
      0.034,
      0.024,
      i % 3 === 0 ? 0.9 : 0.23,
      a,
    );
  }
  box(dark, 0, 7, -12.6, 23, 15, 0.55);
  box(wood, 0, 14, 0, 22, 0.5, 30);
  const windowPane = new T.Mesh(
    new T.CircleGeometry(5, 128),
    new T.MeshBasicMaterial({ map: sky(room), fog: false }),
  );
  windowPane.position.set(0, 7, -12.2);
  scene.add(windowPane);
  for (const r of [5.6, 5.33, 5.1, 4.89, 4.02, 3.91])
    ring(r === 5.33 ? stone : gold, 0, 7, -12, r, false, r === 5.33 || r === 5.1);
  for (let i = 0; i < 32; i++) {
    const a = (i * pi) / 16,
      s = Math.sin(a),
      c = Math.cos(a);
    ring(bronze, 4.44 * s, 7 + 4.44 * c, -11.98, 0.43, false, true);
    add(shapes.box, gold, 4.44 * s, 7 + 4.44 * c, -11.96, 0.038, 1.04, 0.09, 0, 0, -a);
    bead(gold, 5.34 * s, 7 + 5.34 * c, -11.7, 0.083);
  }
  for (const x of [-3, -2, -1, 1, 2, 3])
    box(bronze, x, 7, -12.05, 0.06, 2 * Math.sqrt(16 - x * x), 0.12);
  for (const y of [5, 7, 9])
    box(bronze, 0, y, -12.06, 2 * Math.sqrt(16 - (7 - y) ** 2), 0.06, 0.12);
  // Fan vaults, fluted columns, mezzanine balusters and individual leather spines.
  const spines = [0x5b2420, 0x243c40, 0x9b5227, 0x78452d, 0x343041, 0x854236, 0x353525, 0x493827];
  for (const sign of [-1, 1]) {
    const x = 6.85 * sign;
    point(sign * 6.5, 4.4, -1.4, 0xffae58, 50, 14);
    box(wood, sign * 10.2, 6, 0, 0.6, 14, 28);
    for (let j = 0; j < 5; j++) {
      const z = -11.4 + j * 5.4;
      column(stone, x, 5.2, z, 0.46, 10.4);
      for (let k = 0; k < 16; k++) {
        const a = (pi * k) / 8;
        column(
          k % 4 === 0 ? bronze : 0x776458,
          x + Math.sin(a) * 0.465,
          5.1,
          z + Math.cos(a) * 0.465,
          0.052,
          8.85,
        );
      }
      for (const [y, r, h, color] of [
        [0.32, 0.79, 0.64, stone],
        [0.67, 0.73, 0.09, gold],
        [0.8, 0.62, 0.2, bronze],
        [1, 0.54, 0.14, gold],
        [4.9, 0.52, 0.09, gold],
        [5.15, 0.51, 0.04, gold],
        [9.4, 0.58, 0.12, gold],
        [9.58, 0.69, 0.2, bronze],
        [9.86, 0.84, 0.36, stone],
        [10.1, 0.9, 0.1, gold],
      ] as const)
        column(color, x, y, z, r, h);
      for (let k = 0; k < 8; k++)
        bead(
          gold,
          x + 0.63 * Math.sin((k * pi) / 4),
          9.77,
          z + 0.63 * Math.cos((k * pi) / 4),
          0.138,
        );
      if (j === 4) continue;
      for (const r of [2.5, 2.72])
        add(shapes.arc, r === 2.5 ? gold : stone, x, 9.9, z + 2.7, r, r, r, 0, pi / 2);
      for (const r of [6.55, 6.85])
        add(shapes.arc, r === 6.55 ? bronze : stone, 0, 9.92, z, r, r * 0.54, r);
      const bay = z + 2.7;
      box(wood, sign * 8.53, 5.7, bay, 3.1, 0.35, 5.4);
      for (const y of [5.43, 5.87, 6.82]) box(gold, sign * 7, y, bay, 0.16, 0.09, 5.4);
      for (let i = 0; i < 15; i++) column(bronze, sign * 7, 6.3, z + i * 0.36, 0.055, 0.92);
      for (let row = 0; row < 14; row++) {
        const y = 0.35 + row * 0.77;
        box(wood, sign * 9.45, y, bay, 0.94, 0.13, 5.38);
        box(bronze, sign * 8.97, y, bay, 0.06, 0.047, 5.38);
        if (room === "gallery" || room === "screening") continue;
        for (let i = 0; i < 25; i++) {
          const h = 0.36 + rand() * 0.27,
            bz = z + 0.18 + i * 0.208;
          box(
            spines[Math.floor(rand() * spines.length)]!,
            sign * 9.42,
            y + h / 2 + 0.06,
            bz,
            0.55,
            h,
            0.18,
          );
          box(gold, sign * 9.13, y + 0.17, bz, 0.025, 0.03, 0.16);
        }
      }
      if (room === "gallery" || room === "screening" || j === 0) {
        for (let i = 0; i < 20; i++) {
          const h = room === "screening" ? 10 : 6.8;
          column(
            accent,
            sign * (8.67 + Math.sin(i * 1.7) * 0.13),
            11 - h / 2,
            bay - 2.28 + i * 0.24,
            0.17,
            h,
          );
        }
        box(gold, sign * 8.36, room === "screening" ? 1.18 : 4.38, bay, 0.08, 0.09, 4.85);
      }
      // Suspended two-tier lanterns.
      const lx = sign * 5.62,
        ly = 5.33 + j * 0.38;
      column(bronze, lx, ly + 3.55, bay, 0.024, 7);
      for (const y of [ly, ly + 0.84]) {
        ring(gold, lx, y, bay, 0.48, true, true);
        column(gold, lx, y, bay, 0.31, 0.064);
      }
      for (let k = 0; k < 8; k++) {
        const px = lx + Math.sin((k * pi) / 4) * 0.42,
          pz = bay + Math.cos((k * pi) / 4) * 0.42;
        column(gold, px, ly + 0.43, pz, 0.024, 0.86);
        bead(ivory, px, ly - 0.13, pz, 0.068);
      }
      light(lx, ly + 0.45, bay, 3.6);
      const lantern = new T.Mesh(
        new T.CylinderGeometry(0.245, 0.245, 0.79, 8),
        new T.MeshBasicMaterial({ color: 0xffdf97 }),
      );
      lantern.position.set(lx, ly + 0.42, bay);
      scene.add(lantern);
      for (let k = 0; k < 3; k++) {
        const px = x - sign * 0.53,
          pz = z + (k - 1) * 0.24;
        column(gold, px, 3.25, pz, 0.074, 0.48);
        light(px, 3.6, pz, 1.12);
        light(px, 3.6, pz, 0.34, 0xffefb1);
      }
    }
    for (let step = 0; step < 11; step++) {
      const h = 0.145 * (step + 1);
      box(stone, sign * 3.55, h / 2, -5 - step * 0.47, 3.25, h, 0.48);
      box(gold, sign * 3.55, h, -4.76 - step * 0.47, 3.25, 0.036, 0.04);
    }
  }
  box(wood, 0, 0.8, -10.88, 16, 1.6, 2.45);
  for (const y of [1.65, 2.52]) box(gold, 0, y, -9.74, 13, 0.08, 0.12);
  for (let i = -17; i <= 17; i++) column(bronze, 0.36 * i, 2.08, -9.74, 0.053, 0.88);
  for (let i = 0; i < 4; i++)
    column(i % 2 ? gold : stone, 0, 0.16 + i * 0.27, -4, 2.35 - i * 0.23, 0.28);
  const orbit = new T.Group();
  orbit.position.set(0, 4.66, -4);
  scene.add(orbit);
  const bands: T.Mesh[] = [];
  if (room === "screening") {
    box(gold, 0, 4.8, -5.8, 9.55, 5.4, 0.33);
    box(dark, 0, 4.8, -5.6, 9.32, 5.18, 0.15);
    const screen = new T.Mesh(
      new T.PlaneGeometry(9, 4.94),
      new T.MeshBasicMaterial({ map: sky(room) }),
    );
    screen.position.set(0, 4.8, -5.48);
    scene.add(screen);
    for (const side of [-1, 1])
      for (let k = 0; k < 11; k++)
        column(accent, side * (4.57 + k * 0.16), 4.5, -5.2 + Math.sin(k) * 0.14, 0.18, 9);
  } else if (room === "gallery") {
    // A suspended crystal chandelier above the portrait stands.
    column(gold, 0, 10, -4, 0.045, 7);
    for (let tier = 0; tier < 3; tier++) {
      const radius = 2.35 - tier * 0.63,
        y = 6.5 - tier * 0.65;
      ring(gold, 0, y, -4, radius, true, true);
      ring(gold, 0, y + 0.17, -4, radius, true);
      for (let i = 0; i < 24; i++) {
        const a = (i * pi) / 12,
          x = radius * Math.sin(a),
          z = -4 + radius * Math.cos(a);
        column(gold, x, y + 0.2, z, 0.035, 0.42);
        const crystal = new T.Mesh(
          new T.OctahedronGeometry(0.12),
          new T.MeshPhongMaterial({
            emissive: i % 2 ? 0x94542b : 0xa9834a,
            color: 0xffe9b9,
            specular: 0xffffff,
          }),
        );
        crystal.position.set(x, y - 0.32, z);
        crystal.scale.y = i % 2 ? 2 : 3;
        scene.add(crystal);
        if (i % 3 === 0) light(x, y + 0.41, z, 1.65, 0xffce79);
      }
    }
    for (let i = 0; i < 8; i++) {
      const a = (i * pi) / 4;
      add(
        shapes.shaft,
        bronze,
        1.17 * Math.sin(a),
        7.88,
        -4 + 1.17 * Math.cos(a),
        0.028,
        3.6,
        0.028,
        0,
        a,
        0.7,
      );
    }
    point(0, 5.9, -4, 0xffc573, 35, 8);
  } else if (room === "library" || room === "french") {
    // A monumental open volume and a pair of reading lamps.
    column(wood, 0, 2.55, -4, 0.35, 3.6);
    column(gold, 0, 4.14, -4, 0.58, 0.21);
    for (const sign of [-1, 1]) {
      const a = sign * 0.22;
      box(accent, sign * 1.3, 5.02, -4, 2.66, 3.26, 0.22, a);
      box(ivory, sign * 1.27, 5.02, -3.81, 2.5, 3.04, 0.21, a);
      box(gold, sign * 1.26, 6, -3.65, 1.7, 0.056, 0.04, a);
      for (let line = 0; line < 10; line++) {
        box(bronze, sign * 1.26, 5.69 - line * 0.16, -3.65, 1.34 + rand() * 0.61, 0.022, 0.04, a);
      }
      column(gold, sign * 3.05, 2.87, -4, 0.06, 4.1);
      bead(ivory, sign * 3.05, 5.03, -4, 0.2);
      light(sign * 3.05, 5.03, -3.8, 2);
    }
    box(0x7d1822, 0.24, 4.78, -3.39, 0.14, 3.52, 0.04);
  } else if (room === "lists") {
    // An astronomical clock for the reading and watching queues.
    column(bronze, 0, 2, -4, 0.45, 2);
    add(shapes.shaft, accent, 0, 5, -4, 2.35, 0.24, 2.35, pi / 2);
    for (const r of [2.36, 2.13, 1.7, 1.62]) ring(gold, 0, 5, -3.83, r);
    for (let i = 0; i < 60; i++) {
      const a = (i * pi) / 30;
      add(
        shapes.box,
        gold,
        1.94 * Math.sin(a),
        5 + 1.94 * Math.cos(a),
        -3.77,
        i % 5 ? 0.025 : 0.105,
        i % 5 ? 0.15 : 0.36,
        0.04,
        0,
        0,
        -a,
      );
    }
    for (const [length, angle] of [
      [1.28, -0.9],
      [1.78, 0.76],
    ] as const) {
      add(
        shapes.box,
        gold,
        (length / 2) * Math.sin(angle),
        5 + (length / 2) * Math.cos(angle),
        -3.73,
        0.085,
        length,
        0.055,
        0,
        0,
        -angle,
      );
    }
    bead(gold, 0, 5, -3.55, 0.16);
  } else {
    column(bronze, 0, 1.66, -4, 0.48, 1.3);
    for (let k = 0; k < 5; k++)
      column(gold, 0, 1.25 + k * 0.23, -4, 0.58 + 0.23 * Math.cos(k * 1.46), 0.065);
    for (let i = 0; i < 5; i++) {
      const r = 2.23 - i * 0.35;
      const band = new T.Mesh(
        new T.TorusGeometry(r, 0.039, 10, 112),
        new T.MeshPhongMaterial({
          color: gold,
          emissive: 0x814113,
          specular: 0xfff1ae,
          shininess: 60,
        }),
      );
      band.rotation.set(i * 0.65, i * 0.72, i * 0.45);
      orbit.add(band);
      bands.push(band);
      const ticks = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), band.material, 32);
      for (let k = 0; k < 32; k++) {
        const a = (k * pi) / 16;
        ticks.setMatrixAt(
          k,
          new T.Matrix4()
            .makeRotationZ(-a)
            .scale(new T.Vector3(0.019, k % 4 ? 0.072 : 0.158, 0.04))
            .setPosition(r * Math.sin(a), r * Math.cos(a), 0),
        );
      }
      band.add(ticks);
      const planet = new T.Mesh(
        new T.SphereGeometry(0.09 + i * 0.016, 20, 16),
        new T.MeshPhongMaterial({ color: i % 2 ? accent : gold, specular: 0xffffff }),
      );
      planet.position.x = r;
      band.add(planet);
    }
    orbit.add(
      new T.Mesh(new T.SphereGeometry(0.42, 48, 32), new T.MeshBasicMaterial({ color: 0xffecac })),
    );
    light(0, 4.66, -3.56, 4.5);
    light(0, 4.66, -3.55, 2, 0xffd465);
  }
  for (const [geometry, items] of batches) {
    const mesh = new T.InstancedMesh(
      geometry,
      new T.MeshPhongMaterial({ specular: 0x574433, shininess: 30 }),
      items.length,
    );
    items.forEach(({ matrix, color }, i) => {
      mesh.setMatrixAt(i, matrix);
      mesh.setColorAt(i, new T.Color(color));
    });
    scene.add(mesh);
  }
  const dust = new T.BufferGeometry();
  dust.setAttribute(
    "position",
    new T.Float32BufferAttribute(
      Array.from({ length: small ? 1050 : 2700 }, (_, i) =>
        i % 3 === 1 ? rand() * 11 : rand() * 19 - 10,
      ),
      3,
    ),
  );
  const motes = new T.Points(
    dust,
    new T.PointsMaterial({
      map: glow,
      size: 0.085,
      transparent: true,
      opacity: 0.83,
      color: 0xffda88,
      depthWrite: false,
      blending: T.AdditiveBlending,
    }),
  );
  scene.add(motes);
  return {
    floor,
    animate(time: number) {
      hearth.intensity =
        room === "atrium" ? 24 + Math.sin(time * 2.3) * 3 : 10 + Math.sin(time * 2.3) * 3;
      bands.forEach((b, i) => {
        b.rotation.y = i * 0.72 + time * (i % 2 ? -0.22 : 0.18);
        b.rotation.x = i * 0.65 + 0.4 * Math.sin(time * 0.35 + i);
      });
      motes.position.y = Math.sin(time * 0.16) * 1.4;
      motes.rotation.y = time * 0.019;
      lamps.forEach((lamp, i) => {
        lamp.material.opacity =
          0.91 + 0.08 * Math.sin(time * 3.2 + i) + 0.01 * Math.cos(time * 11 + i);
      });
    },
  };
}
