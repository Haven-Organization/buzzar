import { atom } from "jotai";

/**
 * Buzzar: whether you're holding an Item that does something of its own (a water gun: plugins/interaction/usable.ts).
 * The touch controls then have a button to put it down, as Use works the Item.
 */
export const heldUsableAtom = atom<boolean>(false);
