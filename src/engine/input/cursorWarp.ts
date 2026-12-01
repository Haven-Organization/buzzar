/**
 * Buzzar: Chromium on Linux/X11 keeps a locked cursor inside the window by throwing it back to the middle whenever it
 * comes within 15% of an edge. While a mouse button is held, that jump sometimes leaks into the page as a movement of
 * at least 35% of the window, the opposite way, added to one of the mouse's own small movements. The browser then
 * merges that with its neighbours into one event, which can look like any other: so it's looked for in the movements
 * an event was merged from (`getCoalescedEvents`), where it stands far out from the one before.
 */

export interface Movement {
  movementX: number;
  movementY: number;
}

/** A little under the 35%, as the jump has one of the mouse's own movements added to it. */
const JUMP = 0.28;
/** A leaked jump can still arrive just after the button is let go. */
const AFTER_RELEASE_MS = 100;

export class CursorWarpFilter {
  /** The last movement that was the mouse's own. */
  private last: Movement = { movementX: 0, movementY: 0 };
  private skipped = false;
  private heldAt = -Infinity;

  /** What to add to an event's movement to take out the jumps among the `movements` it was merged from. */
  correction(movements: Movement[], held: boolean, width: number, height: number, now: number) {
    if (held) this.heldAt = now;
    const canLeak = now - this.heldAt <= AFTER_RELEASE_MS;
    const correction = { x: 0, y: 0, jumps: 0 };
    for (const { movementX, movementY } of movements) {
      const jumped =
        Math.abs(movementX - this.last.movementX) >= width * JUMP ||
        Math.abs(movementY - this.last.movementY) >= height * JUMP;
      // Two in a row are the mouse's: a jump is always alone.
      if (canLeak && jumped && !this.skipped) {
        this.skipped = true;
        // It carried a real movement, which the one before is the best guess at.
        correction.x += this.last.movementX - movementX;
        correction.y += this.last.movementY - movementY;
        correction.jumps++;
        continue;
      }
      this.skipped = false;
      this.last = { movementX, movementY };
    }
    return correction;
  }
}
