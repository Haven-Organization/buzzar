# HAVEN_item_podium

## Contributors

- Buzzar contributors

## Status

Experimental (Buzzar)

## Dependencies

Written against the glTF 2.0 spec.

## Overview

This extension marks a node as an Item podium: a spot in the world that shows an [Item](../HAVEN_item/README) and gives one to each visitor who clicks it. It works like [HAVEN_avatar_pedestal](../HAVEN_avatar_pedestal/README) does for avatars.

The node marks the top of a podium, facing its local +Z axis. It does not need a mesh; the podium is modeled separately.

Buzzar adds, as children of the node:

- A slowly turning 3D model of the Item, or a flatscreen with its picture. See [Preview forms](#preview-forms). The model is only for show: the file's physics, sounds, lights and behaviors aren't loaded.
- An info panel 0.9 by 0.5 meters, 0.2 meters above the preview, showing the picture (if `image` is set), the Item's name, author, license and description, and the line "Click the Item to take one".
- A clickable box 0.9 meters wide and 0.7 meters deep that covers both the preview and the panel.

Clicking spawns the Item for the visitor who clicked, the same way their number keys do: one whose file says `"held": true` goes straight into their hold, and the world's Items rules and object limits apply. It isn't added to their Items.

## Preview forms

A podium shows what it offers in one of three forms:

| `preview` | Shows                                                                                                                                                            |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"model"` | A 3D preview.                                                                                                                                                    |
| `"image"` | A flatscreen on a stand showing the picture: `image`, else the picture bundled with a built-in Item, else its name on a blank screen. The 3D model isn't loaded. |
| `"none"`  | Only the info panel and clickable box.                                                                                                                           |

A node's own `preview` decides. Without one, the file's default does: the same extension in the glTF root's `extensions`, for every podium of this kind in the file. Without either, it's `"model"`.

```json
"extensions": {
  "HAVEN_item_podium": { "preview": "image" }
}
```

Users can turn on **Settings → Graphics → Image Podium Previews** to see every `"model"` podium as `"image"`, in any world. The change applies straight away.

## Item URIs

| Form                  | Example                    | Behavior                                                                                                                       |
| --------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `mxc://`              | `mxc://example.org/AbCdEf` | An Item uploaded to Matrix, loaded through each visitor's homeserver.                                                          |
| `buzzar-builtin:<id>` | `buzzar-builtin:water-gun` | An Item bundled with Buzzar. Current ids: `water-gun`. It's spawned under its shared `mxc://` copy, so any client can load it. |

Anything else is refused, so a world cannot make visitors fetch from third-party servers. A refused URI logs a warning; the podium shows no 3D preview and gives nothing.

## glTF Schema Updates

Usage of the extension must be listed in the `extensionsUsed` array. It can be added to any `node`:

```json
"nodes": [
  {
    "name": "Item podium Water Gun",
    "translation": [5.6, 0.32, 5],
    "rotation": [0, -0.7071068, 0, 0.7071068],
    "extensions": {
      "HAVEN_item_podium": {
        "item": {
          "uri": "buzzar-builtin:water-gun",
          "name": "Water Gun",
          "author": "Mr.Nein",
          "license": "CC BY 4.0",
          "description": "Hold to spray, pump it to refill."
        }
      }
    }
  }
]
```

| Property        | Type      | Description                                                                                                                                                      | Required                                        |
| --------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `item`          | `object`  | `uri` (see [Item URIs](#item-uris)), and `name`, `author`, `license` and `description` for the panel.                                                            | Yes                                             |
| `preview`       | `string`  | `"model"`, `"image"` or `"none"`. See [Preview forms](#preview-forms).                                                                                           | No, default: the file's default, else `"model"` |
| `image`         | `integer` | Index into the glTF `images` array of the Item's picture, shown on the flatscreen and on the info panel. PNG and JPEG keep their shape; others are shown at 3:4. | No                                              |
| `previewSize`   | `number`  | Length in meters of the 3D model's longest side.                                                                                                                 | No, default: `0.8`                              |
| `previewHeight` | `number`  | Height in meters of the space under the panel. The model floats in its middle.                                                                                   | No, default: `1.2`                              |

## Compatibility

Clients that do not know this extension ignore it: only the separately modeled podium is visible. Do not list `HAVEN_item_podium` in `extensionsRequired`.

## Known Implementations

- Buzzar (`src/plugins/item-podiums/`, with the preview forms in `src/plugins/podiums/`). Example scene: `scripts/buzzar/home/compose-home.mjs`.
