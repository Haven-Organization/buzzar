/**
 * Buzzar: the shape of a sprayer's stream (sprayer.game.ts), apart from the game: where its drops are, and the one
 * smooth tube drawn through them.
 *
 * The tube is a skinned mesh with a bone for each slot of a ring buffer, in the order the drops were fired. Every
 * vertex follows four neighbouring bones with uniform cubic B-spline weights, so the tube is a smooth curve however
 * the nozzle moved, drawn in one go. Where there's no water the bones have no width, so the tube can't be seen there.
 * A vertex near one bone is also pulled by bones up to three slots away (REACH), so anything with width needs slots
 * of no width, close to it, for that far on both sides: `cap` drops at both ends of a burst, and drops that have
 * landed stay where they did (or are pulled along) until everything near them has too.
 */
import { BufferAttribute, BufferGeometry } from "three";
import { quat, vec3 } from "gl-matrix";

/** How many slots away a bone still shapes the tube. */
export const REACH = 3;
/** Rings of vertices between one bone and the next, and vertices round a ring. */
const RINGS = 3;
const SIDES = 8;
/** "No width": not quite zero, so normals stay finite. */
export const NO_WIDTH = 1e-4;

export interface Slot {
  /** parked: no water, waiting at the nozzle. live: flying. landed: hit something (or ran out), not yet parked. */
  state: "parked" | "live" | "landed";
  /** A drop of no width, closing off an end of a burst. */
  cap: boolean;
  position: vec3;
  velocity: vec3;
  /** Seconds left to fly. */
  life: number;
  /** Across the tube: kept as square to it as it was, so the tube doesn't twist. */
  across: vec3;
  rotation: quat;
  width: number;
}

export interface WaterStream {
  slots: Slot[];
  /** The slot the next drop goes into. It and the REACH - 1 after it stay at the nozzle, full width, while it sprays. */
  head: number;
  /** Whether a burst is being fired. */
  open: boolean;
}

/** Slots for `rate` drops a second flying for `life` seconds, with room for the caps of a few bursts. */
export const slotsFor = (rate: number, life: number) => Math.ceil(rate * life) + 8 * REACH;

export function createStream(count: number): WaterStream {
  return {
    slots: Array.from({ length: count }, () => ({
      state: "parked",
      cap: false,
      position: vec3.create(),
      velocity: vec3.create(),
      life: 0,
      across: vec3.fromValues(1, 0, 0),
      rotation: quat.create(),
      width: NO_WIDTH,
    })),
    head: 0,
    open: false,
  };
}

/** The water's last moments (seconds), over which it thins away. */
const FADE = 0.25;

/** A flying drop's width: it spreads as it goes, and thins away at the end. */
const flyingWidth = (life: number, fullLife: number) =>
  Math.max(NO_WIDTH, (1 + 1.5 * (1 - life / fullLife)) * Math.min(1, life / FADE));

const at = (stream: WaterStream, i: number) => {
  const n = stream.slots.length;
  return stream.slots[((i % n) + n) % n];
};

export const isFlowing = (stream: WaterStream) => stream.open || stream.slots.some((s) => s.state !== "parked");

function put(stream: WaterStream, position: vec3, velocity: vec3, across: vec3, life: number, cap: boolean) {
  const slot = at(stream, stream.head);
  slot.state = "live";
  slot.cap = cap;
  vec3.copy(slot.position, position);
  vec3.copy(slot.velocity, velocity);
  vec3.copy(slot.across, across);
  slot.life = life;
  stream.head = (stream.head + 1) % stream.slots.length;
  // Old water never reaches the slots kept at the nozzle (nor those that close them off).
  for (let k = 0; k < 2 * REACH; k++) at(stream, stream.head + k).state = "parked";
  // If that cut off water still flying (many quick bursts), what's left of it is closed off too.
  for (let k = 2 * REACH; k < 3 * REACH; k++) at(stream, stream.head + k).cap = true;
  return slot;
}

/**
 * Fires a drop. The first of a burst brings the caps that close off the front of it. Returns what was fired, which
 * has yet to fly (the caps fly with the drop).
 */
export function fire(stream: WaterStream, position: vec3, velocity: vec3, across: vec3, life: number): Slot[] {
  const fired: Slot[] = [];
  if (!stream.open) {
    stream.open = true;
    for (let i = 0; i < REACH; i++) fired.push(put(stream, position, velocity, across, life, true));
  }
  fired.push(put(stream, position, velocity, across, life, false));
  return fired;
}

/** Ends the burst: the slots at the nozzle fly off as the caps that close off the back of it. */
export function endBurst(stream: WaterStream, position: vec3, velocity: vec3, across: vec3, life: number) {
  if (!stream.open) return;
  stream.open = false;
  for (let i = 0; i < REACH; i++) put(stream, position, velocity, across, life, true);
}

const _gap = vec3.create();
const _tangent = vec3.create();
const _x = vec3.create();
const _y = vec3.create();
const _m = new Float32Array(9);

/** Turns `slot` along `tangent` (unit), turning `across` with it as little as possible. */
function orient(slot: Slot, tangent: vec3) {
  vec3.scaleAndAdd(_x, slot.across, tangent, -vec3.dot(slot.across, tangent));
  if (vec3.squaredLength(_x) < 1e-6) {
    // It turned right round onto it: anything square to the tube will do.
    vec3.set(_x, tangent[1], tangent[2], tangent[0]);
    vec3.scaleAndAdd(_x, _x, tangent, -vec3.dot(_x, tangent));
  }
  vec3.normalize(_x, _x);
  vec3.copy(slot.across, _x);
  vec3.cross(_y, tangent, _x);
  _m.set([_x[0], _x[1], _x[2], _y[0], _y[1], _y[2], tangent[0], tangent[1], tangent[2]]);
  quat.fromMat3(slot.rotation, _m as never);
  quat.normalize(slot.rotation, slot.rotation);
}

/**
 * Works out every slot's width and rotation once the drops have moved, and puts the idle ones at the nozzle. `reach`
 * is how far apart neighbouring drops may be before a landed one is pulled along after a flying one.
 */
export function shapeStream(
  stream: WaterStream,
  nozzle: vec3,
  direction: vec3,
  across: vec3,
  fullLife: number,
  reach: number
) {
  const { slots, head, open } = stream;
  const n = slots.length;
  const flying = slots.map((s) => s.state === "live" && !s.cap);
  for (let i = 0; i < n; i++) {
    const slot = slots[i];
    if (slot.state === "landed") {
      // Stay while something with width is near, but not far behind it.
      let near = 0;
      for (let k = 1; k <= REACH && !near; k++) {
        if (flying[(i + k) % n]) near = k;
        else if (flying[(i - k + n) % n]) near = -k;
      }
      if (near) {
        const other = at(stream, i + near).position;
        vec3.subtract(_gap, slot.position, other);
        const length = vec3.length(_gap);
        const most = Math.abs(near) * reach;
        if (length > most) vec3.scaleAndAdd(slot.position, other, _gap, most / length);
      } else slot.state = "parked";
    }
    if (slot.state === "parked") {
      vec3.copy(slot.position, nozzle);
      vec3.copy(slot.across, across);
      slot.width = open && (i - head + n) % n < REACH ? 1 : NO_WIDTH;
    } else if (slot.state === "live" && !slot.cap) slot.width = flyingWidth(slot.life, fullLife);
    else slot.width = NO_WIDTH;
  }
  for (let i = 0; i < n; i++) {
    const slot = slots[i];
    // Slots run from older to newer, so the tube runs back towards the nozzle.
    vec3.negate(_tangent, slot.state === "parked" ? direction : slot.velocity);
    if (slot.state !== "parked") {
      const newer = at(stream, i + 1);
      const older = at(stream, i - 1);
      const from = older.state === "parked" ? slot : older;
      const to = newer.state === "parked" && !(open && newer.width === 1) ? slot : newer;
      vec3.subtract(_gap, to.position, from.position);
      if (vec3.squaredLength(_gap) > 1e-8) vec3.copy(_tangent, _gap);
    }
    if (vec3.squaredLength(_tangent) < 1e-12) vec3.set(_tangent, 0, 0, 1);
    vec3.normalize(_tangent, _tangent);
    orient(slot, _tangent);
  }
}

/** The weights of bones i - 1, i, i + 1 and i + 2 at `t` (0..1) of the way from bone i to the next. */
export function splineWeights(t: number): [number, number, number, number] {
  const u = 1 - t;
  return [
    (u * u * u) / 6,
    (3 * t * t * t - 6 * t * t + 4) / 6,
    (-3 * t * t * t + 3 * t * t + 3 * t + 1) / 6,
    (t * t * t) / 6,
  ];
}

/** The tube for `count` bones, joined up round the ring buffer, each ring in its bones' xy plane. */
export function streamGeometry(count: number, radius: number): BufferGeometry {
  const rings = count * RINGS;
  const vertices = rings * SIDES;
  const position = new Float32Array(vertices * 3);
  const normal = new Float32Array(vertices * 3);
  const uv = new Float32Array(vertices * 2);
  const joints = new Uint16Array(vertices * 4);
  const weights = new Float32Array(vertices * 4);
  const index = new Uint16Array(rings * SIDES * 6);
  for (let ring = 0, v = 0, f = 0; ring < rings; ring++) {
    const bone = Math.floor(ring / RINGS);
    const w = splineWeights((ring % RINGS) / RINGS);
    const nextRing = (ring + 1) % rings;
    for (let side = 0; side < SIDES; side++, v++) {
      const angle = (side / SIDES) * Math.PI * 2;
      normal.set([Math.cos(angle), Math.sin(angle), 0], v * 3);
      position.set([Math.cos(angle) * radius, Math.sin(angle) * radius, 0], v * 3);
      for (let k = 0; k < 4; k++) {
        joints[v * 4 + k] = (bone + k - 1 + count) % count;
        weights[v * 4 + k] = w[k];
      }
      const nextSide = (side + 1) % SIDES;
      const [a0, a1] = [ring * SIDES + side, ring * SIDES + nextSide];
      const [b0, b1] = [nextRing * SIDES + side, nextRing * SIDES + nextSide];
      index.set([a0, a1, b0, a1, b1, b0], f);
      f += 6;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setIndex(new BufferAttribute(index, 1));
  geometry.setAttribute("position", new BufferAttribute(position, 3));
  geometry.setAttribute("normal", new BufferAttribute(normal, 3));
  geometry.setAttribute("uv", new BufferAttribute(uv, 2));
  geometry.setAttribute("skinIndex", new BufferAttribute(joints, 4));
  geometry.setAttribute("skinWeight", new BufferAttribute(weights, 4));
  return geometry;
}
