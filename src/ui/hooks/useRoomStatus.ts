import { isLocalWorldId, ObservableValue, RoomStatus, Session } from "../../matrix";
import { useAsyncObservableValue } from "./useAsyncObservableValue";

export function useRoomStatus(session: Session, roomId?: string) {
  return useAsyncObservableValue<RoomStatus>(
    () =>
      // Buzzar: a world that ships with the app (localWorld.ts) is always there to enter.
      isLocalWorldId(roomId)
        ? Promise.resolve(new ObservableValue<RoomStatus>(RoomStatus.Joined))
        : roomId
        ? session.observeRoomStatus(roomId)
        : Promise.resolve(new ObservableValue(undefined)),
    [session, roomId]
  );
}
