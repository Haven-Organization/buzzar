import { useCallback } from "react";
import { useNavigate } from "react-router-dom";

import { HOME_WORLD_PATH, isLocalWorld, Room, Session } from "../../matrix";
import { roomIdToAlias } from "../utils/matrixUtils";
import { useWorldLoader } from "./useWorldLoader";

let worldReloadId = 0;

export function useWorldNavigator(session: Session) {
  const navigate = useNavigate();
  const { exitWorld } = useWorldLoader();

  const navigateEnterWorld = useCallback(
    (
      world: Room,
      options?: {
        reload?: boolean;
        /** Buzzar: the instance to join (src/matrix/instances.ts): an instance ID, or "new". */
        instance?: string;
      }
    ) => {
      const { reload, instance } = options ?? {};

      const worldAlias = roomIdToAlias(session.rooms, world.id);
      const params = new URLSearchParams();
      if (reload) params.set("reload", String(++worldReloadId));
      if (instance) params.set("instance", instance);
      const query = params.toString();

      // Buzzar: the bundled Home World's address is /world/home (localWorld.ts).
      const path = isLocalWorld(world) ? HOME_WORLD_PATH : worldAlias ?? world.id;
      navigate(`/world/${path}${query ? `?${query}` : ""}`);
    },
    [session.rooms, navigate]
  );

  const navigateExitWorld = useCallback(() => {
    exitWorld();
    navigate("/");
  }, [navigate, exitWorld]);

  return {
    navigateEnterWorld,
    navigateExitWorld,
  };
}
