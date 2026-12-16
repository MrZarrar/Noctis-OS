import { describe, expect, it } from "vitest";
import { cameraPose, exhibitPose } from "./camera.js";

describe("Palace camera", () => {
  it.each([0.45, 0.9, 1.4, 2.4])(
    "keeps resting exhibits within the horizontal frustum at %s",
    (aspect) => {
      const camera = cameraPose(aspect);
      for (let i = 0; i < camera.count; i++) {
        const exhibit = exhibitPose(i, camera.count);
        const edge = Math.abs(exhibit.x) + 0.94;
        expect(edge).toBeLessThan(
          (camera.z - exhibit.z) * Math.tan((camera.fov * Math.PI) / 360) * aspect,
        );
      }
    },
  );
  it("puts the gallery at the centre of the atrium", () => {
    expect(exhibitPose(2, 5).x).toBe(0);
  });
});
