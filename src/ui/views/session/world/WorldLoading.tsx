import { useCallback, useEffect, useRef, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";

import { isLocalWorld, onRelayDownload, Room } from "../../../../matrix";
import { MainContext } from "../../../../engine/MainThread";
import { registerMessageHandler } from "../../../../engine/module/module.common";
import { FetchProgressMessage, FetchProgressMessageType } from "../../../../engine/utils/fetchWithProgress.game";
import { Progress } from "../../../atoms/progress/Progress";
import { Text } from "../../../atoms/text/Text";
import { useMainThreadContext } from "../../../hooks/useMainThread";
import { bytesToSize, getPercentage } from "../../../utils/common";
import "./WorldLoading.css";
import { Button } from "../../../atoms/button/Button";
import { WorldPreviewCard } from "../../components/world-preview-card/WorldPreviewCard";
import { overlayVisibilityAtom } from "../../../state/overlayVisibility";
import { useWorldNavigator } from "../../../hooks/useWorldNavigator";
import { useMatrix } from "../../../hooks/useMatrix";
import { usePowerLevels } from "../../../hooks/usePowerLevels";
import { useOpenOverlayWindow } from "../../../hooks/useOpenOverlayWindow";
import { OverlayWindow } from "../../../state/overlayWindow";
import { developerModeAtom } from "../../../state/developerMode";
import {
  WorldLoadStage,
  worldLoadPercent,
  worldLoadSceneAtom,
  worldLoadStageAtom,
} from "../../../state/worldLoadStage";
import { Dots } from "../../../atoms/loading/Dots";

const LOAD_ERROR_DETAILS = "\n\nDetails: ";

/** Buzzar: a world load error's plain summary and its technical details (engine: withLoadErrorDetails). */
export function splitLoadError(message: string): [string, string | undefined] {
  const at = message.indexOf(LOAD_ERROR_DETAILS);
  return at === -1 ? [message, undefined] : [message.slice(0, at), message.slice(at + LOAD_ERROR_DETAILS.length)];
}

interface WorldLoadProgress {
  loaded: number;
  total: number;
}

const STAGE_LABELS: Record<WorldLoadStage, string> = {
  download: "Downloading scene",
  build: "Building the world",
  join: "Joining the call",
  enter: "Entering",
  graphics: "Preparing graphics",
};

function useWorldLoadingProgress(): [() => void, WorldLoadProgress] {
  const engine = useMainThreadContext();
  const [loadProgress, setLoadProgress] = useState<WorldLoadProgress>({ loaded: 0, total: 0 });
  const setStage = useSetAtom(worldLoadStageAtom);
  const scene = useAtomValue(worldLoadSceneAtom);
  // Buzzar: Haven reported this scene's download (relayed: the page gets the file only once Haven has all of it).
  const relayed = useRef(false);

  useEffect(() => {
    const onFetchProgress = (ctx: MainContext, message: FetchProgressMessage) => {
      const { loaded, total, done } = message.status;
      // Haven's report already showed the download; the page reading the finished file would restart the bar.
      if (!relayed.current) setLoadProgress({ loaded, total });
      // Buzzar: the download is over; the engine now builds the world (the old card sat on "100%" meanwhile).
      if (done || (total > 0 && loaded >= total)) {
        setStage((current) => (current.stage === "download" ? { stage: "build", since: performance.now() } : current));
      }
    };
    return registerMessageHandler(engine, FetchProgressMessageType, onFetchProgress);
  }, [engine, setStage]);

  useEffect(() => {
    relayed.current = false;
    if (!scene) return;
    return onRelayDownload(({ mxc, loaded, total }) => {
      if (mxc !== scene) return;
      relayed.current = true;
      setLoadProgress({ loaded, total });
    });
  }, [scene]);

  const reset = useCallback(() => {
    relayed.current = false;
    setLoadProgress({ loaded: 0, total: 0 });
  }, []);

  return [reset, loadProgress];
}

/** Buzzar: re-render now and then while loading, so the bar keeps moving through steps of unknown length. */
function useTicker(active: boolean, intervalMs = 250) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(performance.now()), intervalMs);
    return () => clearInterval(id);
  }, [active, intervalMs]);
  return now;
}

export function WorldLoading({ world, loading, error }: { world: Room; loading: boolean; error?: Error }) {
  const [overlayVisible] = useAtom(overlayVisibilityAtom);
  const [resetLoadProgress, loadProgress] = useWorldLoadingProgress();
  const [creator, setCreator] = useState<string>();
  const { session } = useMatrix(true);
  const { navigateEnterWorld, navigateExitWorld } = useWorldNavigator(session);
  // Buzzar: a world without a scene (e.g. a copied room that lost its world event) can be fixed right here.
  const { getPowerLevel, canSendStateEvent } = usePowerLevels(world);
  const canSetScene = canSendStateEvent("org.matrix.msc3815.world", getPowerLevel(session.userId));
  const openOverlayWindow = useOpenOverlayWindow();
  const missingScene = !!error && /scene does not exist/i.test(error.message);
  // Buzzar: a plain message, with the technical part (after "Details:") only in Developer Mode.
  const developerMode = useAtomValue(developerModeAtom);
  const [errorSummary, errorDetails] = error ? splitLoadError(error.message) : [];
  const { stage, since } = useAtomValue(worldLoadStageAtom);
  const now = useTicker(!error && loading);
  const downloaded = loadProgress.total > 0 ? loadProgress.loaded / loadProgress.total : undefined;
  const percent = worldLoadPercent(stage, downloaded, now - since);

  useEffect(() => {
    resetLoadProgress();
  }, [resetLoadProgress, loading]);

  useEffect(() => {
    let disposed = false;
    world?.getStateEvent("m.room.create", "").then((stateEvent) => {
      if (disposed) return;
      const creatorId = stateEvent?.event.sender;
      if (!creatorId) return;
      // Buzzar: a world that ships with the app (localWorld.ts) has a made-up creator; it's Buzzar's own.
      setCreator(isLocalWorld(world) ? "Buzzar" : creatorId);
    });
    return () => {
      disposed = true;
    };
  }, [world]);

  if (overlayVisible) return null;

  return (
    <>
      {error && (
        <div className="WorldLoading flex justify-center">
          <WorldPreviewCard
            title={world.name ?? world.canonicalAlias ?? "Unknown World"}
            desc={
              missingScene
                ? canSetScene
                  ? "This world has no 3D scene yet. Choose one in its settings."
                  : "This world has no 3D scene yet. Ask its owner to set one."
                : developerMode && errorDetails
                ? `${errorSummary} (${errorDetails})`
                : errorSummary
            }
            options={
              <div className="flex gap-xxs">
                <Button onClick={navigateExitWorld} fill="outline">
                  Exit
                </Button>
                {missingScene && canSetScene ? (
                  <Button onClick={() => openOverlayWindow({ type: OverlayWindow.WorldSettings, roomId: world.id })}>
                    Set Scene
                  </Button>
                ) : (
                  <Button
                    onClick={() => {
                      navigateEnterWorld(world, { reload: true });
                    }}
                  >
                    Reload
                  </Button>
                )}
              </div>
            }
          />
        </div>
      )}
      {!error && loading && (
        <div className="WorldLoading flex justify-center">
          <WorldPreviewCard
            title={world.name ?? world.canonicalAlias ?? "Unknown World"}
            desc={creator ? `Created by ${creator}` : undefined}
            content={
              <div className="flex flex-column gap-xs">
                <Progress variant="secondary" max={100} value={percent} />
                <div className="flex justify-between items-center gap-md">
                  {/* Buzzar: every step after the download too, with dots that keep moving while the page is busy. */}
                  <div className="WorldLoading__stage flex items-center gap-xs">
                    <Text variant="b3">
                      {stage === "download" && loadProgress.total > 0
                        ? `${STAGE_LABELS.download}: ${getPercentage(loadProgress.total, loadProgress.loaded)}%`
                        : STAGE_LABELS[stage]}
                    </Text>
                    <Dots size="sm" />
                  </div>
                  {stage === "download" && loadProgress.total > 0 ? (
                    <Text variant="b3">{`${bytesToSize(loadProgress.loaded)} / ${bytesToSize(
                      loadProgress.total
                    )}`}</Text>
                  ) : stage === "download" && loadProgress.loaded > 0 ? (
                    <Text variant="b3">{bytesToSize(loadProgress.loaded)}</Text>
                  ) : (
                    <Text variant="b3">{`${percent}%`}</Text>
                  )}
                </div>
              </div>
            }
            options={
              <div className="flex gap-xxs">
                <Button onClick={navigateExitWorld} fill="outline">
                  Cancel
                </Button>
              </div>
            }
          />
        </div>
      )}
    </>
  );
}
