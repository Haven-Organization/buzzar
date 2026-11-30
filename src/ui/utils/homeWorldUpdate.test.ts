import { describe, expect, it } from "vitest";

import sharedMedia from "../../../res/sharedMedia.json";
import defaultWorlds from "../../../res/defaultWorlds.json";
import { isSharedCopy, shouldUpdateHomeAvatar, updatedHomeWorld } from "./homeWorldUpdate";

const { home } = defaultWorlds;
const scene = sharedMedia["/worlds/home/home.glb"];
const preview = sharedMedia["/worlds/home/home-preview.jpg"];
const media = { sceneUrl: scene.mxc, scenePreviewUrl: preview.mxc };

describe("updatedHomeWorld", () => {
  it("moves an earlier Buzzar scene to the current one", () => {
    for (const url of scene.previous) {
      const next = updatedHomeWorld({ scene_url: url, scene_preview_url: preview.mxc, version: 17, home: true }, media);
      expect(next).toEqual({
        scene_url: scene.mxc,
        scene_preview_url: preview.mxc,
        version: home.version,
        home: true,
      });
    }
  });

  it("keeps everything else in the event", () => {
    const next = updatedHomeWorld(
      { scene_url: scene.previous[0], script_url: "mxc://a.b/script", max_member_object_cap: 3, custom: 1 },
      media
    );
    expect(next).toMatchObject({ script_url: "mxc://a.b/script", max_member_object_cap: 3, custom: 1 });
  });

  it("leaves a scene its owner chose", () => {
    expect(updatedHomeWorld({ scene_url: "mxc://a.b/mine" }, media)).toBeUndefined();
    expect(updatedHomeWorld({ scene_url: "mxc://a.b/mine", home: true, version: 18 }, media)).toBeUndefined();
    expect(updatedHomeWorld({}, media)).toBeUndefined();
  });

  it("updates one from when scenes were uploaded per user", () => {
    expect(updatedHomeWorld({ scene_url: "mxc://a.b/old", home: true, version: 12 }, media)?.scene_url).toBe(scene.mxc);
  });

  it("keeps a preview its owner chose", () => {
    const next = updatedHomeWorld({ scene_url: scene.previous[0], scene_preview_url: "mxc://a.b/pic" }, media);
    expect(next?.scene_preview_url).toBe("mxc://a.b/pic");
  });
});

it("shouldUpdateHomeAvatar only replaces a missing or Buzzar picture", () => {
  expect(shouldUpdateHomeAvatar(undefined, "mxc://matrix.org/new")).toBe(true);
  expect(shouldUpdateHomeAvatar({ url: "mxc://a.b/mine" }, "mxc://matrix.org/new")).toBe(false);
  const ours = sharedMedia["/worlds/home/home-avatar.png"].mxc;
  expect(shouldUpdateHomeAvatar({ url: ours }, ours)).toBe(false);
  expect(shouldUpdateHomeAvatar({ url: ours }, "mxc://matrix.org/new")).toBe(true);
});

it("isSharedCopy knows the scene's earlier copies", () => {
  expect(isSharedCopy("/worlds/home/home.glb", "mxc://matrix.org/dIqhQAVbkWfhyWtwtWXQmMJQ")).toBe(true);
  expect(isSharedCopy("/worlds/home/home.glb", "mxc://a.b/c")).toBe(false);
});
