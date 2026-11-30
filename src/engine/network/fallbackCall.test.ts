import { beforeEach, describe, expect, test, vi } from "vitest";

import { activeRelay, GroupCall, MESH_CALL_CAP, Room, Session } from "../../matrix";
import { chooseDialog } from "../../ui/views/components/confirm-dialog/ConfirmDialog";
import { CallChoiceCancelled, fallbackCall, NoCall } from "./createMatrixNetworkInterface";

vi.mock("../../ui/views/components/confirm-dialog/ConfirmDialog", () => ({ chooseDialog: vi.fn() }));
vi.mock("../../matrix", async () => ({ ...(await vi.importActual<object>("../../matrix")), activeRelay: vi.fn() }));

const choose = vi.mocked(chooseDialog);
const relay = vi.mocked(activeRelay);
const world = { id: "!world:example.org" } as Room;
const liveKit = { method: "livekit" } as GroupCall;
const mesh = { method: "mesh" } as GroupCall;

function makeSession({
  livekit = [] as string[],
  players = [] as string[],
  createCall = vi.fn(async () => mesh),
} = {}) {
  return {
    userId: "@me:example.org",
    callHandler: {
      openWorldCalls: async () => ({ livekit, mesh: players }),
      getCallForRoom: async () => undefined,
      createCall,
    },
  } as unknown as Session;
}

describe("fallbackCall", () => {
  beforeEach(() => {
    choose.mockReset();
    relay.mockReset();
  });

  test("with nobody in the LiveKit call, a peer-to-peer one without asking", async () => {
    // Another device of ours isn't anyone to miss.
    const session = makeSession({ livekit: ["@me:example.org"] });
    expect(await fallbackCall(session, world, liveKit, "No LiveKit.")).toBe(mesh);
    expect(choose).not.toHaveBeenCalled();
  });

  test("with players in it, asks: peer-to-peer, alone, or not at all", async () => {
    const session = makeSession({ livekit: ["@friend:example.org"] });
    choose.mockResolvedValueOnce("confirm");
    expect(await fallbackCall(session, world, liveKit, "Declined.")).toBe(mesh);
    choose.mockResolvedValueOnce("alternative");
    await expect(fallbackCall(session, world, liveKit, "Declined.")).rejects.toThrow(NoCall);
    choose.mockResolvedValueOnce("cancel");
    await expect(fallbackCall(session, world, liveKit, "Declined.")).rejects.toThrow(CallChoiceCancelled);
    expect(choose.mock.calls[0][0]).toMatchObject({ alternativeLabel: "Enter Alone" });
  });

  test("alone when peer-to-peer can't be had either", async () => {
    const createCall = vi.fn(async () => {
      throw new Error("M_FORBIDDEN");
    });
    await expect(fallbackCall(makeSession({ createCall }), world, liveKit, "x")).rejects.toThrow(NoCall);
    await expect(fallbackCall(makeSession(), world, mesh, "x")).rejects.toThrow(NoCall);
    const players = Array.from({ length: MESH_CALL_CAP }, (_, i) => `@${i}:example.org`);
    await expect(fallbackCall(makeSession({ players }), world, liveKit, "x")).rejects.toThrow("full");
  });

  test("always alone on Haven's world relay, which has no peer-to-peer calls", async () => {
    relay.mockReturnValue({} as never);
    const createCall = vi.fn(async () => mesh);
    const session = makeSession({ livekit: ["@friend:example.org"], createCall });
    await expect(fallbackCall(session, world, liveKit, "x")).rejects.toThrow(NoCall);
    expect(choose).not.toHaveBeenCalled();
    expect(createCall).not.toHaveBeenCalled();
  });
});
