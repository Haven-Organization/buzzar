import { describe, expect, test } from "vitest";

import { CursorWarpFilter } from "./cursorWarp";

const x = (...xs: number[]) => xs.map((movementX) => ({ movementX, movementY: 0 }));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

function run(filter: CursorWarpFilter, events: number[][], held = true) {
  return events.map((event) => sum(event) + filter.correction(x(...event), held, 1699, 1359, 0).x);
}

describe("CursorWarpFilter", () => {
  test("takes out jumps recorded in Electron 44 on X11", () => {
    expect(run(new CursorWarpFilter(), [[60, 60, 60], [60, -540, 60, 60, 60], [60]])).toEqual([180, 300, 60]);
    expect(run(new CursorWarpFilter(), [[120, 120], [-480, 120, 120, 120], [120]])).toEqual([240, 480, 120]);
    expect(run(new CursorWarpFilter(), [[-60, -60], [540], [-60]])).toEqual([-120, -60, -60]);
  });

  test("takes out both axes when the cursor was near one edge only", () => {
    const filter = new CursorWarpFilter();
    filter.correction([{ movementX: 2, movementY: 40 }], true, 1699, 1359, 0);
    expect(filter.correction([{ movementX: -298, movementY: -440 }], true, 1699, 1359, 0)).toEqual({
      x: 300,
      y: 480,
      jumps: 1,
    });
  });

  test("fast flicks, turns and merged events are kept", () => {
    const events = [
      [90, 90, 90, 90, 90],
      [-90, -120, -150],
      [150, 200, 250, 250],
    ];
    expect(run(new CursorWarpFilter(), events)).toEqual(events.map(sum));
  });

  test("large movements that go on are the mouse's", () => {
    expect(run(new CursorWarpFilter(), [[600], [600], [600]])).toEqual([0, 600, 600]);
  });

  test("leaves movement alone with no button held, except just after letting go", () => {
    expect(run(new CursorWarpFilter(), [[60], [-540]], false)).toEqual([60, -540]);

    const filter = new CursorWarpFilter();
    filter.correction(x(60), true, 1699, 1359, 1000);
    expect(filter.correction(x(-540), false, 1699, 1359, 1050).jumps).toBe(1);
    filter.correction(x(60), false, 1699, 1359, 1060);
    expect(filter.correction(x(-540), false, 1699, 1359, 1300).jumps).toBe(0);
  });
});
