/** How fast the third-person camera moves back out to the wanted distance once nothing is in the way (m/s). */
export const RETURN_SPEED = 4;

/**
 * How far along the boom (from the head) the camera may go: the wanted `length`, or less when something is in the
 * way (`hitDistance`), easing back out at {@link RETURN_SPEED} from `previous` once it's clear. Pulling in is instant.
 */
export function boomDistance(
  length: number,
  hitDistance: number | undefined,
  previous: number | undefined,
  dt: number
) {
  const allowed = hitDistance === undefined ? length : Math.min(hitDistance, length);
  if (previous === undefined) return allowed;
  return Math.min(allowed, previous + RETURN_SPEED * dt);
}
