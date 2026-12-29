import { describe, expect, it } from "vitest";

import { childPath, filesQuery, parentPath, shareBatches } from "./files-view.js";

describe("saving many files through a phone's share sheet", () => {
  const sized = (...sizes: number[]) => sizes.map((sizeBytes) => ({ sizeBytes }));

  it("groups files in order so no batch is over the limit", () => {
    expect(shareBatches(sized(4, 5, 3, 9, 1), 10)).toEqual([sized(4, 5), sized(3), sized(9, 1)]);
  });

  it("gives up when one file is too big to hold in memory", () => {
    expect(shareBatches(sized(4, 11), 10)).toBeUndefined();
  });
});

describe("paths in a shared folder", () => {
  it("steps down and back up", () => {
    expect(childPath("", "frames")).toBe("frames");
    expect(childPath("frames", "ep 1")).toBe("frames/ep 1");
    expect(parentPath("frames/ep 1")).toBe("frames");
    expect(parentPath("frames")).toBe("");
  });

  it("names the place for the core, encoded", () => {
    expect(filesQuery({ nodeId: "n-1", grantId: "tu" }, "frames/ep 1&2.png")).toBe(
      "node=n-1&root=tu&path=frames%2Fep+1%262.png",
    );
  });
});
