import { describe, expect, it } from "vitest";

import { minResolutionScale, nextRefreshInterval, nextResolutionScale } from "./DynamicResolutionSystem";

describe("dynamic resolution (Third Room #211)", () => {
  const refresh = 1 / 60;

  it("drops after two slow seconds, down to half", () => {
    const c = { slow: 0, smooth: 0 };
    let scale = 1;
    scale = nextResolutionScale(scale, 1 / 30, refresh, c);
    expect(scale).toBe(1);
    scale = nextResolutionScale(scale, 1 / 30, refresh, c);
    expect(scale).toBe(0.9);
    for (let i = 0; i < 40; i++) scale = nextResolutionScale(scale, 1 / 20, refresh, c);
    expect(scale).toBe(0.5);
  });

  it("goes back up after four smooth seconds, up to full", () => {
    const c = { slow: 0, smooth: 0 };
    let scale = 0.7;
    for (let i = 0; i < 3; i++) scale = nextResolutionScale(scale, refresh, refresh, c);
    expect(scale).toBe(0.7);
    scale = nextResolutionScale(scale, refresh, refresh, c);
    expect(scale).toBe(0.8);
    for (let i = 0; i < 40; i++) scale = nextResolutionScale(scale, refresh, refresh, c);
    expect(scale).toBe(1);
  });

  it("holds steady in between", () => {
    const c = { slow: 0, smooth: 0 };
    let scale = 0.8;
    for (let i = 0; i < 20; i++) scale = nextResolutionScale(scale, refresh * 1.18, refresh, c);
    expect(scale).toBe(0.8);
  });

  it("stops at its lowest scale", () => {
    const c = { slow: 0, smooth: 0 };
    let scale = 1;
    for (let i = 0; i < 40; i++) scale = nextResolutionScale(scale, 1 / 20, refresh, c, 0.75);
    expect(scale).toBe(0.75);
  });
});

describe("lowest resolution", () => {
  it("never draws under 0.75 screen pixels per CSS pixel", () => {
    expect(minResolutionScale(1)).toBe(0.75);
    expect(minResolutionScale(1.5)).toBe(0.5);
    expect(minResolutionScale(2)).toBe(0.5);
    expect(minResolutionScale(0.75)).toBe(1);
  });
});

describe("refresh interval estimate", () => {
  const sixty = Array.from({ length: 60 }, () => 1 / 60);

  it("ignores a catch-up frame", () => {
    const dts = [...sixty.slice(2), 0.03, 0.002];
    expect(nextRefreshInterval(1 / 60, dts)).toBeCloseTo(1 / 60, 5);
  });

  it("finds a faster display at once", () => {
    const dts = Array.from({ length: 144 }, () => 1 / 144);
    expect(nextRefreshInterval(1 / 60, dts)).toBeCloseTo(1 / 144, 5);
  });

  it("rises slowly while every frame is slow", () => {
    const dts = Array.from({ length: 30 }, () => 1 / 30);
    expect(nextRefreshInterval(1 / 60, dts)).toBeCloseTo((1 / 60) * 1.05, 5);
  });

  it("smooth 60 fps after a short frame lets the resolution climb back", () => {
    let refresh = nextRefreshInterval(1 / 60, [...sixty.slice(1), 0.001]);
    const c = { slow: 0, smooth: 0 };
    let scale = 0.5;
    for (let i = 0; i < 30; i++) {
      refresh = nextRefreshInterval(refresh, sixty);
      scale = nextResolutionScale(scale, 1 / 60, refresh, c);
    }
    expect(scale).toBe(1);
  });
});
