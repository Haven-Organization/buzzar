/**
 * Buzzar: Items that spray (HAVEN_sprayer, sprayer.common.ts), such as a water gun.
 *
 * While you hold one, Use (left click) sprays and Pump (right click) works its pump; E lets go. The tank is yours
 * alone: its owner decides when it sprays and when it's pumped, and tells everyone (NetworkAction.HavenSpray), so
 * every client draws the same stream from the Item's nozzle and plays its sounds there. The stream is drawn locally
 * on each client: drops leave the nozzle, fall, and vanish when they hit something.
 */
import RAPIER from "@dimforge/rapier3d-compat";
import { mat3, mat4, quat, vec3 } from "gl-matrix";
import { hasComponent } from "bitecs";
import { Quaternion, Vector3 } from "three";

import { GameContext } from "../../engine/GameTypes";
import { defineModule, getModule } from "../../engine/module/module.common";
import { GLTFResource, loadGLTFAudioData } from "../../engine/gltf/gltf.game";
import { addChild, findChild } from "../../engine/component/transform";
import { currentWorldMatrix, offhandShift, itemsInUse } from "../../engine/avatar/holdPose";
import { createMesh } from "../../engine/mesh/mesh.game";
import { playAudio, playOneShotAudio, stopAudio } from "../../engine/audio/audio.game";
import { InputModule } from "../../engine/input/input.game";
import { ButtonActionState } from "../../engine/input/ActionMap";
import { ourPlayerQuery } from "../../engine/player/Player";
import { PhysicsModule } from "../../engine/physics/physics.game";
import { CollisionGroup } from "../../engine/physics/CollisionGroups";
import { Networked, Owned } from "../../engine/network/NetworkComponents";
import { getPeerIndexFromNetworkId, NetworkModule } from "../../engine/network/network.game";
import { NetworkAction } from "../../engine/network/NetworkAction";
import { registerInboundMessageHandler } from "../../engine/network/inbound.game";
import { broadcastReliable } from "../../engine/network/outbound.game";
import { writeMetadata } from "../../engine/network/serialization.game";
import {
  createCursorView,
  readUint32,
  readUint8,
  sliceCursorView,
  writeUint32,
  writeUint8,
} from "../../engine/allocator/CursorView";
import {
  addObjectToWorld,
  removeObjectFromWorld,
  RemoteAudioEmitter,
  RemoteAudioSource,
  RemoteMaterial,
  RemoteNode,
  RemoteSkin,
} from "../../engine/resource/RemoteResources";
import { getRemoteResource } from "../../engine/resource/resource.game";
import { AudioEmitterType, MaterialAlphaMode, MaterialType } from "../../engine/resource/schema";
import { GrabComponent } from "../interaction/interaction.game";
import { usableItems } from "../interaction/usable";
import { fullTank, pumpStrokeAt, readSprayer, SprayerSpec, stepTank, TankState } from "./sprayer.common";
import {
  createStream,
  endBurst,
  fire,
  isFlowing,
  shapeStream,
  Slot,
  slotsFor,
  streamGeometry,
  WaterStream,
} from "./waterStream";

/** How long a drop lives at most (seconds). */
const DROP_LIFE = 1.6;
const GRAVITY = 9.81;
/** Air slows drops a little (per second). */
const DRAG = 0.15;

interface NozzlePose {
  position: vec3;
  rotation: quat;
}

interface Sprayer {
  node: RemoteNode;
  spec: SprayerSpec;
  /** At the nozzle; carries the sounds. */
  nozzle: RemoteNode;
  sounds: {
    start?: RemoteAudioSource;
    spray?: RemoteAudioSource;
    pump?: RemoteAudioSource;
    empty?: RemoteAudioSource;
  };
  /** Only meaningful for the holder. */
  tank: TankState;
  /** Spraying this frame (ours: from the tank; others': as their owner said). */
  spraying: boolean;
  /** What we last told everyone. */
  announced: boolean;
  soundOn: boolean;
  /** When the spray loop takes over from the start sound (Date.now()), and whether it has. */
  loopAt: number;
  loopOn: boolean;
  carry: number;
  material: RemoteMaterial;
  /** The water in flight, and what draws it (made when it first sprays). */
  stream: WaterStream;
  tube?: { node: RemoteNode; bones: RemoteNode[] };
  /** Where the nozzle was last tick, while it's spraying. */
  lastNozzle?: NozzlePose;
  /** Seconds left of the pump stroke in progress (ours: the tank's; others': from when they said they pumped). */
  strokeLeft: number;
  /** The part of the model that moves with the pump (pumpStroke.node), and where it rests. */
  pumpNode?: RemoteNode;
  pumpRest: vec3;
  /** The nozzle's slow wander (radians about x and y), so neighbouring drops fly almost the same way. */
  wobble: [number, number];
  wobbleTarget: [number, number];
}

interface SprayerModuleState {
  sprayers: Map<number, Sprayer>;
}

// The header (writeMetadata) alone is 13 bytes.
const messageView = createCursorView(new ArrayBuffer(64));
const SPRAYING = 1;
const PUMPED = 2;

function sendSprayState(ctx: GameContext, eid: number, spraying: boolean, pumped: boolean) {
  if (!hasComponent(ctx.world, Networked, eid)) return;
  writeMetadata(messageView, NetworkAction.HavenSpray);
  writeUint32(messageView, Networked.networkId[eid]);
  writeUint8(messageView, (spraying ? SPRAYING : 0) | (pumped ? PUMPED : 0));
  broadcastReliable(ctx, getModule(ctx, NetworkModule), sliceCursorView(messageView));
}

export const SprayerModule = defineModule<GameContext, SprayerModuleState>({
  name: "sprayers",
  create() {
    return { sprayers: new Map() };
  },
  init(ctx) {
    const network = getModule(ctx, NetworkModule);
    registerInboundMessageHandler(network, NetworkAction.HavenSpray, (ctx, v, peerId) => {
      const nid = readUint32(v);
      const flags = readUint8(v);
      // Only a sprayer's owner says what it does.
      if (getPeerIndexFromNetworkId(nid) !== network.peerIdToIndex.get(peerId)) return;
      const eid = network.networkIdToEntityId.get(nid);
      const sprayer = eid !== undefined ? getModule(ctx, SprayerModule).sprayers.get(eid) : undefined;
      if (!sprayer || hasComponent(ctx.world, Owned, sprayer.node.eid)) return;
      sprayer.spraying = (flags & SPRAYING) !== 0;
      if (flags & PUMPED) {
        if (sprayer.sounds.pump) playOneShotAudio(ctx, sprayer.sounds.pump);
        sprayer.strokeLeft = sprayer.spec.pumpTime;
      }
    });
  },
});

/** Per-instance sound sources for the file's KHR_audio sources (so two water guns don't share one). */
function soundFor(resource: GLTFResource, index: number | undefined): RemoteAudioSource | undefined {
  if (index === undefined) return undefined;
  const source = resource.root.extensions?.KHR_audio?.sources?.[index] as
    | { audio?: number; gain?: number; loop?: boolean }
    | undefined;
  if (source?.audio === undefined) return undefined;
  try {
    return new RemoteAudioSource(resource.manager, {
      audio: loadGLTFAudioData(resource, source.audio),
      gain: source.gain ?? 1,
      loop: source.loop ?? false,
      autoPlay: false,
    });
  } catch (error) {
    console.warn("A sprayer sound couldn't be loaded:", error);
    return undefined;
  }
}

/** Makes an Item whose file has HAVEN_sprayer spray. Called once its file has loaded into `node`. */
export function attachSprayer(ctx: GameContext, node: RemoteNode, resource: GLTFResource) {
  const spec = readSprayer(resource.root as never);
  if (!spec) return;
  const module = getModule(ctx, SprayerModule);
  if (module.sprayers.has(node.eid)) return;

  const nozzle = new RemoteNode(ctx.resourceManager, { name: "Sprayer Nozzle" });
  vec3.copy(nozzle.position, spec.nozzle);
  addChild(node, nozzle);
  const sounds = {
    start: soundFor(resource, spec.sounds.start),
    spray: soundFor(resource, spec.sounds.spray),
    pump: soundFor(resource, spec.sounds.pump),
    empty: soundFor(resource, spec.sounds.empty),
  };
  if (sounds.spray) sounds.spray.loop = true;
  if (sounds.start) sounds.start.loop = false;
  const sources = [sounds.start, sounds.spray, sounds.pump, sounds.empty].filter((s): s is RemoteAudioSource => !!s);
  if (sources.length > 0) {
    nozzle.audioEmitter = new RemoteAudioEmitter(ctx.resourceManager, {
      type: AudioEmitterType.Positional,
      sources,
    });
  }

  const material = new RemoteMaterial(ctx.resourceManager, {
    name: "Sprayer Water",
    type: MaterialType.Standard,
    baseColorFactor: spec.color,
    alphaMode: spec.color[3] < 1 ? MaterialAlphaMode.BLEND : MaterialAlphaMode.OPAQUE,
    metallicFactor: 0,
    roughnessFactor: 0.05,
  });
  material.addRef();

  const pumpName = spec.pumpStroke.node;
  const pumpNode = pumpName ? findChild(node, (n) => n.name === pumpName) : undefined;

  module.sprayers.set(node.eid, {
    node,
    spec,
    nozzle,
    sounds,
    tank: fullTank(spec),
    spraying: false,
    announced: false,
    soundOn: false,
    loopAt: 0,
    loopOn: false,
    carry: 0,
    material,
    stream: createStream(slotsFor(spec.rate, DROP_LIFE)),
    wobble: [0, 0],
    wobbleTarget: [0, 0],
    strokeLeft: 0,
    pumpNode,
    pumpRest: pumpNode ? vec3.clone(pumpNode.position) : vec3.create(),
  });
  usableItems.add(node.eid);
}

function disposeSprayer(ctx: GameContext, eid: number, sprayer: Sprayer) {
  if (sprayer.tube) removeObjectFromWorld(ctx, sprayer.tube.node);
  sprayer.tube = undefined;
  sprayer.material.removeRef();
  usableItems.delete(eid);
  offhandShift.delete(eid);
  itemsInUse.delete(eid);
  getModule(ctx, SprayerModule).sprayers.delete(eid);
}

const _rotation = quat.create();
const _direction = vec3.create();
const _position = vec3.create();
const _velocity = vec3.create();
const _across = vec3.create();
const _jitter = quat.create();
const _ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
/** Drops stop at anything solid except players: the stream leaves the nozzle inside its holder's own capsule. */
const isSolid = (collider: RAPIER.Collider) =>
  !collider.isSensor() && ((collider.collisionGroups() >>> 16) & CollisionGroup.Player) === 0;

/** Where the nozzle is this tick: its worldMatrix is last tick's, and the stream trailed behind the nozzle. */
function nozzlePose(sprayer: Sprayer): NozzlePose {
  const p = new Vector3();
  const r = new Quaternion();
  currentWorldMatrix(sprayer.nozzle).decompose(p, r, new Vector3());
  return { position: vec3.fromValues(p.x, p.y, p.z), rotation: quat.fromValues(r.x, r.y, r.z, r.w) };
}

/** Makes the tube that draws the stream: its bones are nodes in the world, one for each of the stream's slots. */
function createTube(ctx: GameContext, sprayer: Sprayer) {
  const { spec, stream, material } = sprayer;
  const geometry = streamGeometry(stream.slots.length, spec.dropSize / 2);
  const mesh = createMesh(ctx, geometry, material);
  geometry.dispose();
  const node = new RemoteNode(ctx.resourceManager, { name: "Water Stream" });
  const bones = stream.slots.map(() => {
    const bone = new RemoteNode(ctx.resourceManager, { name: "Water Stream Bone" });
    addChild(node, bone);
    return bone;
  });
  node.skin = new RemoteSkin(ctx.resourceManager, { name: "Water Stream", joints: bones });
  node.mesh = mesh;
  addObjectToWorld(ctx, node);
  return { node, bones };
}

/** The way the nozzle at `rotation` points, with its wander, and an axis across it (for the tube). */
function aimNozzle(sprayer: Sprayer, rotation: quat, direction: vec3, across: vec3) {
  const { spec, wobble } = sprayer;
  quat.fromEuler(_jitter, (wobble[0] * 180) / Math.PI, (wobble[1] * 180) / Math.PI, 0);
  quat.multiply(_jitter, _jitter, rotation);
  vec3.transformQuat(direction, spec.direction, _jitter);
  // The Item's own x axis, or its y when the nozzle points along x.
  vec3.set(across, Math.abs(spec.direction[0]) < 0.9 ? 1 : 0, Math.abs(spec.direction[0]) < 0.9 ? 0 : 1, 0);
  vec3.transformQuat(across, across, rotation);
}

/** The nozzle wanders smoothly within `spread` degrees, so the jet sways a little instead of scattering. */
function updateWobble(sprayer: Sprayer, dt: number) {
  const spread = (sprayer.spec.spread * Math.PI) / 180;
  const { wobble, wobbleTarget } = sprayer;
  if (Math.random() < dt * 4) {
    wobbleTarget[0] = (Math.random() - 0.5) * spread;
    wobbleTarget[1] = (Math.random() - 0.5) * spread;
  }
  const k = Math.min(1, dt * 6);
  wobble[0] += (wobbleTarget[0] - wobble[0]) * k;
  wobble[1] += (wobbleTarget[1] - wobble[1]) * k;
}

/** Flies a drop for `dt` seconds; it lands if it hits something or its time is up. */
function flyDrop(ctx: GameContext, sprayer: Sprayer, drop: Slot, dt: number) {
  drop.life -= dt;
  const p = drop.position;
  const v = drop.velocity;
  v[1] -= GRAVITY * dt;
  vec3.scale(v, v, 1 - DRAG * dt);
  const step = vec3.length(v) * dt;
  if (step > 1e-5) {
    const { physicsWorld } = getModule(ctx, PhysicsModule);
    const speed = step / dt;
    _ray.origin = { x: p[0], y: p[1], z: p[2] };
    _ray.dir = { x: v[0] / speed, y: v[1] / speed, z: v[2] / speed };
    const body = sprayer.node.physicsBody?.body;
    const found = physicsWorld.castRay(_ray, step, true, undefined, undefined, undefined, body, isSolid);
    if (found) {
      // Caps are only there to close off the stream's ends.
      if (!drop.cap) pushWithDrop(ctx, sprayer, found, v);
      vec3.scaleAndAdd(p, p, v, found.toi / speed);
      drop.state = "landed";
      return;
    }
  }
  vec3.scaleAndAdd(p, p, v, dt);
  if (drop.life <= 0) drop.state = "landed";
}

/** Fires this tick's drops, from wherever the nozzle was as each one left it. */
function fireDrops(ctx: GameContext, sprayer: Sprayer, pose: NozzlePose, dt: number) {
  const { spec, stream } = sprayer;
  const last = sprayer.lastNozzle ?? pose;
  sprayer.carry += spec.rate * dt;
  while (sprayer.carry >= 1) {
    sprayer.carry -= 1;
    // `carry` drops' worth of time has passed since this one should have left the nozzle.
    const ago = Math.min(dt, sprayer.carry / spec.rate);
    const t = dt > 0 ? 1 - ago / dt : 1;
    vec3.lerp(_position, last.position, pose.position, t);
    quat.slerp(_rotation, last.rotation, pose.rotation, t);
    aimNozzle(sprayer, _rotation, _direction, _across);
    vec3.scale(_velocity, _direction, spec.speed);
    const fired = fire(stream, _position, _velocity, _across, DROP_LIFE);
    if (ago > 0) for (const drop of fired) flyDrop(ctx, sprayer, drop, ago);
  }
}

/**
 * Moves the water on and draws it. Runs once held Items are where they'll be drawn this tick (after AnimationSystem),
 * so the stream starts at the nozzle however fast it's moving.
 */
export function SprayStreamSystem(ctx: GameContext) {
  const { sprayers } = getModule(ctx, SprayerModule);
  const dt = ctx.dt;
  for (const [eid, sprayer] of sprayers) {
    const { stream, spec } = sprayer;
    if (!getRemoteResource<RemoteNode>(ctx, eid)) continue;
    if (!sprayer.spraying && !isFlowing(stream)) {
      if (sprayer.tube) sprayer.tube.node.visible = false;
      sprayer.lastNozzle = undefined;
      continue;
    }
    const starting = !sprayer.tube?.node.visible;
    const tube = (sprayer.tube ??= createTube(ctx, sprayer));
    const pose = nozzlePose(sprayer);

    for (const drop of stream.slots) if (drop.state === "live") flyDrop(ctx, sprayer, drop, dt);
    if (sprayer.spraying) {
      updateWobble(sprayer, dt);
      fireDrops(ctx, sprayer, pose, dt);
    }
    aimNozzle(sprayer, pose.rotation, _direction, _across);
    if (!sprayer.spraying) {
      sprayer.carry = 0;
      vec3.scale(_velocity, _direction, spec.speed);
      endBurst(stream, pose.position, _velocity, _across, DROP_LIFE);
    }
    sprayer.lastNozzle = sprayer.spraying ? pose : undefined;

    shapeStream(stream, pose.position, _direction, _across, DROP_LIFE, (2 * spec.speed) / spec.rate + 0.1);
    for (let i = 0; i < tube.bones.length; i++) {
      const { position, rotation, width } = stream.slots[i];
      const bone = tube.bones[i];
      vec3.copy(bone.position, position);
      quat.copy(bone.quaternion, rotation);
      vec3.set(bone.scale, width, width, width);
      // It may have been anywhere when it last sprayed: don't slide the idle bones from there.
      if (starting) bone.skipLerp = 2;
    }
    tube.node.visible = true;
  }
}

const _impulse = new RAPIER.Vector3(0, 0, 0);
const _hitPoint = new RAPIER.Vector3(0, 0, 0);

/**
 * A drop that hits a loose object pushes it along its flight (HAVEN_sprayer `force`). Every client draws every
 * stream, so each pushes only what it moves itself: its own objects, and ones nobody shares (not networked). The
 * others' owners push theirs, and everyone sees the result.
 */
function pushWithDrop(ctx: GameContext, sprayer: Sprayer, found: RAPIER.RayColliderToi, velocity: vec3) {
  const { force, rate } = sprayer.spec;
  if (force <= 0) return;
  const target = found.collider.parent();
  if (!target || !target.isDynamic()) return;
  const { handleToEid } = getModule(ctx, PhysicsModule);
  const eid = handleToEid.get(found.collider.handle);
  if (eid === undefined || !weMove(ctx, eid)) return;
  const speed = vec3.length(velocity);
  if (speed < 1e-4) return;
  const scale = force / rate / speed;
  _impulse.x = velocity[0] * scale;
  _impulse.y = velocity[1] * scale;
  _impulse.z = velocity[2] * scale;
  const o = _ray.origin;
  const d = _ray.dir;
  _hitPoint.x = o.x + d.x * found.toi;
  _hitPoint.y = o.y + d.y * found.toi;
  _hitPoint.z = o.z + d.z * found.toi;
  target.applyImpulseAtPoint(_impulse, _hitPoint, true);
}

/** Whether this client moves the object `eid` belongs to: the first networked node up from it is ours, or none is. */
function weMove(ctx: GameContext, eid: number) {
  let node = getRemoteResource<RemoteNode>(ctx, eid);
  while (node) {
    if (hasComponent(ctx.world, Networked, node.eid)) return hasComponent(ctx.world, Owned, node.eid);
    node = node.parent;
  }
  return true;
}

const _inverse = mat4.create();
const _mat3 = mat3.create();
const _toPart = mat4.create();
const _offset = vec3.create();

/** Slides the hand on the pump, and the pump itself, back and forth over a stroke. */
function updatePumpStroke(sprayer: Sprayer) {
  const { spec, node, pumpNode } = sprayer;
  const t = spec.pumpTime > 0 ? 1 - sprayer.strokeLeft / spec.pumpTime : 1;
  const travel = pumpStrokeAt(t);
  const [x, y, z] = spec.pumpStroke.offset;
  if (travel > 0) offhandShift.set(node.eid, [x * travel, y * travel, z * travel]);
  else offhandShift.delete(node.eid);
  if (pumpNode?.parent) {
    // The offset is in the Item's space; the part moves in its parent's.
    mat4.invert(_inverse, pumpNode.parent.worldMatrix);
    mat4.multiply(_toPart, _inverse, node.worldMatrix);
    vec3.set(_offset, x * travel, y * travel, z * travel);
    vec3.transformMat3(_offset, _offset, mat3.fromMat4(_mat3, _toPart));
    vec3.add(pumpNode.position, sprayer.pumpRest, _offset);
  }
}

/** The start sound once when spraying begins, then the loop for as long as it lasts; both stop with the spray. */
function updateSpraySound(ctx: GameContext, sprayer: Sprayer) {
  const { start, spray } = sprayer.sounds;
  const now = Date.now();
  if (sprayer.spraying && !sprayer.soundOn) {
    sprayer.soundOn = true;
    if (start) {
      playAudio(ctx, start);
      sprayer.loopAt = now + sprayer.spec.startLength * 1000;
      sprayer.loopOn = false;
    } else if (spray) {
      playAudio(ctx, spray);
      sprayer.loopOn = true;
    }
  } else if (!sprayer.spraying && sprayer.soundOn) {
    sprayer.soundOn = false;
    if (start) stopAudio(ctx, start);
    if (spray && sprayer.loopOn) stopAudio(ctx, spray);
    sprayer.loopOn = false;
  }
  if (sprayer.spraying && !sprayer.loopOn && spray && now >= sprayer.loopAt) {
    playAudio(ctx, spray);
    sprayer.loopOn = true;
  }
}

export function SprayerSystem(ctx: GameContext) {
  const { sprayers } = getModule(ctx, SprayerModule);
  if (sprayers.size === 0) return;
  const input = getModule(ctx, InputModule);
  const dt = ctx.dt;

  const rigEid = ourPlayerQuery(ctx.world)[0];
  const heldEid = rigEid && hasComponent(ctx.world, GrabComponent, rigEid) ? GrabComponent.grabbedEntity[rigEid] : 0;
  const use = input.actionStates.get("UseHeld") as ButtonActionState | undefined;
  const pump = input.actionStates.get("PumpHeld") as ButtonActionState | undefined;

  for (const [eid, sprayer] of sprayers) {
    if (!getRemoteResource<RemoteNode>(ctx, eid)) {
      disposeSprayer(ctx, eid, sprayer);
      continue;
    }
    const ours = hasComponent(ctx.world, Owned, eid);
    if (ours) {
      const holding = heldEid === eid;
      const step = stepTank(
        sprayer.tank,
        sprayer.spec,
        dt,
        holding && !!use?.held,
        holding && !!pump?.pressed,
        holding && !!use?.pressed
      );
      sprayer.spraying = step.spraying;
      sprayer.strokeLeft = sprayer.tank.pumping;
      if (step.pumped && sprayer.sounds.pump) playOneShotAudio(ctx, sprayer.sounds.pump);
      if (step.ranDry && sprayer.sounds.empty) playOneShotAudio(ctx, sprayer.sounds.empty);
      if (step.spraying !== sprayer.announced || step.pumped) {
        sendSprayState(ctx, eid, step.spraying, step.pumped);
        sprayer.announced = step.spraying;
      }
    } else sprayer.strokeLeft = Math.max(0, sprayer.strokeLeft - dt);

    updatePumpStroke(sprayer);
    updateSpraySound(ctx, sprayer);
    if (sprayer.spraying) itemsInUse.add(eid);
    else itemsInUse.delete(eid);
  }
}
