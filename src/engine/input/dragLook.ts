/**
 * Buzzar: looking around by dragging with the right mouse button, for when the page may not capture the mouse at all:
 * Buzzar as a widget in a Matrix client whose frame doesn't allow pointer lock (no `allow-pointer-lock` in its
 * `sandbox`). The frame can't change or read that, so it's known once a request for the mouse is refused for it
 * (ui/utils/pointerLock.ts). The left button then works as usual; the right one only looks.
 */
export const RIGHT_BUTTON = 2;

let blocked = false;
const listeners = new Set<() => void>();

/** Whether the mouse can't be captured on this page. */
export function pointerLockBlocked() {
  return blocked;
}

export function setPointerLockBlocked() {
  if (blocked) return;
  blocked = true;
  for (const listener of listeners) listener();
}

export function onPointerLockBlocked(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Whether a refusal is for good. (The same error type also means "released a moment ago, try again".) */
export function isSandboxRefusal(error: unknown): boolean {
  return error instanceof DOMException && error.name === "SecurityError" && /sandbox/i.test(error.message);
}
