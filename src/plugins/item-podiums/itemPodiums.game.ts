/**
 * Buzzar Item podiums (glTF node extension `HAVEN_item_podium`): a spot in the world that shows an Item and gives one
 * to whoever clicks it, like avatar pedestals do with avatars.
 *
 * The node marks the top of the podium, with the info panel facing +Z. Buzzar adds a slowly turning model of the Item
 * (only its looks: no physics, sounds or behaviours) or a flatscreen with its picture, an info panel, and a clickable box. Clicking spawns the Item
 * exactly as your number keys do (ItemPodiumSystem), so the world's Items rules and limits apply.
 *
 * Item URIs are `mxc://` or `buzzar-builtin:<id>`. Anything else is refused: other players load a spawned Item by its
 * mxc, and a world must not make visitors fetch from third-party servers.
 */
import RAPIER from "@dimforge/rapier3d-compat";
import { quat, vec3 } from "gl-matrix";

import { addChild, updateMatrixWorld } from "../../engine/component/transform";
import { GameContext } from "../../engine/GameTypes";
import { GLTFResource, loadDefaultGLTFScene, loadGLTF } from "../../engine/gltf/gltf.game";
import { defineModule, getModule } from "../../engine/module/module.common";
import { isCustomItemId } from "../../engine/network/spawnRules.common";
import { addPhysicsBody, addPhysicsCollider, PhysicsModule } from "../../engine/physics/physics.game";
import { RemoteCollider, RemoteImage, RemoteNode, RemotePhysicsBody } from "../../engine/resource/RemoteResources";
import { getRemoteResource } from "../../engine/resource/resource.game";
import { ColliderType, InteractableType, PhysicsBodyType } from "../../engine/resource/schema";
import { addInfoPanel, PANEL_GAP, PANEL_SIZE, resolveMxcUri } from "../avatar-pedestals/pedestals.game";
import { addInteractableComponent } from "../interaction/interaction.game";
import { PodiumForm } from "../podiums/podiumPreview.common";
import {
  bundledPicture,
  embeddedPicture,
  PodiumPreview,
  setPreviewModel,
  updatePodiumPreview,
} from "../podiums/podiumPreview.game";
import { getBuiltinItemByMxc, getBuiltinItemByUri } from "../spawnables/builtinItems";
import { gltfBounds } from "../spawnables/itemFile";

/** glTF node extension `HAVEN_item_podium`. */
export interface GLTFItemPodiumExtension {
  item?: {
    /** mxc:// URI or buzzar-builtin:<id>. */
    uri?: string;
    name?: string;
    author?: string;
    license?: string;
    description?: string;
  };
  /** What to show: the turning 3D model, a flatscreen with the picture, or nothing but the panel. Default: the file's. */
  preview?: PodiumForm;
  /** glTF image index of the Item's picture, for the flatscreen and the info panel. */
  image?: number;
  /** Length of the model's longest side in metres. Default 0.8. */
  previewSize?: number;
  /** Height in metres of the space under the panel, which the model floats in the middle of. Default 1.2. */
  previewHeight?: number;
}

interface ItemPodium {
  stand: RemoteNode;
  /** The Item's mxc, which is what's spawned. Undefined if the file's URI isn't allowed. */
  mxc?: string;
  name: string;
  /** Turned every frame; the model hangs off it, centred. */
  turntable: RemoteNode;
  previewSize: number;
  preview: PodiumPreview;
}

export const ItemPodiumModule = defineModule<GameContext, { podiums: ItemPodium[] }>({
  name: "item-podiums",
  create() {
    return { podiums: [] };
  },
  init() {},
});

const DEFAULT_PREVIEW_SIZE = 0.8;
const DEFAULT_PREVIEW_HEIGHT = 1.2;
/** Radians per second. */
const TURN_SPEED = 0.5;

const positive = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback;

/** The mxc of the Item a podium offers, or undefined if its URI isn't allowed. */
export function resolvePodiumItem(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  if (isCustomItemId(uri)) return uri;
  return getBuiltinItemByUri(uri)?.mxc;
}

/** The scale and offset that centre a model on its turntable with its longest side `size` metres. */
export function fitPreview(bounds: { min: number[]; max: number[] }, size: number) {
  const longest = Math.max(...bounds.max.map((max, i) => max - bounds.min[i]));
  const scale = longest > 0 ? size / longest : 1;
  const offset = bounds.max.map((max, i) => (-(max + bounds.min[i]) / 2) * scale) as [number, number, number];
  return { scale, offset };
}

export function addItemPodium(
  ctx: GameContext,
  node: RemoteNode,
  extension: GLTFItemPodiumExtension,
  image?: RemoteImage,
  fileForm?: unknown
) {
  const module = getModule(ctx, ItemPodiumModule);
  const physics = getModule(ctx, PhysicsModule);
  const info = extension.item ?? {};
  const name = info.name ?? "Item";
  const previewHeight = positive(extension.previewHeight, DEFAULT_PREVIEW_HEIGHT);
  const panelY = previewHeight + PANEL_GAP + PANEL_SIZE[1] / 2;
  const clickableHeight = panelY + PANEL_SIZE[1] / 2;
  const mxc = resolvePodiumItem(info.uri);

  const stand = new RemoteNode(ctx.resourceManager, { name: `Take "${name}"` });
  // Attach first: physics bodies take their world transform when created.
  addChild(node, stand);
  updateMatrixWorld(stand);

  addPhysicsCollider(
    ctx.world,
    stand,
    new RemoteCollider(ctx.resourceManager, {
      type: ColliderType.Box,
      size: [PANEL_SIZE[0], clickableHeight, 0.7],
      offset: [0, clickableHeight / 2, 0],
      activeEvents: RAPIER.ActiveEvents.COLLISION_EVENTS,
      // A sensor: clickable, but players can still walk or jump onto the podium.
      isTrigger: true,
    })
  );
  addPhysicsBody(
    ctx.world,
    physics,
    stand,
    new RemotePhysicsBody(ctx.resourceManager, { type: PhysicsBodyType.Static })
  );
  addInteractableComponent(ctx, physics, stand, InteractableType.Interactable);

  const turntable = new RemoteNode(ctx.resourceManager, {
    name: `${name} preview`,
    position: [0, previewHeight / 2, 0],
  });
  addChild(stand, turntable);

  addInfoPanel(ctx, node, panelY, name, info, "Click the Item to take one", image);

  if (!mxc) console.warn(`Item podium "${name}": unsupported Item URI ${info.uri}`);
  const podium: ItemPodium = {
    stand,
    mxc,
    name,
    turntable,
    previewSize: positive(extension.previewSize, DEFAULT_PREVIEW_SIZE),
    preview: {
      node: stand,
      name,
      height: previewHeight,
      ownForm: extension.preview,
      fileForm,
      picture: () => {
        if (image) return embeddedPicture(image);
        const builtin = mxc ? getBuiltinItemByMxc(mxc) : undefined;
        return builtin && bundledPicture(ctx, builtin.preview);
      },
      loadModel: () => loadPreview(ctx, podium),
    },
  };
  module.podiums.push(podium);
}

/** False until the Item's URL is known (the homeserver may not be yet). */
function loadPreview(ctx: GameContext, podium: ItemPodium): boolean {
  const url = podium.mxc && resolveMxcUri(ctx, podium.mxc);
  if (!url) return false;
  loadGLTF(ctx, url)
    .then((resource) => {
      if (getRemoteResource(ctx, podium.stand.eid) !== podium.stand) return; // world unloaded meanwhile
      addPreviewModel(ctx, podium, resource);
    })
    .catch((error) => {
      podium.preview.loading = false;
      console.warn(`Item podium "${podium.name}": preview unavailable`, error);
    });
  return true;
}

function addPreviewModel(ctx: GameContext, podium: ItemPodium, resource: GLTFResource) {
  const bounds = gltfBounds(resource.root as never);
  const { scale, offset } = bounds
    ? fitPreview(bounds, podium.previewSize)
    : { scale: 1, offset: [0, 0, 0] as [number, number, number] };
  const model = new RemoteNode(ctx.resourceManager, {
    name: podium.name,
    position: offset,
    scale: [scale, scale, scale],
  });
  loadDefaultGLTFScene(ctx, resource, { existingNode: model, modelOnly: true });
  setPreviewModel(podium.preview, podium.turntable, model);
}

const UP: vec3 = [0, 1, 0];

/** Loads waiting previews, turns them, and calls `onTaken` with the Item of each podium our own player clicked. */
export function updateItemPodiums(ctx: GameContext, pressed: ReadonlySet<RemoteNode>, onTaken: (mxc: string) => void) {
  const { podiums } = getModule(ctx, ItemPodiumModule);
  for (let i = podiums.length - 1; i >= 0; i--) {
    const podium = podiums[i];
    if (getRemoteResource(ctx, podium.stand.eid) !== podium.stand) {
      podiums.splice(i, 1);
      continue;
    }
    updatePodiumPreview(ctx, podium.preview);
    quat.setAxisAngle(podium.turntable.quaternion, UP, ((ctx.elapsed / 1000) * TURN_SPEED) % (Math.PI * 2));
    if (podium.mxc && pressed.has(podium.stand)) onTaken(podium.mxc);
  }
}
