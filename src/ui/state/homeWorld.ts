import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";

import type { Room } from "../../matrix";

const ENTER_HOME_KEY = "buzzar.enterHomeOnStartup";

/** The saved setting, read now: atomWithStorage only reads it once the atom is first used, a render too late for
 * start-up, which decided on the default (on) and went in even with the setting off. */
function savedEnterHome(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(ENTER_HOME_KEY) ?? "true");
    return typeof saved === "boolean" ? saved : true;
  } catch {
    return true;
  }
}

/** Buzzar: enter your Home World when Buzzar starts (Settings → Worlds; this browser). On by default. */
export const enterHomeOnStartupAtom = atomWithStorage(ENTER_HOME_KEY, savedEnterHome());

/**
 * Buzzar: your Home World, once checked at startup (hooks/useHomeWorld). `bundled`: the one that ships with Buzzar
 * (HOME_WORLD_ID, matrix/localWorld.ts); otherwise a world you chose.
 */
export type HomeWorldState = { status: "checking" } | { status: "ready"; roomId: string; bundled: boolean };
export const homeWorldAtom = atom<HomeWorldState>({ status: "checking" });

/** Buzzar: Home World rooms an earlier Buzzar made for you, still joined and not kept (LegacyHomeWorldDialog). */
export const legacyHomeWorldsAtom = atom<Room[]>([]);
