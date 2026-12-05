import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PadButton } from "./gamepad.common";
import { startGamepadPolling } from "./gamepad.main";
import { resetVirtualPad, virtualPad } from "./touchControls";

/** The touch buttons' presses (1) and releases (0) the game was sent, with when. */
function startTouch(active = () => true) {
  const sent: [number, number, number][] = [];
  const stop = startGamepadPolling((_source, _component, value, ...rest) => {
    const index = rest[rest.length - 1];
    if (index !== PadButton.Sprint) sent.push([index, value, performance.now()]);
  }, active);
  return { sent, stop };
}

describe("touch buttons", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "performance"] });
    resetVirtualPad();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetVirtualPad();
  });

  test("a tap made between two reads still counts, and lasts long enough for the game to see", () => {
    const { sent, stop } = startTouch();
    virtualPad.buttons.set(PadButton.A, 1);
    virtualPad.taps.add(PadButton.A);
    virtualPad.buttons.delete(PadButton.A);
    vi.advanceTimersByTime(8);
    expect(sent).toEqual([[PadButton.A, 1, 8]]);
    vi.advanceTimersByTime(80);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(40);
    expect(sent[1].slice(0, 2)).toEqual([PadButton.A, 0]);
    expect(sent[1][2] - sent[0][2]).toBeGreaterThanOrEqual(100);
    stop();
  });

  test("a long press is let go of when the finger lifts", () => {
    const { sent, stop } = startTouch();
    virtualPad.buttons.set(PadButton.RT, 1);
    virtualPad.taps.add(PadButton.RT);
    vi.advanceTimersByTime(500);
    expect(sent).toEqual([[PadButton.RT, 1, 8]]);
    virtualPad.buttons.delete(PadButton.RT);
    vi.advanceTimersByTime(8);
    expect(sent[1]).toEqual([PadButton.RT, 0, 504]);
    stop();
  });

  test("touch presses don't need the page to have focus, a gamepad's do", () => {
    const asked: boolean[] = [];
    const { sent, stop } = startTouch();
    stop();
    const second = startGamepadPolling(
      (_s, _c, value, ...rest) => sent.push([rest[rest.length - 1], value, 0]),
      (touch) => {
        asked.push(touch);
        return touch;
      }
    );
    virtualPad.buttons.set(PadButton.X, 1);
    virtualPad.taps.add(PadButton.X);
    vi.advanceTimersByTime(8);
    expect(asked).toContain(true);
    expect(sent.some(([index, value]) => index === PadButton.X && value === 1)).toBe(true);
    second();
  });
});
