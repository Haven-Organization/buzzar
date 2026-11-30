/**
 * Buzzar: being in a world on your own. Stands in for the world's call when there's none to join: on Haven's world
 * relay (relay.ts) calls are LiveKit only, so a homeserver without it would otherwise keep its users out of every world
 * nobody else is in, their own Home World too. Nobody is told we're here, and nobody is seen or heard.
 */
import { EventEmitter, ObservableMap } from "./observable";
import { CallIntent, GroupCall, LocalMedia, Member } from "./calls";

export class SoloCall extends EventEmitter<{ change: undefined }> implements GroupCall {
  readonly method = "livekit" as const;
  readonly members = new ObservableMap<string, Member>();
  readonly name = "World Call";
  readonly intent = CallIntent.Room;
  /** Never in a call, so there's nothing to leave behind or to mute. */
  readonly hasJoined = false;
  readonly localMedia = undefined;
  readonly muteSettings = undefined;
  readonly eventTimestamp = undefined;
  readonly deviceIndex = undefined;

  constructor(readonly roomId: string) {
    super();
  }

  get id(): string {
    return `solo:${this.roomId}`;
  }

  async join(localMedia: LocalMedia) {
    localMedia.dispose();
  }

  async setMedia(localMedia: LocalMedia) {
    localMedia.dispose();
  }

  async setMuted() {
    // no microphone
  }

  async leave() {
    // nothing joined
  }

  dispose() {
    // nothing to undo
  }

  setHeldBack() {
    // nobody here
  }
}

/** What the player is told, and why there's no call. */
export function soloNotice(reason: string): string {
  const why = reason.trim().replace(/[.!]*$/, "");
  return `You're here on your own: you won't see or hear others, and they won't see you. ${why}.`;
}
