/**
 * Buzzar: a world call through a LiveKit server (MatrixRTC, MSC4143 + MSC4195), the "livekit" call method
 * (callMethod.ts).
 *
 * - Membership: a MatrixRTC session in the world room, slot `software.haven.world#main`, kept by matrix-js-sdk (it
 *   sends our call.member state event, keeps it fresh, and has the server drop it if we vanish). Other apps' calls in
 *   the same room (e.g. Element Call's `m.call`) are a different slot and aren't counted.
 * - Media and data: one LiveKit room for the world. Its address and access token come from the LiveKit JWT service
 *   (`/sfu/get` with a Matrix OpenID token); everyone uses the service of the call's oldest member, so they all meet
 *   on one server (asking the player first when it isn't their homeserver's: livekitService.ts). Our microphone is published as an audio track; the game's data goes as reliable data packets to
 *   each player (LiveKitDataChannel), so the engine sees the same per-player channels as in a mesh call.
 * - Players: one Member per membership (user + device), matched to its LiveKit participant by identity
 *   (`@user:server:DEVICE`). LiveKit participants without a membership in our slot are ignored.
 *
 * Media isn't end-to-end encrypted yet (world rooms are public); the LiveKit server can hear the voices.
 */
import {
  Room as LiveKitRoom,
  RoomEvent,
  RemoteParticipant,
  RemoteTrack,
  Track,
  LocalTrackPublication,
  ConnectionState,
} from "livekit-client";
import { MatrixEvent, RoomStateEvent } from "matrix-js-sdk";
import { MatrixRTCSession, MatrixRTCSessionEvent } from "matrix-js-sdk/lib/matrixrtc/MatrixRTCSession";

import type { CallMembership } from "matrix-js-sdk/lib/matrixrtc/CallMembership";
import { EventEmitter, ObservableMap } from "./observable";
import { Stream, toStream } from "./platform";
import type { Room, RoomMember } from "./room";
import type { Session } from "./session";
import type { GroupCall, Member } from "./calls";
import { CallIntent, LocalMedia, MuteSettings } from "./calls";
import { LiveKitDataChannel } from "./livekitDataChannel";
import { allowedLiveKitService } from "./livekitService";
import { activeRelay } from "./relay";
import { liveKitRoomName, MAIN_INSTANCE } from "./instances";
import { SCREEN_TOPIC } from "../engine/screenshare/screenShare.common";
export const WORLD_RTC_APPLICATION = "software.haven.world";
/** The first instance's slot (older Buzzar versions only know this one). */
export const WORLD_RTC_SLOT = { application: WORLD_RTC_APPLICATION, id: MAIN_INSTANCE };
/** An instance's MatrixRTC slot (instances.ts). */
export const worldSlot = (instance: string) => ({ application: WORLD_RTC_APPLICATION, id: instance });
const DATA_TOPIC = "buzzar";
/** Most packets kept from one player before we know them (a world snapshot is a few hundred at most). */
const MAX_EARLY_PACKETS = 4000;
const CALL_MEMBER_EVENT = "org.matrix.msc3401.call.member";
/**
 * How long our membership lasts unless refreshed (js-sdk refreshes it shortly before; each refresh is a state event
 * in the world room). On homeservers with delayed events (MSC4140) the server removes a vanished player's membership
 * itself within seconds, so ours can last hours and is refreshed rarely. Without them it must expire on its own
 * soon, or a player who closed the app stays listed.
 */
const MEMBERSHIP_EXPIRY_MS = 5 * 60 * 1000;
const MEMBERSHIP_EXPIRY_WITH_DELAYED_EVENTS_MS = 4 * 60 * 60 * 1000;

/** Whether the homeserver supports delayed events (MSC4140), asked once per session. */
const delayedEventSupport = new WeakMap<Session, Promise<boolean>>();
function supportsDelayedEvents(session: Session): Promise<boolean> {
  let known = delayedEventSupport.get(session);
  if (!known) {
    known = session.client.doesServerSupportUnstableFeature("org.matrix.msc4140").catch(() => false);
    delayedEventSupport.set(session, known);
  }
  return known;
}
const RTC_FOCI_KEY = "org.matrix.msc4143.rtc_foci";
/** How long to wait for the homeserver's LiveKit details and for a LiveKit token (ms). */
const WELL_KNOWN_TIMEOUT_MS = 10_000;
const SFU_TOKEN_TIMEOUT_MS = 15_000;

export function liveKitCallId(roomId: string, instance: string = MAIN_INSTANCE) {
  return instance === MAIN_INSTANCE ? `livekit:${roomId}` : `livekit:${roomId}#${instance}`;
}

/** The world's current LiveKit call memberships (not expired), oldest first. */
export async function liveKitMemberships(room: Room, instance: string = MAIN_INSTANCE): Promise<CallMembership[]> {
  const memberships = await MatrixRTCSession.sessionMembershipsForSlot(room.sdk, worldSlot(instance), {
    listenForStickyEvents: false,
    listenForMemberStateEvents: true,
  });
  return memberships.filter((membership) => !membership.isExpired());
}

/** The Matrix user ID in a LiveKit identity ("@user:server:DEVICE"). */
export function userIdOfIdentity(identity: string): string {
  const colon = identity.lastIndexOf(":");
  return colon > identity.indexOf(":") ? identity.slice(0, colon) : identity;
}

function identityOf(userId: string, deviceId: string) {
  return `${userId}:${deviceId}`;
}

/** The LiveKit JWT service our homeserver advertises (`org.matrix.msc4143.rtc_foci` in its .well-known). */
async function homeserverLiveKitService(session: Session): Promise<string | undefined> {
  const fromFoci = (wellKnown: unknown) => {
    const foci = (wellKnown as Record<string, unknown> | undefined)?.[RTC_FOCI_KEY];
    if (!Array.isArray(foci)) return undefined;
    const focus = foci.find((f) => f?.type === "livekit" && typeof f.livekit_service_url === "string");
    return focus?.livekit_service_url as string | undefined;
  };
  const cached = fromFoci(session.client.getClientWellKnown());
  if (cached) return cached;
  const serverName = session.userId.slice(session.userId.indexOf(":") + 1);
  try {
    const response = await fetch(`https://${serverName}/.well-known/matrix/client`, {
      signal: AbortSignal.timeout(WELL_KNOWN_TIMEOUT_MS),
    });
    if (response.ok) return fromFoci(await response.json());
  } catch {
    // No .well-known: no LiveKit service.
  }
  return undefined;
}

function serviceUrlOf(membership: CallMembership): string | undefined {
  for (const transport of membership.transports) {
    if (transport.type === "livekit" && typeof transport.livekit_service_url === "string") {
      return transport.livekit_service_url;
    }
  }
  return undefined;
}

/** One device of one player in the LiveKit call (not us). */
export class LiveKitMember implements Member {
  readonly channel: LiveKitDataChannel;
  private participant?: RemoteParticipant;
  private stream?: Stream;

  constructor(
    readonly member: RoomMember,
    readonly deviceId: string,
    private membership: CallMembership,
    send: (identity: string, chunk: Uint8Array<ArrayBuffer>) => Promise<void>
  ) {
    this.channel = new LiveKitDataChannel((chunk) => send(this.identity, chunk));
  }

  get userId(): string {
    return this.member.userId;
  }

  get identity(): string {
    return identityOf(this.userId, this.deviceId);
  }

  get isConnected(): boolean {
    return !!this.participant;
  }

  get dataChannel(): RTCDataChannel | undefined {
    return this.channel.readyState === "open" ? (this.channel as unknown as RTCDataChannel) : undefined;
  }

  get remoteMedia(): { userMedia?: Stream } | undefined {
    return this.stream ? { userMedia: this.stream } : undefined;
  }

  get eventTimestamp(): number {
    return this.membership.createdTs();
  }

  get deviceIndex(): number {
    return 0;
  }

  /** @internal */
  setMembership(membership: CallMembership) {
    this.membership = membership;
  }

  /** @internal Their LiveKit participant arrived or left. Returns whether anything changed. */
  setParticipant(participant: RemoteParticipant | undefined): boolean {
    if (participant === this.participant) return false;
    this.participant = participant;
    if (participant) {
      this.channel.open();
      const audio = [...participant.audioTrackPublications.values()].find((pub) => pub.track)?.track;
      this.setAudio(audio?.mediaStreamTrack);
    } else {
      this.setAudio(undefined);
      this.channel.close();
    }
    return true;
  }

  /** @internal */
  setAudio(track: MediaStreamTrack | undefined) {
    if (track && this.stream?.getAudioTracks()[0] === track) return;
    this.stream = track ? toStream(new MediaStream([track])) : undefined;
  }

  /** @internal */
  dispose() {
    this.channel.close();
  }
}

export class LiveKitCall extends EventEmitter<{ change: undefined }> implements GroupCall {
  readonly method = "livekit" as const;
  readonly members = new ObservableMap<string, LiveKitMember>();
  private rtc: MatrixRTCSession;
  private liveKit?: LiveKitRoom;
  private microphone?: LocalTrackPublication;
  private _localMedia?: LocalMedia;
  private joined = false;
  private disposers: (() => void)[] = [];

  constructor(private session: Session, private room: Room, readonly instance: string = MAIN_INSTANCE) {
    super();
    this.rtc = MatrixRTCSession.sessionForSlot(session.client, room.sdk, worldSlot(instance), {
      listenForStickyEvents: false,
      listenForMemberStateEvents: true,
    });
    const sync = () => this.syncMembers();
    this.rtc.on(MatrixRTCSessionEvent.MembershipsChanged, sync);
    this.disposers.push(() => this.rtc.off(MatrixRTCSessionEvent.MembershipsChanged, sync));
    // A session made without matrix-js-sdk's session manager isn't told when call memberships change (the manager
    // does that for `m.call` only), so recalculate on every membership state event in the room.
    const onState = (event: MatrixEvent) => {
      if (event.getType() === CALL_MEMBER_EVENT) void this.rtc.ensureRecalculateSessionMembers();
    };
    room.sdk.on(RoomStateEvent.Events, onState);
    this.disposers.push(() => room.sdk.off(RoomStateEvent.Events, onState));
    this.rtc.initialMembershipCalculated.then(sync);
  }

  get id(): string {
    return liveKitCallId(this.room.id, this.instance);
  }

  get roomId(): string {
    return this.room.id;
  }

  get name(): string {
    return "World Call";
  }

  get intent(): CallIntent {
    return CallIntent.Room;
  }

  get hasJoined(): boolean {
    return this.joined;
  }

  get localMedia(): LocalMedia | undefined {
    return this._localMedia;
  }

  get muteSettings(): MuteSettings | undefined {
    if (!this.joined) return undefined;
    return new MuteSettings(this.microphone ? this.microphone.isMuted : true, true);
  }

  private get ownMembership(): CallMembership | undefined {
    return this.rtc.memberships.find((m) => m.userId === this.session.userId && m.deviceId === this.session.deviceId);
  }

  get eventTimestamp(): number | undefined {
    return this.ownMembership?.createdTs() ?? (this.joined ? Date.now() : undefined);
  }

  get deviceIndex(): number | undefined {
    return 0;
  }

  /** The LiveKit JWT service to use: the oldest member's (so everyone meets on one server), else our homeserver's. */
  private async serviceUrl(): Promise<string> {
    const memberships = await liveKitMemberships(this.room, this.instance);
    const own = await homeserverLiveKitService(this.session);
    for (const membership of memberships) {
      const url = serviceUrlOf(membership);
      if (!url) continue;
      const { userId } = this.session;
      return await allowedLiveKitService(url, { userId, ownService: own, startedBy: membership.userId });
    }
    if (!own) throw new Error("Your homeserver doesn't offer a LiveKit server for calls.");
    return own;
  }

  /** Without a sign-in of our own, Haven gets the pass (and asks about other servers): no OpenID token comes here. */
  private async relayPass(relay: NonNullable<ReturnType<typeof activeRelay>>) {
    const memberships = await liveKitMemberships(this.room, this.instance);
    const named = memberships.find((membership) => serviceUrlOf(membership));
    const { service, url, jwt } = await relay.liveKitPass({
      room_id: this.room.id,
      instance: this.instance,
      ...(named ? { service: serviceUrlOf(named), started_by: named.userId } : {}),
    });
    return { serviceUrl: service, url, jwt };
  }

  private async pass(): Promise<{ serviceUrl: string; url: string; jwt: string }> {
    const relay = activeRelay();
    if (relay) return this.relayPass(relay);
    const serviceUrl = await this.serviceUrl();
    return { serviceUrl, ...(await this.token(serviceUrl)) };
  }

  private async token(serviceUrl: string): Promise<{ url: string; jwt: string }> {
    let openIdToken;
    try {
      openIdToken = await this.session.client.getOpenIdToken();
    } catch (error) {
      throw new Error(
        `Your homeserver didn't give Buzzar a sign-in token for the LiveKit server (${
          error instanceof Error ? error.message : error
        }).`
      );
    }
    // Buzzar: a time limit, so an unreachable service fails (and offers a peer-to-peer call) instead of leaving the
    // world stuck at "Loading Scene: 100%".
    const response = await fetch(`${serviceUrl.replace(/\/$/, "")}/sfu/get`, {
      signal: AbortSignal.timeout(SFU_TOKEN_TIMEOUT_MS),
      method: "POST",
      // The token is for this address only: a redirect would carry it to another.
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      // Each instance meets in a LiveKit room of its own (instances.ts); the service uses this name as given.
      body: JSON.stringify({
        room: liveKitRoomName(this.room.id, this.instance),
        openid_token: openIdToken,
        device_id: this.session.deviceId,
      }),
    }).catch((error: unknown) => {
      throw new Error(
        error instanceof DOMException && error.name === "TimeoutError"
          ? `The LiveKit service didn't answer within ${SFU_TOKEN_TIMEOUT_MS / 1000} seconds.`
          : `The LiveKit service couldn't be reached (${error instanceof Error ? error.message : error}).`
      );
    });
    if (!response.ok) throw new Error(`The LiveKit service refused the call (${response.status}).`);
    const body = await response.json();
    if (typeof body?.url !== "string" || typeof body?.jwt !== "string") {
      throw new Error("The LiveKit service sent an unexpected reply.");
    }
    return body;
  }

  private send = async (identity: string, chunk: Uint8Array<ArrayBuffer>) => {
    const liveKit = this.liveKit;
    if (!liveKit || liveKit.state !== ConnectionState.Connected) return;
    await liveKit.localParticipant.publishData(chunk, {
      reliable: true,
      destinationIdentities: [identity],
      topic: DATA_TOPIC,
    });
  };

  /** The latest screen placement each participant sent (SCREEN_TOPIC), by LiveKit identity. */
  readonly screenAnnouncements = new Map<string, Uint8Array>();

  /** The LiveKit room while we're connected (screen sharing uses it: engine/screenshare/screenShare.main.ts). */
  get liveKitRoom(): LiveKitRoom | undefined {
    return this.liveKit;
  }

  /** The Matrix user behind a LiveKit identity ("@user:server:DEVICE"). */
  userIdOf(identity: string): string | undefined {
    for (const [, member] of this.members) if (member.identity === identity) return member.userId;
    return undefined;
  }

  async join(localMedia: LocalMedia): Promise<void> {
    if (this.joined) return;
    this._localMedia = localMedia;
    const { serviceUrl, url, jwt } = await this.pass();

    const liveKit = new LiveKitRoom({ adaptiveStream: false, dynacast: false });
    this.liveKit = liveKit;
    const refresh = () => this.syncParticipants();
    const onTrack = (track: RemoteTrack, _pub: unknown, participant: RemoteParticipant) => {
      if (track.kind !== Track.Kind.Audio) return;
      const member = this.memberFor(participant.identity);
      if (!member) return;
      member.setAudio(track.mediaStreamTrack);
      this.members.update(this.keyOf(member.userId, member.deviceId));
    };
    const onTrackGone = (track: RemoteTrack, _pub: unknown, participant: RemoteParticipant) => {
      if (track.kind !== Track.Kind.Audio) return;
      const member = this.memberFor(participant.identity);
      if (!member) return;
      member.setAudio(undefined);
      this.members.update(this.keyOf(member.userId, member.deviceId));
    };
    const onData = (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
      // Screen placements (engine/screenshare) can arrive before screen sharing is set up: keep each one's latest.
      if (topic === SCREEN_TOPIC && participant) {
        this.screenAnnouncements.set(participant.identity, payload.slice());
        return;
      }
      if (topic !== DATA_TOPIC || !participant) return;
      const member = this.memberFor(participant.identity);
      if (member && member.isConnected) {
        member.channel.receive(payload);
        return;
      }
      // Their call membership (or LiveKit presence) hasn't reached us yet: keep what they sent until it does.
      const early = this.early.get(participant.identity) ?? [];
      if (early.length < MAX_EARLY_PACKETS) early.push(payload.slice());
      this.early.set(participant.identity, early);
    };
    liveKit.on(RoomEvent.ParticipantConnected, refresh);
    liveKit.on(RoomEvent.ParticipantDisconnected, refresh);
    const forgetScreen = (participant: RemoteParticipant) => this.screenAnnouncements.delete(participant.identity);
    liveKit.on(RoomEvent.ParticipantDisconnected, forgetScreen);
    this.disposers.push(() => liveKit.off(RoomEvent.ParticipantDisconnected, forgetScreen));
    liveKit.on(RoomEvent.ConnectionStateChanged, refresh);
    liveKit.on(RoomEvent.TrackSubscribed, onTrack);
    liveKit.on(RoomEvent.TrackUnsubscribed, onTrackGone);
    liveKit.on(RoomEvent.DataReceived, onData);
    const onPublished = () => this.applyAudioSubscriptions();
    liveKit.on(RoomEvent.TrackPublished, onPublished);
    this.disposers.push(() => liveKit.off(RoomEvent.TrackPublished, onPublished));
    this.disposers.push(() => {
      liveKit.off(RoomEvent.ParticipantConnected, refresh);
      liveKit.off(RoomEvent.ParticipantDisconnected, refresh);
      liveKit.off(RoomEvent.ConnectionStateChanged, refresh);
      liveKit.off(RoomEvent.TrackSubscribed, onTrack);
      liveKit.off(RoomEvent.TrackUnsubscribed, onTrackGone);
      liveKit.off(RoomEvent.DataReceived, onData);
    });

    try {
      await liveKit.connect(url, jwt, { autoSubscribe: true });
      const track = localMedia.userMedia?.getAudioTracks()[0];
      if (track) {
        this.microphone = await liveKit.localParticipant.publishTrack(track, { source: Track.Source.Microphone });
      }
    } catch (error) {
      // Nothing joined yet: undo the connection so a fallback (or a retry) starts clean.
      await liveKit.disconnect().catch(() => undefined);
      this.liveKit = undefined;
      this.microphone = undefined;
      throw new Error(`The LiveKit server couldn't be reached (${error instanceof Error ? error.message : error}).`);
    }

    const delayedEvents = await supportsDelayedEvents(this.session);
    this.rtc.join(
      {
        userId: this.session.userId,
        deviceId: this.session.deviceId,
        memberId: identityOf(this.session.userId, this.session.deviceId),
      },
      [
        {
          type: "livekit",
          livekit_service_url: serviceUrl,
          livekit_alias: liveKitRoomName(this.room.id, this.instance),
        },
      ],
      {
        manageMediaKeys: false,
        callIntent: "audio",
        membershipEventExpiryMs: delayedEvents ? MEMBERSHIP_EXPIRY_WITH_DELAYED_EVENTS_MS : MEMBERSHIP_EXPIRY_MS,
      }
    );
    this.joined = true;
    this.syncMembers();
    this.emit("change");
  }

  async setMedia(localMedia: LocalMedia): Promise<void> {
    const old = this._localMedia;
    this._localMedia = localMedia;
    const track = localMedia.userMedia?.getAudioTracks()[0];
    const liveKit = this.liveKit;
    if (liveKit && track) {
      const wasMuted = this.microphone?.isMuted ?? false;
      if (this.microphone?.track) await this.microphone.track.replaceTrack(track);
      else this.microphone = await liveKit.localParticipant.publishTrack(track, { source: Track.Source.Microphone });
      if (wasMuted) await this.microphone.mute();
    }
    if (old && old.userMedia !== localMedia.userMedia) old.dispose();
    this.emit("change");
  }

  async setMuted(settings: MuteSettings): Promise<void> {
    if (settings.microphone) await this.microphone?.mute();
    else await this.microphone?.unmute();
    this.emit("change");
  }

  async leave(): Promise<void> {
    if (!this.joined) return;
    this.joined = false;
    await this.rtc.leave(5000).catch(() => false);
    await this.liveKit?.disconnect();
    this.liveKit = undefined;
    this.microphone = undefined;
    this._localMedia = undefined;
    this.early.clear();
    this.screenAnnouncements.clear();
    this.syncMembers();
    this.emit("change");
  }

  dispose() {
    for (const dispose of this.disposers) dispose();
    this.disposers = [];
    for (const [, member] of this.members) member.dispose();
    void this.rtc.stop();
  }

  /**
   * Only receive the voices of these people (user IDs): the ones within earshot or on a stage (voice.game.ts).
   * Undefined: everyone's. Data (movement) is still received from everyone.
   */
  setAudibleUsers(userIds: string[] | undefined) {
    this.audibleUsers = userIds ? new Set(userIds) : undefined;
    this.applyAudioSubscriptions();
  }

  private audibleUsers?: Set<string>;

  /** Players we hold back (blocked, or banned by the world's ban lists: engine/network/heldBack.ts). */
  private isHeldBack: (userId: string) => boolean = () => false;
  /** The voice permissions last sent to the server (undefined: everyone may listen). */
  private sentPermissions?: string;

  /**
   * Buzzar: hold these players back. We don't receive their voice, and the LiveKit server is told not to send them
   * ours (track subscription permissions), so a modified app can't listen in either.
   */
  setHeldBack(isHeldBack: (userId: string) => boolean) {
    this.isHeldBack = isHeldBack;
    this.applyAudioSubscriptions();
    this.applyVoicePermissions();
  }

  private applyVoicePermissions() {
    const liveKit = this.liveKit;
    if (!liveKit || liveKit.state !== ConnectionState.Connected) return;
    // Everyone in the room except held-back players, whether or not their call membership has reached us yet.
    const participants = [...liveKit.remoteParticipants.values()];
    const allowed = participants.filter((p) => !this.isHeldBack(userIdOfIdentity(p.identity)));
    if (allowed.length === participants.length) {
      if (this.sentPermissions !== undefined) liveKit.localParticipant.setTrackSubscriptionPermissions(true);
      this.sentPermissions = undefined;
      return;
    }
    // Anyone joining later is added when they connect (syncParticipants runs on every connection).
    const key = allowed
      .map((p) => p.identity)
      .sort()
      .join("\n");
    if (key === this.sentPermissions) return;
    liveKit.localParticipant.setTrackSubscriptionPermissions(
      false,
      allowed.map((p) => ({ participantIdentity: p.identity, allowAll: true }))
    );
    this.sentPermissions = key;
  }

  private applyAudioSubscriptions() {
    const liveKit = this.liveKit;
    if (!liveKit) return;
    for (const [, member] of this.members) {
      const participant = liveKit.remoteParticipants.get(member.identity);
      if (!participant) continue;
      const wanted = !this.isHeldBack(member.userId) && (!this.audibleUsers || this.audibleUsers.has(member.userId));
      for (const publication of participant.audioTrackPublications.values()) {
        if (publication.isDesired !== wanted) publication.setSubscribed(wanted);
      }
    }
  }

  private keyOf(userId: string, deviceId: string) {
    return `${userId}|${deviceId}`;
  }

  private memberFor(identity: string): LiveKitMember | undefined {
    for (const [, member] of this.members) if (member.identity === identity) return member;
    return undefined;
  }

  private syncMembers() {
    const seen = new Set<string>();
    for (const membership of this.rtc.memberships) {
      if (membership.isExpired()) continue;
      if (membership.userId === this.session.userId && membership.deviceId === this.session.deviceId) continue;
      const key = this.keyOf(membership.userId, membership.deviceId);
      seen.add(key);
      const existing = this.members.get(key);
      if (existing) {
        existing.setMembership(membership);
        continue;
      }
      const roomMember = this.room.getMember(membership.userId);
      if (!roomMember) continue;
      this.members.add(key, new LiveKitMember(roomMember, membership.deviceId, membership, this.send));
    }
    for (const [key, member] of [...this.members]) {
      if (seen.has(key)) continue;
      member.dispose();
      this.members.remove(key);
    }
    this.syncParticipants();
    this.emit("change");
  }

  /** Packets from players we didn't know yet (by LiveKit identity), delivered once we do. */
  private early = new Map<string, Uint8Array[]>();

  private syncParticipants() {
    const participants = this.joined && this.liveKit ? this.liveKit.remoteParticipants : undefined;
    for (const [key, member] of this.members) {
      if (member.setParticipant(participants?.get(member.identity))) this.members.update(key);
      const early = member.isConnected ? this.early.get(member.identity) : undefined;
      if (early) {
        this.early.delete(member.identity);
        for (const packet of early) member.channel.receive(packet);
      }
    }
    this.applyAudioSubscriptions();
    this.applyVoicePermissions();
    this.emit("change");
  }
}
