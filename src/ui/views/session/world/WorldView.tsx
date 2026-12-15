import { useCallback, useEffect, useRef, useState } from "react";
import classNames from "classnames";
import { useAtom, useAtomValue } from "jotai";
import { useKBar, VisualState } from "kbar";

import { activeRelay, isLocalWorld, Room } from "../../../../matrix";
import {
  installPointerLockTracking,
  requestGamePointerLock,
  resumedRecently,
  wasReleasedByCode,
} from "../../../utils/pointerLock";
import { WorldChat } from "../world-chat/WorldChat";
import { Stats } from "../stats/Stats";
import { Text } from "../../../atoms/text/Text";
import { useKeyDown } from "../../../hooks/useKeyDown";
import { useEvent } from "../../../hooks/useEvent";
import "./WorldView.css";
import { EditorView } from "../editor/EditorView";
import { TouchControls, useTouchControlsEnabled } from "../touch-controls/TouchControls";
import { Nametags } from "../nametags/Nametags";
import { useMainThreadContext } from "../../../hooks/useMainThread";
import { getModule, registerMessageHandler } from "../../../../engine/module/module.common";
import { useToast } from "../../../hooks/useToast";
import { useMatrix } from "../../../hooks/useMatrix";
import { MainContext } from "../../../../engine/MainThread";
import { createDisposables } from "../../../../engine/utils/createDisposables";
import { useCalls } from "../../../hooks/useCalls";
import { useRoomCall } from "../../../hooks/useRoomCall";
import { useWebXRSession } from "../../../hooks/useWebXRSession";
import { worldChatVisibilityAtom } from "../../../state/worldChatVisibility";
import { overlayVisibilityAtom } from "../../../state/overlayVisibility";
import { worldNoticeAtom } from "../../../state/worldNotice";
import { useNameMode } from "../../../utils/nameDisplay";
import { useWorldRules } from "../../../hooks/useWorldRules";
import { WorldMap } from "../world-map/WorldMap";
import { worldAtom } from "../../../state/world";
import { PlayerModule } from "../../../../engine/player/Player.main";
import { HotbarControls, WorldControls } from "./WorldControls";
import { WorldOnboarding } from "./WorldOnboarding";
import { WorldInteraction } from "./WorldInteraction";
import {
  EnterWebXRAction,
  MembersDialogAction,
  MuteButtonAction,
  ShortcutDialogAction,
  useToggleEditorAction,
  useTogglePhysicsDebugAction,
  useToggleNamesAction,
  useToggleHudAction,
  useToggleStatsAction,
} from "../cmd-panel/actions";
import { inputFocused } from "../../../utils/common";
import { useDisableInput } from "../../../hooks/useDisableInput";
import { WorldUpgradedDialog } from "./WorldUpgradedDialog";
import { editorEnabledAtom } from "../../../state/editor";
import { usePowerLevels } from "../../../hooks/usePowerLevels";
import { useResumePlay } from "../../../hooks/useResumePlay";
import { awaitingLockAtom, mouseFreedAtom } from "../../../state/mouseMode";
import { hudHiddenAtom } from "../../../state/hud";
import { useAvatarCulling } from "../../../hooks/useAvatarCulling";
import { useHeldBack } from "../../../hooks/useBlockedUsers";
import { screenShareDialogAtom } from "../../../state/screenShareDialog";
import { canShareScreens, ScreenShareDialog } from "./ScreenShareDialog";
import { IdleLeave } from "./IdleLeave";
import { ObjectCapReachedMessage, ThirdRoomMessageType } from "../../../../plugins/thirdroom/thirdroom.common";
import { pointerLockBlocked } from "../../../../engine/input/dragLook";
import { DragLookHint } from "./DragLookHint";

interface WorldViewProps {
  world: Room;
}

const HEADPHONES_TIP_KEY = "buzzar.headphonesTipShown";

export function WorldView({ world }: WorldViewProps) {
  const mainThread = useMainThreadContext();
  const { session } = useMatrix(true);
  const { getPowerLevel, canSendStateEvent } = usePowerLevels(world);
  const local = isLocalWorld(world);
  const canEditScene = canSendStateEvent("org.matrix.msc3815.world", getPowerLevel(session.userId));
  const calls = useCalls(session);
  const activeCall = useRoomCall(calls, world.id);
  const hasCall = !!activeCall?.hasJoined;
  const isWorldEntered = useAtomValue(worldAtom).entered;
  const [worldChatVisible, setWorldChatVisibility] = useAtom(worldChatVisibilityAtom);
  const [overlayVisible, setOverlayVisibility] = useAtom(overlayVisibilityAtom);
  const [editorEnabled, setEditorEnabled] = useAtom(editorEnabledAtom);
  const [pointerLocked, setPointerLocked] = useState(document.pointerLockElement === mainThread.canvas);
  // Buzzar: "Click to play" shows after the player freed the mouse with Tab, or when going back to the game (closing
  // the overlay, chat or editor with Escape) didn't get the mouse back. Opening and closing those keeps whichever mode
  // the player was in. Coming back from another window never shows the prompt: the keyboard works without the lock
  // and the first click on the world takes the mouse for looking around.
  const [mouseFreed, setMouseFreed] = useAtom(mouseFreedAtom);
  const [screenShareOpen, setScreenShareOpen] = useAtom(screenShareDialogAtom);
  const [awaitingLock, setAwaitingLock] = useAtom(awaitingLockAtom);
  useEffect(() => {
    if (pointerLocked) {
      setMouseFreed(false);
      setAwaitingLock(false);
    }
  }, [pointerLocked, setMouseFreed, setAwaitingLock]);
  useEffect(
    () => () => {
      setMouseFreed(false);
      setAwaitingLock(false);
    },
    [setMouseFreed, setAwaitingLock]
  );
  const resumePlay = useResumePlay();
  // If the click that entered the world still counts as a user gesture, take the pointer now (the lock taken on
  // that click may have been refused, e.g. right after Escape released one).
  useEffect(() => {
    const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (isWorldEntered && activation?.isActive && document.pointerLockElement !== mainThread.canvas) {
      requestGamePointerLock(mainThread.canvas);
    }
  }, [isWorldEntered, mainThread]);

  // Buzzar: latest UI state for the pointer-lock listener below.
  const uiStateRef = useRef({ isWorldEntered, overlayVisible, worldChatVisible, editorEnabled });
  uiStateRef.current = { isWorldEntered, overlayVisible, worldChatVisible, editorEnabled };

  useEffect(() => {
    installPointerLockTracking();
    let wasLocked = document.pointerLockElement === mainThread.canvas;
    const update = () => {
      const locked = document.pointerLockElement === mainThread.canvas;
      setPointerLocked(locked);
      // Buzzar: the browser consumes the Escape that releases pointer lock, so the page never sees it. If the lock
      // was released by the browser (not our own code) while the window still has focus, that was Escape: the mouse
      // is now free (Escape frees and captures it; Tab opens the overlay). Alt-Tab releases it too, but the window
      // has lost focus.
      const ui = uiStateRef.current;
      if (
        wasLocked &&
        !locked &&
        !wasReleasedByCode() &&
        document.hasFocus() &&
        ui.isWorldEntered &&
        !ui.overlayVisible &&
        !ui.worldChatVisible &&
        !ui.editorEnabled &&
        !resumedRecently() &&
        !getModule(mainThread, PlayerModule).orbiting
      ) {
        setMouseFreed(true);
      }
      wasLocked = locked;
    };
    document.addEventListener("pointerlockchange", update);
    return () => document.removeEventListener("pointerlockchange", update);
  }, [mainThread, setMouseFreed]);
  // Buzzar: while "Click to play" shows, using a controller dismisses it (the pad doesn't need the mouse).
  const clickToPlayShown = isWorldEntered && mouseFreed && !pointerLocked;
  useEffect(() => {
    if (!clickToPlayShown) return;
    const timer = window.setInterval(() => {
      const used = Array.from(navigator.getGamepads?.() ?? []).some(
        (pad) =>
          !!pad && (pad.buttons.some((button) => button.pressed) || pad.axes.some((axis) => Math.abs(axis) > 0.5))
      );
      if (used) setMouseFreed(false);
    }, 100);
    return () => window.clearInterval(timer);
  }, [clickToPlayShown, setMouseFreed]);
  const [statsEnabled, setStatsEnabled] = useState(false);

  const { toastShown, toastContent, showToast } = useToast();

  // Buzzar: the world's object rules go to the engine; moderators hear about blocked attempts.
  const notifyModerator = useCallback((text: string) => showToast(text, 6000), [showToast]);
  useWorldRules(world, notifyModerator);
  // Buzzar: only the avatars near you are loaded and drawn (Settings → Graphics → Avatar Culling).
  useAvatarCulling();

  // Buzzar: if this world's ban lists ban you, everyone else's Buzzar holds you back: say so instead of leaving you
  // in an empty world wondering why.
  const heldBack = useHeldBack(world.id);
  const ownBan = heldBack?.ownBan();
  const ownBanText = ownBan
    ? `This world's ban list bans you${
        ownBan.reason ? ` (${ownBan.reason})` : ""
      }, so people here can't see or hear you (except anyone who lets you through, such as friends).`
    : undefined;
  useEffect(() => {
    if (ownBanText) showToast(ownBanText, 12000);
  }, [ownBanText, showToast]);

  // Buzzar: one-off notices about this world (e.g. its script wasn't run or stopped).
  const [worldNotice, setWorldNotice] = useAtom(worldNoticeAtom);
  useEffect(() => {
    if (!worldNotice) return;
    showToast(worldNotice.text, 8000);
    setWorldNotice(undefined);
  }, [worldNotice, setWorldNotice, showToast]);

  // Buzzar: voices come from other players' positions, which echo cancellation copes with badly, so speakers feed
  // everyone's voices back into the mic. Suggest headphones once, a few seconds into the first world (Third Room #339).
  useEffect(() => {
    let seen = false;
    try {
      seen = localStorage.getItem(HEADPHONES_TIP_KEY) === "1";
    } catch {
      // storage unavailable: show it every time rather than never
    }
    // Nobody to hear us without a call (src/matrix/soloCall.ts).
    if (seen || !hasCall) return;
    const timer = window.setTimeout(() => {
      showToast(
        "Tip: wear headphones in worlds. With speakers, others can hear themselves echo back through your mic.",
        9000
      );
      try {
        localStorage.setItem(HEADPHONES_TIP_KEY, "1");
      } catch {
        // storage unavailable
      }
    }, 4000);
    return () => window.clearTimeout(timer);
  }, [showToast, hasCall]);

  // Buzzar: say when a controller is picked up (browsers only list one after a button press on it), and remember
  // whether one is connected: then closing the menu needs no click to play, since the pad doesn't use the mouse.
  const [padConnected, setPadConnected] = useState(false);
  // Buzzar (Third Room #156): on-screen controls on phones and tablets (or when turned on in Settings → Controls).
  const touchControls = useTouchControlsEnabled();
  const worldViewRef = useRef<HTMLDivElement>(null);

  // Buzzar (Third Room #156): with touch controls, the open chat sits just above the on-screen keyboard. Browsers that
  // shrink the page for the keyboard (Chrome/Brave with interactive-widget=resizes-content, index.html) need nothing;
  // others (Safari) only shrink the visual viewport, so the keyboard's height is measured and lifts the chat.
  useEffect(() => {
    const view = window.visualViewport;
    const element = worldViewRef.current;
    if (!touchControls || !view || !element) return;
    const update = () => {
      const inset = Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop));
      element.style.setProperty("--keyboard-inset", `${inset}px`);
    };
    update();
    view.addEventListener("resize", update);
    view.addEventListener("scroll", update);
    return () => {
      view.removeEventListener("resize", update);
      view.removeEventListener("scroll", update);
      element.style.removeProperty("--keyboard-inset");
    };
  }, [touchControls]);

  /** Closes chat from a tap (touch controls have no Escape key): the keyboard goes away too. */
  const closeChat = useCallback(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setWorldChatVisibility(false);
  }, [setWorldChatVisibility]);
  useEffect(() => {
    const anyPad = () => Array.from(navigator.getGamepads?.() ?? []).some((pad) => !!pad && pad.connected);
    setPadConnected(anyPad());
    const onConnected = (e: GamepadEvent) => {
      setPadConnected(true);
      showToast(
        `Controller connected${e.gamepad.id ? `: ${e.gamepad.id.split("(")[0].trim()}` : ""}. Back shows the controls.`,
        5000
      );
    };
    const onDisconnected = () => setPadConnected(anyPad());
    window.addEventListener("gamepadconnected", onConnected);
    window.addEventListener("gamepaddisconnected", onDisconnected);
    return () => {
      window.removeEventListener("gamepadconnected", onConnected);
      window.removeEventListener("gamepaddisconnected", onDisconnected);
    };
  }, [showToast]);

  const camRigModule = getModule(mainThread, PlayerModule);
  const [nameMode, setNameMode] = useNameMode();
  const showNames = nameMode !== "off";
  const { isWebXRSupported, enterXR, isPresenting } = useWebXRSession();

  const { kbarVisible } = useKBar((state) => ({ kbarVisible: state.visualState !== VisualState.hidden }));
  useDisableInput(kbarVisible);

  useToggleNamesAction(nameMode, setNameMode, showToast);
  useToggleHudAction(showToast);
  const [hudHidden, setHudHidden] = useAtom(hudHiddenAtom);
  useEffect(() => () => setHudHidden(false), [setHudHidden]);
  useToggleEditorAction(setEditorEnabled, canEditScene, showToast);
  useTogglePhysicsDebugAction();
  useToggleStatsAction(setStatsEnabled);

  useEffect(() => {
    const onObjectCapReached = (ctx: MainContext, message: ObjectCapReachedMessage) => {
      showToast("Maximum number of objects reached.");
    };

    const disposables = createDisposables([
      registerMessageHandler(mainThread, ThirdRoomMessageType.ObjectCapReached, onObjectCapReached),
    ]);
    return () => {
      disposables();
    };
  }, [mainThread, showToast]);

  useKeyDown(
    (e) => {
      if (e.key === "Escape" && camRigModule.orbiting) {
        return;
      }

      if (e.key === "Escape") {
        // Buzzar: a held Escape repeats; only the first press toggles anything.
        if (e.repeat) return;
        if (worldChatVisible) {
          resumePlay();
          setWorldChatVisibility(false);
          return;
        }

        if (inputFocused()) return;

        if (editorEnabled) {
          resumePlay();
          setEditorEnabled(false);
          return;
        }

        if (overlayVisible) {
          resumePlay();
          setOverlayVisibility(false);
          return;
        }

        // Buzzar: Escape only frees the mouse (browsers release it on Escape themselves, and keep that keypress; see
        // the pointer-lock listener). It never captures it again: a held or late Escape did that by surprise, hiding
        // "Click to play" without the game getting the mouse. Clicking the world (or using a controller) resumes.
        if (document.pointerLockElement === mainThread.canvas) document.exitPointerLock();
        setMouseFreed(true);
        return;
      }

      if (inputFocused()) return;

      // Buzzar: Tab opens and closes the overlay (Escape closes it too, and frees/captures the mouse). An ordinary key
      // press, so the mouse comes back the moment the overlay closes. In a text field Tab still moves focus.
      if (e.code === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        if (worldChatVisible || editorEnabled) return;
        e.preventDefault();
        if (e.repeat) return;
        if (overlayVisible) {
          resumePlay();
          setOverlayVisibility(false);
        } else {
          document.exitPointerLock();
          setOverlayVisibility(true);
        }
        return;
      }

      // Buzzar: a world that ships with the app (localWorld.ts) has no chat.
      if (e.key === "Enter" && !overlayVisible && !worldChatVisible && !local) {
        if (document.activeElement !== document.body) return;
        document.exitPointerLock();
        setWorldChatVisibility(true);
        return;
      }
    },
    [worldChatVisible, overlayVisible, editorEnabled, local]
  );

  useEvent(
    "click",
    (e) => {
      if (isWorldEntered === false) return;

      // Buzzar: only lock when not already locked. Re-requesting while locked fires another pointerlockchange,
      // whose key reset dropped held keys (a click while sprinting stopped the sprint).
      if (!camRigModule.orbiting && !editorEnabled && document.pointerLockElement !== mainThread.canvas) {
        requestGamePointerLock(mainThread.canvas);
      }

      if (worldChatVisible) setWorldChatVisibility(false);
      if (overlayVisible) setOverlayVisibility(false);
    },
    mainThread.canvas,
    [isWorldEntered, worldChatVisible, setWorldChatVisibility, overlayVisible, setOverlayVisibility, editorEnabled]
  );

  useEffect(() => {
    // Buzzar: make sure keyboard input goes to the game, not a leftover focused button/input from the UI.
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      document.activeElement.blur();
    }
    // No requestPointerLock() here: a lock taken from code after a menu click left keyboard input dead in
    // Chromium. The "Click to play" prompt asks for a click on the world instead.
  }, [mainThread]);

  if (isPresenting) return null;

  return (
    <div
      ref={worldViewRef}
      className={classNames("WorldView", {
        "WorldView--touch": touchControls,
        // Buzzar: there's no bell above the HUD buttons on Haven's world relay (StatusBar.tsx).
        "WorldView--no-bell": !!activeRelay(),
      })}
    >
      {touchControls && worldChatVisible && (
        // Buzzar: with touch controls, tapping anywhere outside the open chat closes it.
        <div className="WorldView__chat-backdrop" onPointerDown={closeChat} />
      )}
      {isWorldEntered &&
        touchControls &&
        !overlayVisible &&
        !worldChatVisible &&
        !editorEnabled &&
        mainThread.canvas && <TouchControls canvas={mainThread.canvas} />}
      {isWorldEntered &&
        !touchControls &&
        !pointerLockBlocked() &&
        (mouseFreed || (awaitingLock && !padConnected)) &&
        !pointerLocked &&
        !overlayVisible &&
        !worldChatVisible &&
        !editorEnabled && (
          // Buzzar: after Escape the prompt fades in a moment later, so it doesn't flash when the desktop app gets the
          // mouse back on its own.
          <div className={classNames("WorldView__click-to-play", { "WorldView__click-to-play--delayed": !mouseFreed })}>
            <Text color="world" weight="semi-bold">
              Click to play
            </Text>
          </div>
        )}
      {isWorldEntered && !overlayVisible && !worldChatVisible && !editorEnabled && <DragLookHint />}
      {/* Buzzar: alone in a world that ships with the app, nobody sees you idle: nothing to leave for. */}
      {isWorldEntered && !local && <IdleLeave world={world} />}
      <MuteButtonAction activeCall={activeCall} showToast={showToast} />
      <MembersDialogAction />
      <ShortcutDialogAction />
      {isWebXRSupported && <EnterWebXRAction enter={enterXR} />}

      <WorldOnboarding world={world} />
      {!("isBeingCreated" in world) && <WorldUpgradedDialog world={world} />}
      <Stats statsEnabled={statsEnabled} />
      <div className={classNames("WorldView__chat flex", { "WorldView__chat--open": worldChatVisible })}>
        {!("isBeingCreated" in world) && !local && !editorEnabled && (!hudHidden || worldChatVisible) && (
          <WorldChat open={worldChatVisible} room={world} onClose={closeChat} />
        )}
      </div>
      {/* Buzzar (Third Room #398): Share Screen, opened by Alt + S, the call panel or the touch More panel. */}
      {world && !local && canShareScreens() && (
        <ScreenShareDialog
          open={screenShareOpen}
          onOpenChange={setScreenShareOpen}
          world={world}
          showToast={showToast}
        />
      )}
      {world && !editorEnabled && (
        <>
          {!worldChatVisible && !hudHidden && !touchControls && <HotbarControls />}
          <WorldControls
            className={classNames("WorldView__controls", { "WorldView__controls--hidden": hudHidden })}
            session={session}
            world={world}
            activeCall={activeCall}
            showToast={showToast}
            isWebXRSupported={isWebXRSupported}
            enterXR={enterXR}
            nameMode={nameMode}
            setNameMode={setNameMode}
          />
        </>
      )}
      {world && editorEnabled && <EditorView room={world} />}
      {!("isBeingCreated" in world) && (
        <Nametags room={world} show={showNames && !overlayVisible} showBanners={nameMode === "all"} />
      )}

      {!overlayVisible && !editorEnabled && <WorldInteraction session={session} world={world} />}
      {isWorldEntered && <WorldMap room={world} blocked={overlayVisible || worldChatVisible || editorEnabled} />}

      <div className="WorldView__toast-container">
        <div className={classNames("WorldView__toast", { "WorldView__toast--shown": toastShown })}>
          <Text variant="b2" color="world" weight="semi-bold">
            {toastContent}
          </Text>
        </div>
      </div>
    </div>
  );
}
