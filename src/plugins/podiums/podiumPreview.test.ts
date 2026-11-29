import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import { fitScreen, imageAspect, podiumForm } from "./podiumPreview.common";

const PUBLIC = join(__dirname, "../../../public");

test("podiumForm: the podium's own form, then its file's, then 3D", () => {
  expect(podiumForm(undefined, undefined, false)).toBe("model");
  expect(podiumForm(undefined, "image", false)).toBe("image");
  expect(podiumForm("model", "image", false)).toBe("model");
  expect(podiumForm("sideways", "image", false)).toBe("image");
});

test("podiumForm: always images replaces only 3D ones", () => {
  expect(podiumForm("model", undefined, true)).toBe("image");
  expect(podiumForm(undefined, undefined, true)).toBe("image");
  expect(podiumForm("none", undefined, true)).toBe("none");
});

describe("imageAspect", () => {
  test("reads PNG and JPEG headers", () => {
    expect(imageAspect(readFileSync(join(PUBLIC, "avatars/previews/devil.png")))).toBe(0.75);
    expect(imageAspect(readFileSync(join(PUBLIC, "worlds/home/home-preview.jpg")))).toBeGreaterThan(1);
  });
  test("anything else is undefined", () => {
    expect(imageAspect(new Uint8Array([1, 2, 3, 4, 5]))).toBeUndefined();
    expect(imageAspect(new Uint8Array([0xff, 0xd8, 0xff]))).toBeUndefined();
  });
});

test("fitScreen keeps the picture's shape inside the limits", () => {
  expect(fitScreen(0.75, 0.8, 1)).toEqual([0.75, 1]);
  expect(fitScreen(1.6, 0.8, 1)).toEqual([0.8, 0.5]);
  expect(fitScreen(100, 0.8, 1)).toEqual([0.8, 0.4]);
});
