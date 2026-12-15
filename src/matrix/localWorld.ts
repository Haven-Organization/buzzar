/**
 * Buzzar: worlds that ship with the app instead of living in a Matrix room. The default Home World is one: everyone
 * gets the same bundled copy (public/worlds/home), entered on their own with no call, so nobody needs a room of
 * their own for it, nothing is downloaded from a homeserver, and starting Buzzar doesn't leave call events behind.
 *
 * The world view, loader and engine are written against a `Room`, so a local world is a Room too: one that exists
 * only on this device, built from made-up state (who's in it, its power levels, its scene). It's never in
 * `session.rooms`, so it doesn't show up in room lists, and it has no timeline, chat or members besides you.
 */
import { EventTimeline, EventType, MatrixEvent, Room as SdkRoom } from "matrix-js-sdk";

import { Room } from "./room";
import type { Session } from "./session";

/** The bundled Home World's ID. `.invalid` is a reserved domain, so it can never be a real room's. */
export const HOME_WORLD_ID = "!home:buzzar.invalid";
/** Its address: `/world/home`. */
export const HOME_WORLD_PATH = "home";
export const HOME_WORLD_NAME = "Home";

const WORLD_ROOM_TYPE = "org.matrix.msc3815.world";

export function isLocalWorldId(id: string | undefined): boolean {
  return id === HOME_WORLD_ID;
}

export function isLocalWorld(room: { id: string } | undefined): boolean {
  return isLocalWorldId(room?.id);
}

/** What a local world is made of: the files are app paths (e.g. `/worlds/home/home.glb`). */
export interface LocalWorldContent {
  version: number;
  sceneUrl: string;
  scenePreviewUrl: string;
}

/** An app path as a full URL (the engine loads scenes in a worker, where a bare path has no page to go by). */
export function appFileUrl(path: string): string {
  return new URL(path, window.location.origin).href;
}

const localWorlds = new WeakMap<Session, Room>();
let homeContent: LocalWorldContent | undefined;

/** Must be called before the Home World is first looked up (the app does it at start-up, from res/defaultWorlds.json). */
export function setHomeWorldContent(content: LocalWorldContent) {
  homeContent = content;
}

function stateEvent(roomId: string, sender: string, type: string, content: Record<string, unknown>, stateKey = "") {
  return new MatrixEvent({
    type,
    state_key: stateKey,
    content,
    sender,
    room_id: roomId,
    event_id: `$local-${type}-${stateKey}`,
    origin_server_ts: 0,
  });
}

function createHomeWorldRoom(session: Session): Room {
  if (!homeContent) throw new Error("The bundled Home World isn't set up");
  const userId = session.userId;
  const sdk = new SdkRoom(HOME_WORLD_ID, session.client, userId);
  // Nobody owns it, you included: nothing here can be changed (there'd be nowhere to save it), so the editor,
  // invites and moderation never offer themselves.
  const creator = "@buzzar:buzzar.invalid";
  sdk
    .getLiveTimeline()
    .getState(EventTimeline.FORWARDS)!
    .setStateEvents([
      stateEvent(HOME_WORLD_ID, creator, EventType.RoomCreate, { creator, type: WORLD_ROOM_TYPE, room_version: "11" }),
      stateEvent(HOME_WORLD_ID, creator, EventType.RoomName, { name: HOME_WORLD_NAME }),
      stateEvent(HOME_WORLD_ID, creator, EventType.RoomJoinRules, { join_rule: "invite" }),
      stateEvent(HOME_WORLD_ID, creator, EventType.RoomPowerLevels, {
        users: { [creator]: 100 },
        users_default: 0,
        events_default: 100,
        state_default: 100,
        invite: 100,
        kick: 100,
        ban: 100,
        redact: 100,
      }),
      stateEvent(HOME_WORLD_ID, userId, EventType.RoomMember, { membership: "join" }, userId),
      stateEvent(HOME_WORLD_ID, creator, WORLD_ROOM_TYPE, {
        version: homeContent.version,
        scene_url: appFileUrl(homeContent.sceneUrl),
        scene_preview_url: appFileUrl(homeContent.scenePreviewUrl),
        home: true,
      }),
    ]);
  sdk.updateMyMembership("join");
  sdk.recalculate();
  // Everyone in it is already known: never ask the server for its members.
  sdk.loadMembersIfNeeded = async () => false;
  const room = new Room(session.client, sdk, session.mediaRepository);
  // Nothing can be sent to it: say so here rather than with a server error.
  room.sendEvent = async () => {
    throw new Error("This world is only on your device: nothing can be sent to it.");
  };
  return room;
}

/** A local world by its ID, or undefined if `roomId` isn't one. */
export function getLocalWorld(session: Session, roomId: string | undefined): Room | undefined {
  if (roomId !== HOME_WORLD_ID) return undefined;
  let room = localWorlds.get(session);
  if (!room) {
    room = createHomeWorldRoom(session);
    localWorlds.set(session, room);
  }
  return room;
}

/** A joined room or a local world. */
export function getWorldRoom(session: Session, roomId: string | undefined): Room | undefined {
  return roomId ? getLocalWorld(session, roomId) ?? session.rooms.get(roomId) : undefined;
}
