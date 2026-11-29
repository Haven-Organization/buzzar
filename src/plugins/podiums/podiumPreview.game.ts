/** Buzzar: the parts avatar pedestals and Item podiums share for their previews (see podiumPreview.common.ts). */
import { BoxGeometry, PlaneGeometry } from "three";

import { addChild, removeChild } from "../../engine/component/transform";
import { GameContext } from "../../engine/GameTypes";
import { createMesh } from "../../engine/mesh/mesh.game";
import { defineModule, getModule, registerMessageHandler } from "../../engine/module/module.common";
import {
  RemoteImage,
  RemoteMaterial,
  RemoteNode,
  RemoteTexture,
  RemoteUICanvas,
  RemoteUIElement,
  RemoteUIText,
} from "../../engine/resource/RemoteResources";
import {
  ElementType,
  FlexAlign,
  FlexJustify,
  MaterialAlphaMode,
  MaterialType,
  TextureEncoding,
} from "../../engine/resource/schema";
import { addUIElementChild } from "../../engine/ui/ui.game";
import {
  fitScreen,
  imageAspect,
  ImagePodiumsMessage,
  ImagePodiumsMessageType,
  PodiumForm,
  podiumForm,
} from "./podiumPreview.common";

export interface PodiumPicture {
  image: RemoteImage;
  /** Width over height. */
  aspect: number;
}

/** A podium's preview: what it can show, and what's up now. */
export interface PodiumPreview {
  /** The screen goes on this, facing its +Z. */
  node: RemoteNode;
  /** Loads the 3D preview and adds it with `setPreviewModel`; false if it can't be loaded yet (asked again later). */
  loadModel: () => boolean;
  name: string;
  height: number;
  ownForm: unknown;
  fileForm: unknown;
  picture?: () => PodiumPicture | undefined;
  shown?: PodiumForm;
  screen?: RemoteNode;
  model?: { parent: RemoteNode; node: RemoteNode };
  /** The 3D preview is wanted but couldn't be asked for yet. */
  waiting?: boolean;
  /** The 3D preview is on its way. */
  loading?: boolean;
}

export const PodiumPreviewModule = defineModule<GameContext, { alwaysImages: boolean }>({
  name: "podium-previews",
  create() {
    return { alwaysImages: false };
  },
  init(ctx) {
    return registerMessageHandler(ctx, ImagePodiumsMessage, (ctx, message: ImagePodiumsMessageType) => {
      getModule(ctx, PodiumPreviewModule).alwaysImages = message.always === true;
    });
  },
});

/** A picture from the world's file (its shape read from the image itself). */
export function embeddedPicture(image: RemoteImage | undefined): PodiumPicture | undefined {
  if (!image) return undefined;
  const view = image.bufferView;
  const bytes = view && new Uint8Array(view.buffer.data, view.byteOffset, view.byteLength);
  return { image, aspect: (bytes && imageAspect(bytes)) ?? PREVIEW_ASPECT };
}

/** A picture bundled with Buzzar (all 3:4). */
export function bundledPicture(ctx: GameContext, path: string): PodiumPicture {
  const uri = new URL(path, self.location.origin).href;
  return { image: new RemoteImage(ctx.resourceManager, { name: path, uri }), aspect: PREVIEW_ASPECT };
}

/** Adds the loaded 3D preview, unless the preview has become a flatscreen meanwhile. */
export function setPreviewModel(preview: PodiumPreview, parent: RemoteNode, node: RemoteNode) {
  preview.loading = false;
  if (preview.shown !== "model" || preview.model) return;
  preview.waiting = false;
  addChild(parent, node);
  preview.model = { parent, node };
}

/** Shows the preview in the form the world and the user's setting call for. Cheap when nothing changed. */
export function updatePodiumPreview(ctx: GameContext, preview: PodiumPreview) {
  const form = podiumForm(preview.ownForm, preview.fileForm, getModule(ctx, PodiumPreviewModule).alwaysImages);
  if (form !== preview.shown) {
    preview.shown = form;
    preview.waiting = form === "model";
    if (form !== "model" && preview.model) {
      // Taken down rather than hidden: hidden ones would still cost memory and animation.
      removeChild(preview.model.parent, preview.model.node);
      preview.model = undefined;
    }
    if (form !== "image" && preview.screen) {
      removeChild(preview.node, preview.screen);
      preview.screen = undefined;
    }
    if (form === "image") {
      preview.screen = createScreen(ctx, preview);
      addChild(preview.node, preview.screen);
    }
  }
  if (preview.waiting && !preview.loading) {
    preview.loading = true;
    if (preview.loadModel()) preview.waiting = false;
    else preview.loading = false;
  }
}

const PREVIEW_ASPECT = 3 / 4;
const SCREEN_MAX_WIDTH = 0.8;
const BEZEL = 0.025;
const DEPTH = 0.04;
const FOOT_HEIGHT = 0.02;
const NECK_HEIGHT = 0.1;
const NAME_PIXELS = 480;

/** A flatscreen on a stand, `preview.height` tall at most, showing the picture (or, without one, the name). */
function createScreen(ctx: GameContext, preview: PodiumPreview): RemoteNode {
  const { resourceManager } = ctx;
  const picture = preview.picture?.();
  const maxHeight = Math.max(0.3, preview.height - FOOT_HEIGHT - NECK_HEIGHT - BEZEL * 2);
  const [width, height] = fitScreen(picture?.aspect ?? PREVIEW_ASPECT, SCREEN_MAX_WIDTH, maxHeight);
  const centre = FOOT_HEIGHT + NECK_HEIGHT + BEZEL + height / 2;

  const plastic = new RemoteMaterial(resourceManager, {
    type: MaterialType.Standard,
    name: "Podium Screen Frame",
    baseColorFactor: [0.02, 0.02, 0.025, 1],
    metallicFactor: 0.3,
    roughnessFactor: 0.4,
  });
  const backlight = new RemoteMaterial(resourceManager, {
    type: MaterialType.Unlit,
    name: "Podium Screen",
    baseColorFactor: [0.07, 0.09, 0.16, 1],
  });

  const root = new RemoteNode(resourceManager, { name: `${preview.name} screen` });
  const add = (name: string, geometry: BoxGeometry | PlaneGeometry, material: RemoteMaterial, at: number[]) =>
    addChild(
      root,
      new RemoteNode(resourceManager, {
        name,
        position: at as [number, number, number],
        mesh: createMesh(ctx, geometry, material),
      })
    );
  add("Foot", new BoxGeometry(width * 0.5, FOOT_HEIGHT, 0.24), plastic, [0, FOOT_HEIGHT / 2, 0]);
  // Up into the frame, so there's no gap.
  add("Neck", new BoxGeometry(0.07, NECK_HEIGHT + BEZEL, 0.03), plastic, [
    0,
    FOOT_HEIGHT + (NECK_HEIGHT + BEZEL) / 2,
    -DEPTH / 4,
  ]);
  add("Frame", new BoxGeometry(width + BEZEL * 2, height + BEZEL * 2, DEPTH), plastic, [0, centre, 0]);
  add("Screen", new PlaneGeometry(width, height), backlight, [0, centre, DEPTH / 2 + 0.002]);

  if (picture) {
    const geometry = new PlaneGeometry(width, height);
    // glTF images have their top at v = 0; three.js planes have it at v = 1.
    const uv = geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
    const material = new RemoteMaterial(resourceManager, {
      type: MaterialType.Unlit,
      name: "Podium Picture",
      alphaMode: MaterialAlphaMode.BLEND,
      baseColorTexture: new RemoteTexture(resourceManager, {
        name: "Podium Picture",
        source: picture.image,
        encoding: TextureEncoding.sRGB,
      }),
    });
    add("Picture", geometry, material, [0, centre, DEPTH / 2 + 0.004]);
  } else {
    const pixelHeight = Math.round((NAME_PIXELS * height) / width);
    const label = new RemoteUIElement(resourceManager, {
      width: NAME_PIXELS,
      height: pixelHeight,
      alignItems: FlexAlign.Center,
      justifyContent: FlexJustify.Center,
      padding: [16, 16, 16, 16],
    });
    const text = new RemoteUIElement(resourceManager, {
      type: ElementType.Text,
      text: new RemoteUIText(resourceManager, {
        value: preview.name,
        fontSize: 44,
        fontWeight: "bold",
        color: [1, 1, 1, 1],
      }),
    });
    addUIElementChild(label, text);
    addChild(
      root,
      new RemoteNode(resourceManager, {
        name: "Name",
        position: [0, centre, DEPTH / 2 + 0.004],
        uiCanvas: new RemoteUICanvas(resourceManager, {
          root: label,
          size: [width, height],
          width: NAME_PIXELS,
          height: pixelHeight,
        }),
      })
    );
  }
  return root;
}
