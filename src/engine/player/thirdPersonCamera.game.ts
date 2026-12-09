/**
 * Buzzar: the third-person camera stops short of walls, floors and ceilings instead of going through them
 * (looking up used to swing it under the floor, looking down pushed it through low ceilings).
 *
 * The camera rig keeps the wanted camera position (the zoom distance) in the camera node. After physics, a small
 * sphere is cast from the avatar's head to that position, and the camera is pulled in to just before the first
 * static surface. At the start of the next frame {@link RestoreThirdPersonCameraSystem} puts the wanted position
 * back, so zooming and the first/third-person switch keep working on the real value, not the pulled-in one.
 * Once the way is clear again the camera eases back out instead of jumping.
 */
import RAPIER from "@dimforge/rapier3d-compat";
import { defineQuery } from "bitecs";
import { mat4, vec3 } from "gl-matrix";

import { GameContext } from "../GameTypes";
import { getModule } from "../module/module.common";
import { PhysicsModule } from "../physics/physics.game";
import { RemoteNode } from "../resource/RemoteResources";
import { getRemoteResource, tryGetRemoteResource } from "../resource/resource.game";
import { ThirdPersonComponent } from "./CharacterController";
import { CameraRef } from "./getCamera";
import { boomDistance } from "./thirdPersonBoom";

/** How far the camera keeps from surfaces (metres): more than the near plane, so they never get clipped open. */
export const CAMERA_RADIUS = 0.2;

interface Boom {
  /** The camera's wanted local position, as the rig and zoom left it. */
  wanted: vec3;
  /** The camera's current distance from the head along the boom. */
  current: number;
  frame: number;
}

/** Keyed by the camera node's eid. */
const booms = new Map<number, Boom>();
const thirdPersonQuery = defineQuery([ThirdPersonComponent]);

let ball: RAPIER.Ball | undefined;
let frameCount = 0;
const blocksCamera = (collider: RAPIER.Collider) => !collider.isSensor() && !!collider.parent()?.isFixed();

const _playerWorld = mat4.create();
const _anchorWorld = mat4.create();
const _anchorLocal = mat4.create();
const _inverse = mat4.create();
const _head = vec3.create();
const _want = vec3.create();
const _dir = vec3.create();
const _cam = vec3.create();

/** Before the camera rig: give the camera back the position the rig wants, undoing last frame's pull-in. */
export function RestoreThirdPersonCameraSystem(ctx: GameContext) {
  for (const [eid, boom] of booms) {
    const camera = getRemoteResource<RemoteNode>(ctx, eid);
    if (camera) camera.position.set(boom.wanted);
    else booms.delete(eid);
  }
}

/** After physics (the avatar has moved) and before the world matrices are updated for rendering. */
export function ThirdPersonCameraCollisionSystem(ctx: GameContext) {
  const { physicsWorld } = getModule(ctx, PhysicsModule);
  if (!physicsWorld) return;
  if (!ball) ball = new RAPIER.Ball(CAMERA_RADIUS);
  const frame = ++frameCount;

  const players = thirdPersonQuery(ctx.world);
  for (let i = 0; i < players.length; i++) {
    const player = getRemoteResource<RemoteNode>(ctx, players[i]);
    const cameraEid = CameraRef.eid[players[i]];
    if (!player || !cameraEid) continue;
    const camera = tryGetRemoteResource<RemoteNode>(ctx, cameraEid);
    const anchor = camera.parent;
    if (!anchor) continue;

    let boom = booms.get(cameraEid);
    if (!boom) booms.set(cameraEid, (boom = { wanted: vec3.create(), current: NaN, frame }));
    vec3.copy(boom.wanted, camera.position);
    boom.frame = frame;

    // This frame's transforms (world matrices are only updated later in the frame).
    mat4.fromRotationTranslationScale(_playerWorld, player.quaternion, player.position, player.scale);
    if (player.parent) mat4.multiply(_playerWorld, player.parent.worldMatrix, _playerWorld);
    mat4.fromRotationTranslationScale(_anchorLocal, anchor.quaternion, anchor.position, anchor.scale);
    mat4.multiply(_anchorWorld, _playerWorld, _anchorLocal);

    // From the middle of the head (not the shoulder the camera looks over, which can be inside a wall).
    vec3.transformMat4(_head, vec3.set(_head, 0, anchor.position[1], anchor.position[2]), _playerWorld);
    vec3.transformMat4(_want, camera.position, _anchorWorld);
    vec3.sub(_dir, _want, _head);
    const length = vec3.length(_dir);
    if (length < 1e-3) continue;

    const hit = physicsWorld.castShape(
      { x: _head[0], y: _head[1], z: _head[2] },
      { x: 0, y: 0, z: 0, w: 1 },
      { x: _dir[0], y: _dir[1], z: _dir[2] },
      ball,
      1,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      blocksCamera
    );
    const current = boomDistance(
      length,
      hit ? hit.toi * length : undefined,
      Number.isNaN(boom.current) ? undefined : boom.current,
      ctx.dt
    );
    boom.current = current;
    if (current >= length - 1e-4) continue;

    vec3.scaleAndAdd(_cam, _head, _dir, current / length);
    mat4.invert(_inverse, _anchorWorld);
    vec3.transformMat4(camera.position, _cam, _inverse);
  }

  // Back in first person (or the player is gone): leave the camera to the rig.
  for (const [eid, boom] of booms) if (boom.frame !== frame) booms.delete(eid);
}
