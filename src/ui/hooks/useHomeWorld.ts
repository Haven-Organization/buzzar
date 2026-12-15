import { useEffect } from "react";
import { useSetAtom } from "jotai";

import { HOME_WORLD_ID, Room, Session, setHomeWorldContent } from "../../matrix";
import defaultWorlds from "../../../res/defaultWorlds.json";
import { getSessionAuth } from "../utils/avatarMatrix";
import { getJoinedRoomIds, WORLD_ROOM_TYPE } from "../utils/buzzarSpace";
import { useMatrix } from "./useMatrix";
import { homeWorldAtom, legacyHomeWorldsAtom } from "../state/homeWorld";

/**
 * Buzzar: the default Home World ships with the app (public/worlds/home) and isn't a room: it's entered on your own,
 * from the bundled files, with no call (matrix/localWorld.ts). A world you choose as your home instead ("Set as Home
 * World") is still a room. Before this, Buzzar made every user a "Home World" room of their own; those are now just
 * worlds, and the user is asked once whether to leave them (LegacyHomeWorldDialog).
 */
setHomeWorldContent({
  version: defaultWorlds.home.version,
  sceneUrl: defaultWorlds.home.sceneUrl,
  scenePreviewUrl: defaultWorlds.home.scenePreviewUrl,
});

export const HOME_ACCOUNT_DATA_TYPE = "org.matrix.msc3815.world.home";

/**
 * Your Home World. `custom` with a `room_id`: a world you chose. Anything else (none, `bundled`, or a room Buzzar used
 * to make without `custom`): the bundled one.
 */
interface HomeWorldAccountData {
  version?: number;
  room_id?: string;
  custom?: boolean;
  bundled?: boolean;
}

/** Buzzar-made Home World rooms you chose to keep (LegacyHomeWorldDialog): not asked about again. */
export const KEPT_LEGACY_HOMES_TYPE = "software.haven.buzzar.kept_legacy_homes";
interface KeptLegacyHomes {
  room_ids?: string[];
}

/** Whether `room` is a Home World room an earlier Buzzar made for this user (`home: true`, created by them). */
async function isLegacyHomeWorld(session: Session, room: Room): Promise<boolean> {
  if (room.type !== WORLD_ROOM_TYPE) return false;
  const [world, create] = await Promise.all([
    room.getStateEvent("org.matrix.msc3815.world", ""),
    room.getStateEvent("m.room.create", ""),
  ]);
  return world?.event.content?.home === true && create?.event.sender === session.userId;
}

/** The legacy Home World rooms you're still in and haven't chosen to keep, newest first. */
async function findLegacyHomeWorlds(session: Session, kept: Set<string>, homeRoomId?: string): Promise<Room[]> {
  await session.roomsLoaded;
  const found: { room: Room; ts: number }[] = [];
  for (const room of session.rooms.values()) {
    if (kept.has(room.id) || room.id === homeRoomId || room.membership !== "join") continue;
    if (!(await isLegacyHomeWorld(session, room))) continue;
    const create = await room.getStateEvent("m.room.create", "");
    found.push({ room, ts: create?.event.origin_server_ts ?? 0 });
  }
  return found.sort((a, b) => b.ts - a.ts).map(({ room }) => room);
}

/** Remembers that the user is keeping these legacy Home World rooms, so they aren't asked again (any device). */
export async function keepLegacyHomeWorlds(session: Session, roomIds: string[]) {
  const current = (await session.getAccountData(KEPT_LEGACY_HOMES_TYPE)) as KeptLegacyHomes | undefined;
  const ids = new Set([...(current?.room_ids ?? []), ...roomIds]);
  await session.setAccountData(KEPT_LEGACY_HOMES_TYPE, { room_ids: [...ids] });
}

/** Buzzar: makes `roomId` (a world you're in) your Home World. */
export async function setHomeWorld(session: Session, roomId: string) {
  await session.setAccountData(HOME_ACCOUNT_DATA_TYPE, { room_id: roomId, custom: true });
}

/** Buzzar: back to the bundled Home World. */
export async function setBundledHomeWorld(session: Session) {
  await session.setAccountData(HOME_ACCOUNT_DATA_TYPE, { bundled: true });
}

const homeWorldRuns = new WeakMap<Session, Promise<void>>();

/**
 * Buzzar: at startup, works out your Home World (homeWorldAtom): a world you chose, if you're still in it, otherwise
 * the bundled one. Also finds Home World rooms earlier versions made for you (legacyHomeWorldsAtom).
 */
export function useHomeWorldCheck() {
  const { session, platform, client } = useMatrix(true);
  const setHome = useSetAtom(homeWorldAtom);
  const setLegacy = useSetAtom(legacyHomeWorldsAtom);

  useEffect(() => {
    async function run() {
      const data = (await session.getAccountData(HOME_ACCOUNT_DATA_TYPE)) as HomeWorldAccountData | undefined;
      const customId = data?.custom && typeof data.room_id === "string" ? data.room_id : undefined;

      // The room may not have arrived through sync yet; ask the server too.
      const isJoined = async (roomId: string) => {
        if (session.rooms.get(roomId)) return true;
        try {
          const auth = await getSessionAuth(platform, client.sessionId);
          return !!auth && (await getJoinedRoomIds(auth)).has(roomId);
        } catch (error) {
          // Not knowing isn't having left: keep it.
          console.warn("Couldn't check the Home World's room:", error);
          return true;
        }
      };

      if (customId && (await isJoined(customId))) {
        setHome({ status: "ready", roomId: customId, bundled: false });
      } else {
        setHome({ status: "ready", roomId: HOME_WORLD_ID, bundled: true });
        // A pointer at a room Buzzar made (or one you've since left): the bundled home from now on. Saying so
        // also stops the start-up sync from fetching that room first (client.ts).
        if (data && !data.bundled) {
          await session
            .setAccountData(HOME_ACCOUNT_DATA_TYPE, { bundled: true })
            .catch((error) => console.warn("Couldn't save the Home World setting:", error));
        }
      }

      const kept = (await session.getAccountData(KEPT_LEGACY_HOMES_TYPE)) as KeptLegacyHomes | undefined;
      setLegacy(await findLegacyHomeWorlds(session, new Set(kept?.room_ids ?? []), customId));
    }

    // One run at a time per session (React may run effects twice).
    homeWorldRuns.set(
      session,
      (homeWorldRuns.get(session) ?? Promise.resolve()).then(run).catch((e) => {
        console.error(e);
        setHome({ status: "ready", roomId: HOME_WORLD_ID, bundled: true });
      })
    );
  }, [session, platform, client, setHome, setLegacy]);
}
