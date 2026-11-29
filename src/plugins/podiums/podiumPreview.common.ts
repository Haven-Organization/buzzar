/**
 * Buzzar: how avatar pedestals and Item podiums show what they offer:
 * - "model": the 3D preview.
 * - "image": a flatscreen with its picture (nothing is downloaded but the picture).
 * - "none": only the info panel.
 *
 * A world says which, for one podium (the node extension's `preview`) or all of them (the same extension's `preview`
 * in the file's root). Settings → Graphics → Image Podium Previews shows every 3D one as a flatscreen instead.
 */
export type PodiumForm = "model" | "image" | "none";

/** Set to true in this browser's storage: always flatscreens. */
export const IMAGE_PODIUMS_KEY = "buzzar.imagePodiums";

/** main -> game: whether 3D previews are shown as flatscreens. */
export const ImagePodiumsMessage = "software.haven.podiums.images";
export interface ImagePodiumsMessageType {
  type: typeof ImagePodiumsMessage;
  always: boolean;
}

const isForm = (v: unknown): v is PodiumForm => v === "model" || v === "image" || v === "none";

/** The form to show: the podium's own, else its file's default, else 3D; with `alwaysImages`, never 3D. */
export function podiumForm(own: unknown, fileDefault: unknown, alwaysImages: boolean): PodiumForm {
  const form = isForm(own) ? own : isForm(fileDefault) ? fileDefault : "model";
  return form === "model" && alwaysImages ? "image" : form;
}

/** Width over height of a PNG or JPEG, from its header. Undefined if it's neither (or malformed). */
export function imageAspect(bytes: Uint8Array): number | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const aspect = (w: number, h: number) => (w > 0 && h > 0 ? w / h : undefined);
  if (view.byteLength >= 24 && view.getUint32(0) === 0x89504e47) return aspect(view.getUint32(16), view.getUint32(20));
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return undefined;
  // JPEG: walk the segments to the frame header (SOF0–SOF15, which aren't DHT, JPG or DAC).
  for (let at = 2; at + 9 <= view.byteLength; ) {
    if (view.getUint8(at) !== 0xff) return undefined;
    const marker = view.getUint8(at + 1);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return aspect(view.getUint16(at + 7), view.getUint16(at + 5));
    }
    at += 2 + view.getUint16(at + 2);
  }
  return undefined;
}

/** The biggest width and height with this aspect (kept between 1:2 and 2:1) that fit. */
export function fitScreen(aspect: number, maxWidth: number, maxHeight: number): [number, number] {
  const a = Math.min(2, Math.max(0.5, aspect));
  return a * maxHeight > maxWidth ? [maxWidth, maxWidth / a] : [a * maxHeight, maxHeight];
}
