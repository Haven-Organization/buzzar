/**
 * Buzzar: which players a world's script has been told about. Players already in the world arrive before its script can
 * be told (it's still loading), so they're told of once it's running; and it's only told that someone it knows has left.
 * The runtime fails on a player it doesn't know, which stopped the script when someone who was there first left.
 */
export class ScriptPeers {
  private known = new Set<number>();

  /** Whether to tell the script this player entered. */
  enter(peerIndex: number): boolean {
    if (this.known.has(peerIndex)) return false;
    this.known.add(peerIndex);
    return true;
  }

  /** Whether to tell the script this player left. */
  exit(peerIndex: number): boolean {
    return this.known.delete(peerIndex);
  }
}
