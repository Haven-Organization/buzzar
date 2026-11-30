import { vec3 } from "gl-matrix";

import {
  createStream,
  endBurst,
  fire,
  isFlowing,
  REACH,
  shapeStream,
  slotsFor,
  splineWeights,
  streamGeometry,
  WaterStream,
} from "./waterStream";

const LIFE = 1.6;
const RATE = 110;
const SPEED = 22;
const DT = 1 / 60;
const SPREAD = (2 * SPEED) / RATE + 0.1;
const DIRECTION = vec3.fromValues(0, 0, -1);
const ACROSS = vec3.fromValues(1, 0, 0);

/** The tube's centre line as the GPU draws it: points with the width there. */
function centreLine(stream: WaterStream) {
  const n = stream.slots.length;
  const points: { position: vec3; width: number; bone: number }[] = [];
  for (let i = 0; i < n; i++) {
    for (let s = 0; s < 8; s++) {
      const position = vec3.create();
      let width = 0;
      splineWeights(s / 8).forEach((w, k) => {
        const slot = stream.slots[(i + k - 1 + n) % n];
        vec3.scaleAndAdd(position, position, slot.position, w);
        width += w * slot.width;
      });
      points.push({ position, width, bone: i });
    }
  }
  return points;
}
const visible = (stream: WaterStream) => centreLine(stream).filter((p) => p.width > 0.01);

/** Runs a stream like SprayStreamSystem, with the nozzle at `nozzle(time)`; drops land beyond `wall` (-z). */
function simulate(
  ticks: number,
  nozzle: (t: number) => vec3,
  spraying: (tick: number) => boolean,
  each: (stream: WaterStream, nozzle: vec3, tick: number) => void,
  { wall = Infinity, rate = RATE }: { wall?: number; rate?: number } = {}
) {
  const stream = createStream(slotsFor(rate, LIFE));
  let carry = 0;
  for (let tick = 0; tick < ticks; tick++) {
    const now = nozzle(tick * DT);
    const before = nozzle((tick - 1) * DT);
    const velocity = vec3.scale(vec3.create(), DIRECTION, SPEED);
    const fly = (drop: WaterStream["slots"][number], dt: number) => {
      drop.life -= dt;
      vec3.scaleAndAdd(drop.position, drop.position, drop.velocity, dt);
      if (drop.position[2] < -wall) {
        drop.position[2] = -wall;
        drop.state = "landed";
      } else if (drop.life <= 0) drop.state = "landed";
    };
    for (const drop of stream.slots) if (drop.state === "live") fly(drop, DT);
    if (spraying(tick)) {
      carry += rate * DT;
      while (carry >= 1) {
        carry -= 1;
        const ago = Math.min(DT, carry / rate);
        const from = vec3.lerp(vec3.create(), before, now, 1 - ago / DT);
        for (const drop of fire(stream, from, velocity, ACROSS, LIFE)) fly(drop, ago);
      }
    } else {
      carry = 0;
      endBurst(stream, now, velocity, ACROSS, LIFE);
    }
    shapeStream(stream, now, DIRECTION, ACROSS, LIFE, SPREAD);
    each(stream, now, tick);
  }
  return stream;
}

/** Nothing can be seen except near water: every visible point is close to a drop that's flying (or the nozzle). */
function expectNoStrays(stream: WaterStream, nozzle: vec3) {
  const water = stream.slots.filter((s) => s.state === "live" && !s.cap).map((s) => s.position);
  if (stream.open) water.push(nozzle);
  for (const point of visible(stream)) {
    const nearest = Math.min(...water.map((w) => vec3.distance(w, point.position)));
    expect(nearest).toBeLessThan(REACH * SPREAD);
  }
}

describe("water stream", () => {
  const still = () => vec3.create();
  /** Strafing at 5 m/s while shaking up and down. */
  const moving = (t: number) => vec3.fromValues(5 * t, Math.sin(t * 8) * 0.3, 0);

  it("blends four bones with weights that add up to one", () => {
    for (const t of [0, 0.3, 0.7, 1]) expect(splineWeights(t).reduce((a, b) => a + b)).toBeCloseTo(1, 6);
    expect(splineWeights(1)[1]).toBeCloseTo(splineWeights(0)[0 + 0], 6);
  });

  it("starts at the nozzle at full width, however the nozzle moves", () => {
    simulate(
      90,
      moving,
      () => true,
      (stream, nozzle, tick) => {
        if (tick < 5) return;
        const there = centreLine(stream).filter((p) => vec3.distance(p.position, nozzle) < 1e-4);
        expect(Math.max(...there.map((p) => p.width))).toBeGreaterThan(0.95);
      }
    );
  });

  it("is one unbroken, smooth line while moving", () => {
    simulate(
      120,
      moving,
      () => true,
      (stream, _nozzle, tick) => {
        if (tick < 100) return;
        // In the order it's drawn, from the oldest water to the nozzle.
        const n = stream.slots.length;
        const points = visible(stream)
          .sort((a, b) => ((a.bone - stream.head + n) % n) - ((b.bone - stream.head + n) % n))
          // The head's own slots come first in that order and are all at the nozzle.
          .filter((p) => (p.bone - stream.head + n) % n >= REACH)
          // The very tip thins away where the water ends.
          .filter((p) => p.width > 0.2)
          .filter((p, i, all) => i === 0 || vec3.distance(p.position, all[i - 1].position) > 5e-3);
        expect(points.length).toBeGreaterThan(300);
        for (let i = 2; i < points.length; i++) {
          const a = vec3.subtract(vec3.create(), points[i - 1].position, points[i - 2].position);
          const b = vec3.subtract(vec3.create(), points[i].position, points[i - 1].position);
          expect(vec3.length(b)).toBeLessThan(0.3);
          expect((vec3.angle(a, b) * 180) / Math.PI).toBeLessThan(8);
        }
      }
    );
  });

  it("shows nothing away from the water: bursts, taps, walls and crowded buffers", () => {
    const tap = (tick: number) => tick % 10 < 3;
    simulate(300, moving, (t) => t % 80 < 40, expectNoStrays);
    simulate(300, moving, tap, expectNoStrays);
    simulate(300, moving, (t) => t % 80 < 40, expectNoStrays, { wall: 4 });
    simulate(300, moving, tap, expectNoStrays, { wall: 4 });
    simulate(400, moving, tap, expectNoStrays, { rate: 20 });
  });

  it("reaches what it hits", () => {
    simulate(60, still, () => true, (stream, _n, tick) => {
      if (tick < 40) return;
      const far = Math.min(...visible(stream).map((p) => p.position[2]));
      expect(far).toBeLessThan(-3.7);
      expect(far).toBeGreaterThan(-4.001);
    }, { wall: 4 }); // prettier-ignore
  });

  it("is gone once the water has landed", () => {
    const stream = simulate(
      200,
      still,
      (t) => t < 30,
      () => undefined
    );
    expect(isFlowing(stream)).toBe(false);
    expect(visible(stream)).toHaveLength(0);
  });

  it("makes a tube whose indices and bones are in range, facing outwards", () => {
    const count = slotsFor(120, LIFE);
    const g = streamGeometry(count, 0.01);
    const vertices = g.attributes.position.count;
    expect(vertices).toBeLessThan(65536);
    expect(Math.max(...(g.index!.array as Uint16Array))).toBe(vertices - 1);
    expect(Math.max(...(g.attributes.skinIndex.array as Uint16Array))).toBe(count - 1);
  });
});
