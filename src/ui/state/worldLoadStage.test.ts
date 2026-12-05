import { describe, expect, it } from "vitest";

import { SHADER_WAIT_MS, worldLoadPercent } from "./worldLoadStage";

describe("worldLoadPercent", () => {
  it("fills the download's share from the bytes received", () => {
    expect(worldLoadPercent("download", 0, 0)).toBe(0);
    expect(worldLoadPercent("download", 0.5, 0)).toBe(35);
    expect(worldLoadPercent("download", 1, 0)).toBe(70);
  });

  it("keeps moving through a download of unknown size, without finishing it", () => {
    const early = worldLoadPercent("download", undefined, 1000);
    const late = worldLoadPercent("download", undefined, 600000);
    expect(early).toBeGreaterThan(0);
    expect(late).toBeGreaterThan(early);
    expect(late).toBeLessThan(70);
  });

  it("never stops on one number after the download", () => {
    for (const stage of ["build", "join", "enter"] as const) {
      const start = worldLoadPercent(stage, 1, 0);
      expect(worldLoadPercent(stage, 1, 2000)).toBeGreaterThan(start);
    }
  });

  it("only goes forward from one step to the next", () => {
    const steps = ["download", "build", "join", "enter", "graphics"] as const;
    for (let i = 1; i < steps.length; i++) {
      // The end of a long step is still below the start of the next.
      expect(worldLoadPercent(steps[i - 1], 1, 600000)).toBeLessThanOrEqual(worldLoadPercent(steps[i], 1, 0));
    }
  });

  it("reaches 100% when the shader wait's cap runs out", () => {
    expect(worldLoadPercent("graphics", 1, 0)).toBe(90);
    expect(worldLoadPercent("graphics", 1, SHADER_WAIT_MS / 2)).toBe(95);
    expect(worldLoadPercent("graphics", 1, SHADER_WAIT_MS)).toBe(100);
  });
});
