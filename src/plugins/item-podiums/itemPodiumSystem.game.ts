import { GameContext } from "../../engine/GameTypes";
import { pressedByOurPlayer } from "../interaction/interaction.game";
import { queueItemSpawn } from "../thirdroom/action-bar.game";
import { updateItemPodiums } from "./itemPodiums.game";

/**
 * Buzzar: Item podiums. A click spawns the Item for our own player (other players' clicks arrive as presses too, and
 * are theirs). Runs before ActionBarSystem, which does the spawning.
 */
export function ItemPodiumSystem(ctx: GameContext) {
  updateItemPodiums(ctx, pressedByOurPlayer, queueItemSpawn);
}
