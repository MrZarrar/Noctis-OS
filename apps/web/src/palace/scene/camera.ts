export function cameraPose(aspect: number) {
  return { count: aspect < 0.81 ? 1 : aspect < 1.45 ? 3 : 5, z: 10.4, fov: aspect < 1 ? 64 : 58 };
}
export function exhibitPose(index: number, count: number) {
  const offset = index - (count - 1) / 2;
  return { x: offset * 2.45, z: 1.7 + offset * offset * 0.24, angle: -offset * 0.23 };
}
