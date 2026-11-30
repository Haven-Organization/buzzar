import { Bone, Group, Matrix4, Vector3 } from "three";

import type { HumanoidMapping } from "./humanoid";
import {
  createSpringRig,
  detectSpringChains,
  getSpringChains,
  parseVRM0Springs,
  parseVRM1Springs,
  SpringChainSpec,
  SpringSettings,
  updateSpringRig,
  bakeAvatarMotion,
  DEFAULT_EAR_MOTION,
  parseEarMotion,
  parseHavenSprings,
  SLEEVE_MAX_ANGLE,
} from "./springBones";

const mapping = (bones: Record<string, number>): HumanoidMapping => ({
  format: "vrm1" as HumanoidMapping["format"],
  bones: new Map(Object.entries(bones)) as HumanoidMapping["bones"],
  facesNegativeZ: false,
});

/** head (0) → hair (1) → hair tip (2), hair hanging forward along +Z, 10 cm per segment. */
function makeChain() {
  const root = new Group();
  const head = new Bone();
  head.position.set(0, 1.5, 0);
  const hair = new Bone();
  hair.position.set(0, 0.1, 0);
  const tip = new Bone();
  tip.position.set(0, 0, 0.1);
  root.add(head);
  head.add(hair);
  hair.add(tip);
  const objs = [head, hair, tip];
  return { root, head, hair, tip, objectFor: (i: number) => objs[i] };
}

const spec = (settings: Partial<SpringSettings> = {}): SpringChainSpec => ({
  joints: [1],
  settings: {
    stiffness: 1,
    gravityPower: 0,
    gravityDir: new Vector3(0, -1, 0),
    dragForce: 0.4,
    hitRadius: 0,
    ...settings,
  },
  colliders: [],
});

const tipWorld = (tip: Bone) => new Vector3().setFromMatrixPosition(tip.matrixWorld);
const at = (x: number, y: number, z: number) => new Matrix4().makeTranslation(x, y, z).toArray();

describe("spring bone simulation", () => {
  it("stays at rest when nothing moves and there is no gravity", () => {
    const { root, tip, objectFor } = makeChain();
    const rig = createSpringRig([spec()], objectFor)!;
    for (let i = 0; i < 60; i++) updateSpringRig(rig, root, at(0, 0, 0), 1 / 60);
    expect(tipWorld(tip).distanceTo(new Vector3(0, 1.6, 0.1))).toBeLessThan(1e-4);
  });

  it("droops under gravity but keeps the bone length", () => {
    const { root, hair, tip, objectFor } = makeChain();
    const rig = createSpringRig([spec({ stiffness: 0.2, gravityPower: 1 })], objectFor)!;
    for (let i = 0; i < 120; i++) updateSpringRig(rig, root, at(0, 0, 0), 1 / 60);
    const t = tipWorld(tip);
    expect(t.y).toBeLessThan(1.6 - 0.02);
    expect(t.distanceTo(new Vector3().setFromMatrixPosition(hair.matrixWorld))).toBeCloseTo(0.1, 4);
  });

  it("lies on the ground under the avatar's feet instead of sinking through it", () => {
    const { root, head, hair, tip, objectFor } = makeChain();
    head.position.set(0, 0, 0); // the joint is 10 cm above the feet, the tip 10 cm out
    const rig = createSpringRig([spec({ stiffness: 0.2, gravityPower: 2, hitRadius: 0.02 })], objectFor)!;
    for (let i = 0; i < 240; i++) updateSpringRig(rig, root, at(0, 0, 0), 1 / 60);
    const t = tipWorld(tip);
    expect(t.y).toBeGreaterThanOrEqual(0.02 - 1e-4);
    expect(t.y).toBeLessThan(0.05);
    expect(t.distanceTo(new Vector3().setFromMatrixPosition(hair.matrixWorld))).toBeCloseTo(0.1, 4);
  });

  it("lags behind when the avatar moves, then settles back", () => {
    const { root, tip, objectFor } = makeChain();
    const rig = createSpringRig([spec({ stiffness: 2, dragForce: 0.5 })], objectFor)!;
    updateSpringRig(rig, root, at(0, 0, 0), 1 / 60);
    // Step sideways (+X) by 5 cm in one frame: the tip trails behind the joint.
    updateSpringRig(rig, root, at(0.05, 0, 0), 1 / 60);
    expect(tipWorld(tip).x).toBeLessThan(0.05 - 0.005);
    for (let i = 0; i < 300; i++) updateSpringRig(rig, root, at(0.05, 0, 0), 1 / 60);
    expect(tipWorld(tip).distanceTo(new Vector3(0.05, 1.6, 0.1))).toBeLessThan(1e-3);
  });

  it("snaps back to rest after a teleport instead of swinging wildly", () => {
    const { root, tip, objectFor } = makeChain();
    const rig = createSpringRig([spec({ stiffness: 0.5, dragForce: 0.1 })], objectFor)!;
    updateSpringRig(rig, root, at(0, 0, 0), 1 / 60);
    updateSpringRig(rig, root, at(50, 0, 0), 1 / 60);
    expect(tipWorld(tip).distanceTo(new Vector3(50, 1.6, 0.1))).toBeLessThan(1e-4);
  });

  it("is pushed out of a sphere collider", () => {
    const { root, head, tip, objectFor } = makeChain();
    const chain = spec({ stiffness: 0, gravityPower: 2 });
    // A ball just below and in front of the hair joint: gravity would otherwise swing the tip through it.
    chain.colliders = [{ node: 0, offset: [0, 0.03, 0.1], radius: 0.05 }];
    const rig = createSpringRig([chain], objectFor)!;
    for (let i = 0; i < 120; i++) updateSpringRig(rig, root, at(0, 0, 0), 1 / 60);
    const ball = new Vector3(0, 0.03, 0.1).applyMatrix4(head.matrixWorld);
    expect(tipWorld(tip).distanceTo(ball)).toBeGreaterThanOrEqual(0.05 - 1e-4);
  });
});

describe("how far springs swing", () => {
  const heavy = { stiffness: 0.2, gravityPower: 1 };
  const degrees = (bone: Bone) => (2 * Math.acos(Math.min(1, Math.abs(bone.quaternion.w))) * 180) / Math.PI;
  const settle = (root: Group, rig: ReturnType<typeof createSpringRig>) => {
    for (let i = 0; i < 120; i++) updateSpringRig(rig!, root, at(0, 0, 0), 1 / 60);
  };

  it("stops at the file's maxAngle", () => {
    const { root, hair, tip, objectFor } = makeChain();
    settle(root, createSpringRig([spec({ ...heavy, maxAngle: 5 })], objectFor));
    expect(degrees(hair)).toBeCloseTo(5, 2);
    expect(tipWorld(tip).distanceTo(new Vector3().setFromMatrixPosition(hair.matrixWorld))).toBeCloseTo(0.1, 4);
  });

  it("reads maxAngle from HAVEN_avatar_motion and bakes it back", () => {
    const gltf = { nodes: [{}], extensions: { HAVEN_avatar_motion: { springs: [{ joints: [0], maxAngle: 7 }] } } };
    const chains = parseHavenSprings(gltf)!;
    expect((chains[0].settings as SpringSettings).maxAngle).toBe(7);
    expect(bakeAvatarMotion(chains, false).springs[0].maxAngle).toBe(7);
  });

  /** A forearm along +Z with a sleeve bone on it pointing along `direction`. */
  function makeSleeve(direction: Vector3, settings: Partial<SpringSettings> = {}, kind: string | undefined = "cloth") {
    const { root, head: elbow, hair: sleeve, tip, objectFor } = makeChain();
    const wrist = new Bone();
    wrist.position.set(0, 0, 0.2);
    elbow.add(wrist);
    sleeve.position.set(0, 0, 0.01);
    tip.position.copy(direction).multiplyScalar(0.18);
    const limbs = new Map([[elbow, wrist]]);
    // The bones themselves have no names, as in the game.
    const nameFor = (i: number) => ["Elbow_L", "Sleeve0_L", "Sleeve0_L_end"][i];
    settle(root, createSpringRig([{ ...spec({ ...heavy, ...settings }), kind }], objectFor, { limbs, nameFor }));
    return degrees(sleeve);
  }
  const ALONG = new Vector3(0, 0, 1);

  it("keeps a sleeve around the arm, so the arm doesn't come through it", () => {
    expect(makeSleeve(ALONG)).toBeCloseTo(SLEEVE_MAX_ANGLE, 2);
  });

  it("leaves a sleeve's hanging part, a file's own limit and an author's own springs alone", () => {
    expect(makeSleeve(new Vector3(0, -0.5, 0.87).normalize())).toBeGreaterThan(5);
    expect(makeSleeve(ALONG, { maxAngle: 12 })).toBeCloseTo(12, 2);
    expect(makeSleeve(ALONG, {}, "")).toBeGreaterThan(5);
  });
});

describe("spring bone sources", () => {
  it("reads VRM 0.x bone groups, including descendants, and flips z", () => {
    const chains = parseVRM0Springs({
      nodes: [{ children: [1] }, { children: [2] }, {}],
      extensions: {
        VRM: {
          secondaryAnimation: {
            boneGroups: [{ stiffiness: 2, gravityPower: 0.5, gravityDir: { x: 0, y: 0, z: 1 }, dragForce: 0.3, hitRadius: 0.05, bones: [1], colliderGroups: [0] }],
            colliderGroups: [{ node: 0, colliders: [{ offset: { x: 0, y: 0.1, z: 0.2 }, radius: 0.1 }] }],
          },
        },
      },
    })!; // prettier-ignore
    expect(chains).toHaveLength(1);
    expect(chains[0].joints).toEqual([1, 2]);
    const settings = chains[0].settings as SpringSettings;
    expect(settings.stiffness).toBe(2);
    expect(settings.gravityDir.z).toBe(-1);
    expect(chains[0].colliders[0].offset).toEqual([0, 0.1, -0.2]);
  });

  it("reads VRM 1.0 springs with per-joint settings and the tip joint", () => {
    const chains = parseVRM1Springs({
      extensions: {
        VRMC_springBone: {
          colliders: [{ node: 0, shape: { capsule: { offset: [0, 0, 0], radius: 0.05, tail: [0, 0.2, 0] } } }],
          colliderGroups: [{ colliders: [0] }],
          springs: [
            { joints: [{ node: 1, stiffness: 3 }, { node: 2, stiffness: 1 }, { node: 3 }], colliderGroups: [0] },
          ],
        },
      },
    })!;
    expect(chains[0].joints).toEqual([1, 2, 3]);
    expect(chains[0].lastIsTip).toBe(true);
    expect((chains[0].settings as { stiffness: number }[]).map((s) => s.stiffness)).toEqual([3, 1, 1]);
    expect(chains[0].colliders[0].tail).toEqual([0, 0.2, 0]);
  });

  it("detects hair, ears and ribbons on plain glTF avatars, not twist bones or the skeleton", () => {
    const gltf = {
      nodes: [
        { name: "Head", children: [1, 3, 5] },
        { name: "Bn_m_hair_001", children: [2] },
        { name: "Bn_m_hair_002" },
        { name: "Bn_l_ear_001", children: [4] },
        { name: "Bn_l_ear_002" },
        { name: "Bone_ribbon00" },
        { name: "Bone-L-ForeArm-Twist_0106" },
        { name: "Upper Chest", children: [6, 8] },
        { name: "B_chestbow00" },
        { name: "Hair_Unattached" },
      ],
      skins: [{ joints: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }],
    };
    const chains = detectSpringChains(gltf, mapping({ head: 0, upperChest: 7 }));
    const roots = chains.map((c) => gltf.nodes[c.joints[0]].name);
    expect(roots).toEqual(["Bn_m_hair_001", "Bn_l_ear_001", "Bone_ribbon00", "B_chestbow00"]);
    expect(chains[0].joints).toEqual([1, 2]);
    // Ears are stiffer than hair.
    const stiff = (i: number) => (chains[i].settings as { stiffness: number }).stiffness;
    expect(stiff(1)).toBeGreaterThan(stiff(0));
  });

  it("prefers VRM data over name detection", () => {
    const gltf = {
      nodes: [{ name: "Head", children: [1] }, { name: "hair" }],
      skins: [{ joints: [0, 1] }],
      extensions: { VRM: { secondaryAnimation: { boneGroups: [], colliderGroups: [] } } },
    };
    expect(getSpringChains(gltf, mapping({ head: 0 }))).toEqual([]);
  });
});

describe("spring rig building", () => {
  it("keeps hubs with several strands fixed and swings the strands", () => {
    const root = new Group();
    const hub = new Bone();
    const a = new Bone();
    const b = new Bone();
    a.position.set(0.1, 0, 0);
    b.position.set(-0.1, 0, 0);
    root.add(hub);
    hub.add(a, b);
    const objs = [hub, a, b];
    const rig = createSpringRig(
      [{ joints: [0, 1, 2], settings: { stiffness: 1, gravityPower: 0, gravityDir: new Vector3(0, -1, 0), dragForce: 0.4, hitRadius: 0 }, colliders: [] }],
      (i) => objs[i]
    )!; // prettier-ignore
    expect(rig.joints.map((j) => j.bone)).toEqual([a, b]);
  });

  it("simulates only skin joints, so helper nodes beside them (game rigs' Handle bones) don't freeze a chain", () => {
    const gltf = {
      nodes: [
        { name: "Head", children: [1] },
        { name: "Ear_01_L", children: [2, 3] },
        { name: "Ear_02_L", children: [4] },
        { name: "Ear_01_L_Handle" },
        { name: "Ear_02_L_Handle" },
      ],
      skins: [{ joints: [0, 1, 2] }],
    };
    const chains = detectSpringChains(gltf, mapping({ head: 0 }));
    expect(chains).toHaveLength(1);
    expect(chains[0].joints).toEqual([1, 2]);
    expect(chains[0].kind).toBe("ear");
    // Built on objects, the ear's joints swing (the helper isn't a second strand that would make them hubs).
    const root = new Group();
    const objs = gltf.nodes.map((n) => Object.assign(new Bone(), { name: n.name }));
    root.add(objs[0]);
    objs[0].add(objs[1]);
    objs[1].add(objs[2], objs[3]);
    objs[2].add(objs[4]);
    objs[0].position.set(0, 1.5, 0);
    objs[1].position.set(0.05, 0.1, 0);
    objs[2].position.set(0, 0.04, 0);
    objs[3].position.set(0, 0.01, 0.01);
    objs[4].position.set(0, 0.04, 0);
    const rig = createSpringRig(chains, (i) => objs[i])!;
    expect(rig.joints.map((j) => j.bone.name)).toEqual(["Ear_01_L", "Ear_02_L"]);
  });

  it("folds ears back and down now and then, and lets them come back up", () => {
    const root = new Group();
    const head = new Bone();
    head.position.set(0, 1.5, 0);
    const ear = Object.assign(new Bone(), { name: "Ear_L" });
    ear.position.set(0.05, 0.1, 0);
    const tip = new Bone();
    tip.position.set(0, 0.06, 0);
    root.add(head);
    head.add(ear);
    ear.add(tip);
    const objs = [head, ear, tip];
    const chain: SpringChainSpec = {
      joints: [1, 2],
      kind: "ear",
      settings: { stiffness: 3.2, gravityPower: 0, gravityDir: new Vector3(0, -1, 0), dragForce: 0.6, hitRadius: 0 },
      colliders: [],
    };
    root.updateMatrixWorld(true);
    const rig = createSpringRig([chain], (i) => objs[i])!;
    expect(rig.ears?.joints).toHaveLength(1);
    rig.ears!.untilNext = 0;
    // Always fold (random 0 picks a fold), then watch the tip go behind the head and come back.
    let minZ = 0;
    for (let i = 0; i < 600; i++) {
      updateSpringRig(rig, root, at(0, 0, 0), 1 / 60, () => 0);
      minZ = Math.min(minZ, tipWorld(tip).z);
      if (i === 120) break;
    }
    expect(minZ).toBeLessThan(-0.03); // back (the avatar faces +Z)
    // After the fold ends the ear rises again.
    rig.ears!.untilNext = 1000;
    for (let i = 0; i < 300; i++) updateSpringRig(rig, root, at(0, 0, 0), 1 / 60, () => 0);
    expect(tipWorld(tip).y).toBeGreaterThan(1.5 + 0.1 + 0.05);
  });

  it("moves ears like a horse's: rarely, one or both, at different speeds", () => {
    const root = new Group();
    const head = new Bone();
    head.position.set(0, 1.5, 0);
    root.add(head);
    const objs: Bone[] = [head];
    for (const side of [1, -1]) {
      const ear = Object.assign(new Bone(), { name: side > 0 ? "Ear_L" : "Ear_R" });
      ear.position.set(0.05 * side, 0.1, 0);
      const tip = new Bone();
      tip.position.set(0, 0.06, 0);
      head.add(ear);
      ear.add(tip);
      objs.push(ear, tip);
    }
    const settings = {
      stiffness: 3.2,
      gravityPower: 0,
      gravityDir: new Vector3(0, -1, 0),
      dragForce: 0.6,
      hitRadius: 0,
    };
    const chains: SpringChainSpec[] = [
      { joints: [1, 2], kind: "ear", settings, colliders: [] },
      { joints: [3, 4], kind: "ear", settings, colliders: [] },
    ];
    root.updateMatrixWorld(true);
    const rig = createSpringRig(chains, (i) => objs[i])!;
    // A repeatable random sequence.
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const starts: number[] = [];
    const moving: boolean[][] = [];
    const durations: number[] = [];
    let wasMoving = false;
    let since = 0;
    for (let f = 0; f < 60 * 300; f++) {
      updateSpringRig(rig, root, at(0, 0, 0), 1 / 60, random);
      const now = rig.ears!.joints.map((e) => e.amount > 0.05);
      const any = now.some(Boolean);
      if (any && !wasMoving) {
        starts.push(f / 60);
        moving.push(now);
        since = f;
      }
      if (any) moving[moving.length - 1] = moving[moving.length - 1].map((m, i) => m || now[i]);
      if (!any && wasMoving) durations.push((f - since) / 60);
      wasMoving = any;
    }
    // Rare: at least 15 s apart; a handful in five minutes.
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThan(15);
    expect(starts.length).toBeGreaterThanOrEqual(4);
    expect(starts.length).toBeLessThanOrEqual(14);
    // Sometimes one ear, sometimes both.
    expect(moving.some((m) => m.filter(Boolean).length === 1)).toBe(true);
    expect(moving.some((m) => m.every(Boolean))).toBe(true);
    // Mostly quick flicks.
    const quick = durations.filter((d) => d < 1.2).length;
    expect(quick / durations.length).toBeGreaterThan(0.5);
  });

  it("round-trips springs and ear settings through HAVEN_avatar_motion, which overrides detection", () => {
    const chains: SpringChainSpec[] = [
      {
        joints: [1, 2],
        kind: "ear",
        settings: {
          stiffness: 3.2,
          gravityPower: 0,
          gravityDir: new Vector3(0, -1, 0),
          dragForce: 0.6,
          hitRadius: 0.01,
        },
        colliders: [],
      },
    ];
    const ext = bakeAvatarMotion(chains, { ...DEFAULT_EAR_MOTION, gapSeconds: [30, 60] });
    const gltf = { nodes: [{}, {}, {}], extensions: { HAVEN_avatar_motion: JSON.parse(JSON.stringify(ext)) } };
    const parsed = parseHavenSprings(gltf)!;
    expect(parsed).toHaveLength(1);
    expect(parsed[0].joints).toEqual([1, 2]);
    expect(parsed[0].kind).toBe("ear");
    expect((parsed[0].settings as { stiffness: number }).stiffness).toBeCloseTo(3.2);
    expect(parseEarMotion(gltf)).toMatchObject({ gapSeconds: [30, 60], foldShare: DEFAULT_EAR_MOTION.foldShare });
    // An empty list means no springs at all (detection doesn't kick in).
    expect(parseHavenSprings({ nodes: [], extensions: { HAVEN_avatar_motion: { springs: [] } } })).toEqual([]);
    expect(parseEarMotion({ extensions: { HAVEN_avatar_motion: { earMotion: { enabled: false } } } })).toBe(false);
    expect(parseEarMotion({})).toEqual(DEFAULT_EAR_MOTION);
  });
});
