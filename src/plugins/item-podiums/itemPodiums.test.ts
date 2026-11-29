import { describe, expect, test } from "vitest";

import { BUILTIN_ITEMS } from "../spawnables/builtinItems";
import { fitPreview, resolvePodiumItem } from "./itemPodiums.game";

describe("resolvePodiumItem", () => {
  test("mxc and built-in Items are allowed", () => {
    expect(resolvePodiumItem("mxc://example.org/abc")).toBe("mxc://example.org/abc");
    expect(resolvePodiumItem("buzzar-builtin:water-gun")).toBe(BUILTIN_ITEMS[0].mxc);
  });

  test("anything else is refused", () => {
    for (const uri of [
      undefined,
      "",
      "buzzar-builtin:nothing",
      "https://evil.example/a.glb",
      "//evil.example/a.glb",
      "items/a.glb",
      "data:model/gltf-binary;base64,AA",
      "mxc://example.org/../a",
    ]) {
      expect(resolvePodiumItem(uri)).toBeUndefined();
    }
  });
});

describe("fitPreview", () => {
  test("scales the longest side to the size and centres it", () => {
    const { scale, offset } = fitPreview({ min: [0, 0, -3], max: [1, 1, 1] }, 0.8);
    expect(scale).toBeCloseTo(0.2);
    [-0.1, -0.1, 0.2].forEach((v, i) => expect(offset[i]).toBeCloseTo(v));
  });

  test("a file with no size is left alone", () => {
    expect(fitPreview({ min: [1, 1, 1], max: [1, 1, 1] }, 0.8).scale).toBe(1);
  });
});
