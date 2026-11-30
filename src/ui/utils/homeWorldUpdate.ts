/**
 * Buzzar: what updating a Buzzar-made Home World changes in its room. Only what Buzzar put there is replaced: a scene,
 * preview or room picture its owner chose is kept, and so is everything else in the events (a script, an object cap…).
 */
import sharedMedia from "../../../res/sharedMedia.json";
import defaultWorlds from "../../../res/defaultWorlds.json";

type Content = Record<string, unknown>;
type SharedFile = { mxc: string; previous?: string[] };
const SHARED: Record<string, SharedFile | undefined> = sharedMedia;

/**
 * Since this version every Home World points at a shared copy (res/sharedMedia.json, with its `previous` ones). Before
 * it, Buzzar could upload the scene to the user's own server, so its address says nothing.
 */
const ALWAYS_SHARED_VERSION = 17;

/** Whether `url` is a shared copy, current or earlier, of this bundled file. */
export function isSharedCopy(path: string, url: unknown): boolean {
  const file = SHARED[path];
  return typeof url === "string" && !!file && (file.mxc === url || !!file.previous?.includes(url));
}

/** Written by Buzzar (World Settings drops `home` when it saves), and from when scenes could be users' own uploads. */
const fromBeforeSharing = (world: Content) =>
  world.home === true && (typeof world.version !== "number" || world.version < ALWAYS_SHARED_VERSION);

/** The Home World's new `org.matrix.msc3815.world` content, or undefined to leave it: its scene isn't Buzzar's. */
export function updatedHomeWorld(
  current: Content,
  media: { sceneUrl: string; scenePreviewUrl: string }
): Content | undefined {
  const { home } = defaultWorlds;
  const old = fromBeforeSharing(current);
  if (!old && !isSharedCopy(home.sceneUrl, current.scene_url)) return undefined;
  const ourPreview = old || !current.scene_preview_url || isSharedCopy(home.scenePreviewUrl, current.scene_preview_url);
  return {
    ...current,
    version: home.version,
    scene_url: media.sceneUrl,
    ...(ourPreview ? { scene_preview_url: media.scenePreviewUrl } : {}),
    home: true,
  };
}

/** Whether to give the room the new Home World picture: it has none, or an earlier one of Buzzar's. */
export function shouldUpdateHomeAvatar(current: Content | undefined, newUrl: string): boolean {
  const url = current?.url;
  if (!url) return true;
  return url !== newUrl && isSharedCopy(defaultWorlds.home.defaultAvatar.url, url);
}
