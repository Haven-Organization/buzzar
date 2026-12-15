import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";

import type { Room } from "../../matrix";

/** Buzzar: enter your Home World when Buzzar starts (Settings → Worlds; this browser). On by default. */
export const enterHomeOnStartupAtom = atomWithStorage("buzzar.enterHomeOnStartup", true);

/**
 * Buzzar: your Home World, once checked at startup (hooks/useHomeWorld). `bundled`: the one that ships with Buzzar
 * (HOME_WORLD_ID, matrix/localWorld.ts); otherwise a world you chose.
 */
export type HomeWorldState = { status: "checking" } | { status: "ready"; roomId: string; bundled: boolean };
export const homeWorldAtom = atom<HomeWorldState>({ status: "checking" });

/** Buzzar: Home World rooms an earlier Buzzar made for you, still joined and not kept (LegacyHomeWorldDialog). */
export const legacyHomeWorldsAtom = atom<Room[]>([]);
