import { expect, test, vi } from "vitest";

import { LocalMedia } from "./calls";
import { SoloCall, soloNotice } from "./soloCall";

test("joins nothing, has nobody in it, and lets go of the microphone", async () => {
  const call = new SoloCall("!world:example.org");
  const stop = vi.fn();
  await call.join(new LocalMedia({ getTracks: () => [{ stop }] } as never));
  expect(stop).toHaveBeenCalledOnce();
  expect(call.hasJoined).toBe(false);
  expect(call.members.size).toBe(0);
  expect(call.localMedia).toBeUndefined();
  await call.leave();
});

test("says why", () => {
  expect(soloNotice("Your homeserver has no call server.")).toBe(
    "You're here on your own: you won't see or hear others, and they won't see you. Your homeserver has no call server."
  );
});
