import { describe, expect, it } from "vitest";

import { boomDistance, RETURN_SPEED } from "./thirdPersonBoom";

describe("boomDistance", () => {
  it("keeps the wanted distance when nothing is in the way", () => {
    expect(boomDistance(2, undefined, undefined, 1 / 60)).toBe(2);
    expect(boomDistance(2, 5, 2, 1 / 60)).toBe(2);
  });

  it("pulls in to the surface at once", () => {
    expect(boomDistance(2, 0.7, 2, 1 / 60)).toBe(0.7);
    expect(boomDistance(2, 0, undefined, 1 / 60)).toBe(0);
  });

  it("eases back out once the way is clear", () => {
    const dt = 1 / 60;
    expect(boomDistance(2, undefined, 0.5, dt)).toBeCloseTo(0.5 + RETURN_SPEED * dt);
    expect(boomDistance(2, 1, 0.5, dt)).toBeCloseTo(0.5 + RETURN_SPEED * dt);
    expect(boomDistance(2, undefined, 1.99, dt)).toBe(2);
  });
});
