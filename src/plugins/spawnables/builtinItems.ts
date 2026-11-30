/**
 * Buzzar: Items bundled with Buzzar (public/gltf/items, see their licence files there) that worlds can offer on Item
 * podiums with `buzzar-builtin:<id>`. `mxc` is one shared copy on matrix.org (res/sharedMedia.json): the spawned
 * Item is named by it, so every client (and the world's Items rules) knows it as an ordinary custom Item. Buzzar
 * itself loads the bundled file. When a file changes, run scripts/buzzar/sync-shared-media.mjs and copy the new mxc
 * here (sharedMedia.test.ts checks).
 */
export interface BuiltinItem {
  id: string;
  path: string;
  /** Its picture (3:4), for flatscreen podiums. */
  preview: string;
  mxc: string;
}

export const BUILTIN_ITEMS: readonly BuiltinItem[] = [
  {
    id: "water-gun",
    path: "/gltf/items/water-gun.glb",
    preview: "/image/items/water-gun.png",
    mxc: "mxc://matrix.org/ttQaFheLCSHHtkFKBSfIEemi",
  },
];

const BUILTIN_ITEM_SCHEME = "buzzar-builtin:";

export function getBuiltinItemByUri(uri: string): BuiltinItem | undefined {
  if (!uri.startsWith(BUILTIN_ITEM_SCHEME)) return undefined;
  const id = uri.slice(BUILTIN_ITEM_SCHEME.length);
  return BUILTIN_ITEMS.find((item) => item.id === id);
}

export function getBuiltinItemByMxc(mxc: string): BuiltinItem | undefined {
  return BUILTIN_ITEMS.find((item) => item.mxc === mxc);
}
