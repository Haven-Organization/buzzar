import { useEffect } from "react";

import { MainContext } from "../../engine/MainThread";
import { Thread } from "../../engine/module/module.common";
import {
  IMAGE_PODIUMS_KEY,
  ImagePodiumsMessage,
  ImagePodiumsMessageType,
} from "../../plugins/podiums/podiumPreview.common";
import { useLocalStorage } from "./useLocalStorage";

/** Buzzar: tells the game about Settings → Graphics → Image Podium Previews, now and whenever it changes. */
export function useImagePodiums(mainThread: MainContext | undefined) {
  const [always] = useLocalStorage<boolean>(IMAGE_PODIUMS_KEY, false);
  useEffect(() => {
    mainThread?.sendMessage<ImagePodiumsMessageType>(Thread.Game, { type: ImagePodiumsMessage, always });
  }, [mainThread, always]);
}
