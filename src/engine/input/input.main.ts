import { registerThirdroomGlobalFn } from "../utils/registerThirdroomGlobal";
import { CursorWarpFilter } from "./cursorWarp";
import { pointerLockBlocked, RIGHT_BUTTON } from "./dragLook";
import { setLipSyncDebug } from "../audio/lipsync.main";
import { MainContext } from "../MainThread";
import { defineModule, getModule, registerMessageHandler, Thread } from "../module/module.common";
import { codeToKeyCode } from "./KeyCodes";
import { bindingOf, engineKey } from "./keyBindings";
import { getStats } from "../stats/stats.main";
import { PlayerModule } from "../player/Player.main";
import { InitializeInputStateMessage, InputComponentId, InputMessageType, InputSourceId } from "./input.common";
import { enqueueInputRingBuffer, InputRingBuffer } from "../common/InputRingBuffer";
import { EditorModule } from "../editor/editor.main";
import { startGamepadPolling } from "./gamepad.main";

/** A focused element that takes typing (where pad and touch input must not act). */
function isTextEntry(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable || element.tagName === "TEXTAREA" || element.tagName === "SELECT") return true;
  if (element.tagName !== "INPUT") return false;
  const type = (element as HTMLInputElement).type;
  return !["button", "checkbox", "radio", "range", "color", "submit", "reset", "image", "file"].includes(type);
}

/*********
 * Types *
 ********/

export interface MainInputModule {
  nextStackId: number;
  disableInputStack: number[];
  inputRingBuffer: InputRingBuffer;
}

/******************
 * Initialization *
 *****************/

export const InputModule = defineModule<MainContext, MainInputModule>({
  name: "input",
  create({ inputRingBuffer }, { sendMessage }) {
    sendMessage<InitializeInputStateMessage>(Thread.Game, InputMessageType.InitializeInputState, {
      inputRingBuffer,
    });

    return {
      nextStackId: 0,
      disableInputStack: [],
      inputRingBuffer,
    };
  },
  init(ctx) {
    const editorModule = getModule(ctx, EditorModule);
    const inputModule = getModule(ctx, InputModule);
    const { inputRingBuffer: irb } = inputModule;
    const camRigModule = getModule(ctx, PlayerModule);
    const { canvas } = ctx;

    const lastKeyMap: { [key: string]: boolean } = {};
    // Buzzar (Third Room #382): the key each held physical key was passed to the engine as (rebound keys, see
    // keyBindings.ts), so its release matches even if the bindings change while it's held.
    const sentAs: { [key: string]: string } = {};
    const debugCounts: {
      keyDown: number;
      keyEnqueued: number;
      dropped: { disabled: number; notLocked: number };
      droppedSpikes?: number;
    } = { keyDown: 0, keyEnqueued: 0, dropped: { disabled: 0, notLocked: 0 } };

    registerThirdroomGlobalFn("playerDebug", () =>
      ctx.sendMessage(Thread.Game, { type: "software.haven.debug.player" })
    );

    // Buzzar debug (Third Room #126): `thirdroom.spawnCrowd(20)` stands 20 default avatars in front of you, `(0)` removes them.
    registerThirdroomGlobalFn("spawnCrowd", (count?: number) =>
      ctx.sendMessage(Thread.Game, { type: "software.haven.debug.crowd", count: count ?? 0 })
    );

    // Buzzar debug: `thirdroom.sit(0)` sits on the world's first seat (HAVEN_seat), `thirdroom.sit()` stands up.
    registerThirdroomGlobalFn("sit", (seat?: number) =>
      ctx.sendMessage(Thread.Game, { type: "software.haven.debug.sit", seat: seat ?? -1 })
    );

    // Buzzar debug: `thirdroom.blink(1)` / `(0)` hold every avatar's eyes closed / open; `()` resumes blinking.
    registerThirdroomGlobalFn("blink", (closed?: number) =>
      ctx.sendMessage(Thread.Game, { type: "software.haven.debug.blink", closed: closed ?? -1 })
    );

    // Buzzar debug: `thirdroom.mouth(0.8)` holds every avatar's mouth open ("aa"); `thirdroom.mouth(0.8, "ou")`
    // another shape (aa, ih, ou, ee, oh); `thirdroom.mouth()` returns to lip sync.
    registerThirdroomGlobalFn("mouth", (amount?: number, viseme?: string) =>
      ctx.sendMessage(Thread.Game, {
        type: "software.haven.debug.mouth",
        amount: amount ?? -1,
        viseme: Math.max(0, ["aa", "ih", "ou", "ee", "oh"].indexOf(viseme ?? "aa")),
      })
    );

    // Buzzar debug: `thirdroom.lipsyncDebug()` logs your voice's level, formants and mouth shape; `(false)` stops.
    registerThirdroomGlobalFn("lipsyncDebug", (on?: boolean) => setLipSyncDebug(on ?? true));

    // Buzzar debug: movement/focus tracing. Enable with `?debugMovement=1` in the URL (persists; `=0` turns it
    // off). Logs raw keyboard/focus/pointer-lock events plus input + player state every 2 s to the console and,
    // under `vite dev`, to `.buzzar-debug.log` in the project (see src/vite/debug-log.ts).
    let debugMovement = false;
    try {
      const param = new URLSearchParams(location.search).get("debugMovement");
      if (param === "1") localStorage.setItem("software.haven.debug.movement", "1");
      if (param === "0") localStorage.removeItem("software.haven.debug.movement");
      debugMovement = localStorage.getItem("software.haven.debug.movement") === "1";
    } catch {
      // storage unavailable
    }
    const debugDisposers: (() => void)[] = [];
    if (debugMovement) {
      const buffer: string[] = [];
      const t0 = Date.now();
      const log = (kind: string, data: object) => {
        const line = JSON.stringify({ t: Date.now() - t0, kind, ...data });
        console.info(`[movement-debug] ${line}`);
        buffer.push(line);
      };
      const describe = (target: EventTarget | null) =>
        target instanceof Element
          ? `${target.tagName}${target.id ? "#" + target.id : ""}${
              target.className ? "." + String(target.className).split(" ")[0] : ""
            }`
          : target === window
          ? "window"
          : target === document
          ? "document"
          : String(target);
      const onAny = (event: Event) => {
        const e = event as KeyboardEvent & MouseEvent;
        log(event.type, {
          target: describe(event.target),
          code: e.code,
          repeat: e.repeat,
          button: e.button,
          active: describe(document.activeElement),
          locked: document.pointerLockElement === canvas,
          hasFocus: document.hasFocus(),
        });
      };
      const types = [
        "keydown",
        "keyup",
        "focus",
        "blur",
        "focusin",
        "focusout",
        "mousedown",
        "pointerlockchange",
        "pointerlockerror",
        "visibilitychange",
      ];
      for (const type of types) {
        const target = type.startsWith("pointerlock") || type === "visibilitychange" ? document : window;
        target.addEventListener(type, onAny, true);
        debugDisposers.push(() => target.removeEventListener(type, onAny, true));
      }
      log("start", { url: location.href, userAgent: navigator.userAgent });

      const unregister = registerMessageHandler(ctx, "software.haven.debug.player.result", (_, message: any) =>
        log("player", message.data)
      );
      debugDisposers.push(unregister);

      const timer = window.setInterval(() => {
        log("state", {
          locked: document.pointerLockElement === canvas,
          active: describe(document.activeElement),
          hasFocus: document.hasFocus(),
          visibility: document.visibilityState,
          stack: inputModule.disableInputStack.length,
          heldKeys: Object.keys(lastKeyMap).filter((k) => lastKeyMap[k]),
          counts: debugCounts,
        });
        try {
          const stats = getStats(ctx);
          log("perf", {
            fps: stats.fps,
            frameMs: stats.frameDuration,
            gameMs: stats.gameDuration,
            gameTime: stats.gameTime,
            staleFrames: stats.staleFrames,
            drawCalls: stats.drawCalls,
            triangles: stats.triangles,
            textures: stats.textures,
          });
        } catch {
          // stats not ready yet
        }
        ctx.sendMessage(Thread.Game, { type: "software.haven.debug.player" });
        if (buffer.length) {
          const body = buffer.splice(0).join("\n");
          fetch("/__buzzar/debug-log", { method: "POST", body, keepalive: true }).catch(() => {});
        }
      }, 2000);
      debugDisposers.push(() => window.clearInterval(timer));
    }

    // Buzzar debug helper: `thirdroom.inputState()` in the console.
    registerThirdroomGlobalFn("inputState", () => ({
      disableInputStack: [...inputModule.disableInputStack],
      pointerLocked: document.pointerLockElement === canvas,
      orbiting: camRigModule.orbiting,
      activeElement: document.activeElement?.tagName,
      heldKeys: Object.keys(lastKeyMap).filter((k) => lastKeyMap[k]),
      counts: debugCounts,
    }));

    function enqueue(
      inputSourceId: number,
      componentId: number,
      button: number,
      xAxis: number,
      yAxis: number,
      zAxis: number,
      wAxis: number,
      state: number
    ) {
      // Buzzar: always deliver releases. Dropping a key-up / mouse-up while the pointer wasn't locked (loading,
      // overlay, before the first click) left the game thinking the key was still held — e.g. a phantom "S"
      // cancelling W — until a window blur reset everything. A release can never cause unwanted input.
      const isRelease =
        (inputSourceId === InputSourceId.Keyboard && componentId === InputComponentId.KeyboardButton && button === 0) ||
        (inputSourceId === InputSourceId.Mouse && componentId === InputComponentId.MouseButtons && state === 0);
      if (isRelease) {
        forceEnqueue(inputSourceId, componentId, button, xAxis, yAxis, zAxis, wAxis, state);
        return;
      }

      if (inputModule.disableInputStack.length > 0) {
        if (inputSourceId === InputSourceId.Keyboard) debugCounts.dropped.disabled++;
        return;
      }

      // Buzzar: typing in a text field never reaches the game, even while the mouse is still captured (a dialog
      // that opens over the world takes focus without releasing it; a recovery key with a 5 in it spawned a ball).
      if (inputSourceId === InputSourceId.Keyboard) {
        const focused = document.activeElement as HTMLElement | null;
        if (focused && (focused.tagName === "INPUT" || focused.tagName === "TEXTAREA" || focused.isContentEditable)) {
          debugCounts.dropped.disabled++;
          return;
        }
      }

      const orbiting = camRigModule.orbiting;
      const pointerLocked = document.pointerLockElement !== null;

      // Allow editor specific inputs without pointerLocked
      if (
        editorModule.editorLoaded &&
        ((inputSourceId === InputSourceId.Mouse && componentId === InputComponentId.MouseButtons) ||
          state === codeToKeyCode("KeyF"))
      ) {
        enqueueInputRingBuffer(irb, inputSourceId, componentId, button, xAxis, yAxis, zAxis, wAxis, state);
      }

      // Buzzar: the keyboard works in a world even without pointer lock (browsers only grant a lock right after a
      // click, e.g. not after a portal or a reload), as long as nothing on the page has focus (menus, chat and text
      // fields keep their keys; overlays disable input above). Mouse look still needs the lock.
      const keyboardWithoutLock =
        inputSourceId === InputSourceId.Keyboard &&
        document.hasFocus() &&
        (document.activeElement === document.body || document.activeElement === canvas);
      // Buzzar: where the mouse can't be captured, its buttons work as they are and a right-drag looks (dragLook.ts).
      const mouseWithoutLock =
        inputSourceId === InputSourceId.Mouse &&
        pointerLockBlocked() &&
        (componentId !== InputComponentId.MouseMovement || dragLooking);
      if (!pointerLocked && !orbiting && !keyboardWithoutLock && !mouseWithoutLock) {
        if (inputSourceId === InputSourceId.Keyboard) debugCounts.dropped.notLocked++;
        return;
      }
      if (inputSourceId === InputSourceId.Keyboard) debugCounts.keyEnqueued++;

      if (!enqueueInputRingBuffer(irb, inputSourceId, componentId, button, xAxis, yAxis, zAxis, wAxis, state)) {
        console.warn("input ring buffer full");
      }
    }

    function forceEnqueue(
      inputSourceId: number,
      componentId: number,
      button: number,
      xAxis: number,
      yAxis: number,
      zAxis: number,
      wAxis: number,
      state: number
    ) {
      if (!enqueueInputRingBuffer(irb, inputSourceId, componentId, button, xAxis, yAxis, zAxis, wAxis, state)) {
        console.warn("input ring buffer full");
      }
    }

    function resetAllInputs() {
      for (const code in lastKeyMap) {
        if (!lastKeyMap[code]) continue;
        forceEnqueue(
          InputSourceId.Keyboard,
          InputComponentId.KeyboardButton,
          0,
          0,
          0,
          0,
          0,
          codeToKeyCode(sentAs[code] ?? code)
        );
        lastKeyMap[code] = false;
        delete sentAs[code];
      }
      forceEnqueue(InputSourceId.Mouse, InputComponentId.MouseMovement, 0, 0, 0, 0, 0, 0);
      forceEnqueue(InputSourceId.Mouse, InputComponentId.MouseButtons, 0, 0, 0, 0, 0, 0);
      forceEnqueue(InputSourceId.Mouse, InputComponentId.MouseScroll, 0, 0, 0, 0, 0, 0);
    }

    let dragLooking = false;

    function onMouseDown({ button, buttons }: MouseEvent) {
      if (pointerLockBlocked() && !camRigModule.orbiting) {
        if (button === 2) dragLooking = true;
        buttons &= ~RIGHT_BUTTON;
      }
      enqueue(InputSourceId.Mouse, InputComponentId.MouseButtons, 0, 0, 0, 0, 0, buttons);
    }

    /** The right button may be let go anywhere. */
    function onWindowMouseUp({ button }: MouseEvent) {
      if (button === 2) dragLooking = false;
    }

    function onMouseUp({ buttons }: MouseEvent) {
      if (pointerLockBlocked() && !camRigModule.orbiting) buttons &= ~RIGHT_BUTTON;
      enqueue(InputSourceId.Mouse, InputComponentId.MouseButtons, 0, 0, 0, 0, 0, buttons);
    }

    function onKeyDown({ code, ctrlKey, altKey, metaKey }: KeyboardEvent) {
      debugCounts.keyDown++;
      // Buzzar: a key pressed with Ctrl or Alt is a separate input from the key alone (keyBindings.ts): it reaches
      // the game only if a game action is bound to that combination, so browser/OS shortcuts (Ctrl+Shift+B, Ctrl+T,
      // Alt+Tab…) and interface shortcuts (Alt+S…) don't also fire game actions (Ctrl+Shift+B was switching fly mode
      // on). Meta is the system's. Releases are still always delivered (onKeyUp), so nothing can get stuck held.
      if (metaKey) return;
      const binding = bindingOf({ code, ctrlKey, altKey });
      if (!binding) return;
      if (lastKeyMap[code]) return;
      lastKeyMap[code] = true;

      const sent = engineKey(binding);
      if (sent === null) {
        delete sentAs[code];
        return;
      }
      sentAs[code] = sent;
      enqueue(InputSourceId.Keyboard, InputComponentId.KeyboardButton, 1, 0, 0, 0, 0, codeToKeyCode(sent));
    }

    function onKeyUp({ code }: KeyboardEvent) {
      lastKeyMap[code] = false;
      const sent = sentAs[code] ?? engineKey(code);
      delete sentAs[code];
      if (sent === null) return;
      enqueue(InputSourceId.Keyboard, InputComponentId.KeyboardButton, 0, 0, 0, 0, 0, codeToKeyCode(sent));
    }

    // Buzzar: the browser's own cursor jumps while a button is held (cursorWarp.ts). A move's pointer event comes
    // right before its mouse event, and knows the movements it was merged from.
    const warpFilter = new CursorWarpFilter();
    let warp = { x: 0, y: 0 };

    function onPointerMove(event: PointerEvent) {
      warp = { x: 0, y: 0 };
      if (event.pointerType !== "mouse" || document.pointerLockElement !== canvas) return;
      const merged = event.getCoalescedEvents?.() ?? [];
      const found = warpFilter.correction(
        merged.length > 0 ? merged : [event],
        event.buttons !== 0,
        window.innerWidth,
        window.innerHeight,
        event.timeStamp
      );
      warp = found;
      if (found.jumps) debugCounts.droppedSpikes = (debugCounts.droppedSpikes ?? 0) + found.jumps;
    }

    function onMouseMove({ movementX, movementY, clientX, clientY }: MouseEvent) {
      const x = movementX + warp.x;
      const y = movementY + warp.y;
      warp = { x: 0, y: 0 };
      enqueue(InputSourceId.Mouse, InputComponentId.MouseMovement, 0, x, y, clientX, clientY, 0);
    }

    function onWheel({ deltaX, deltaY }: WheelEvent) {
      enqueue(InputSourceId.Mouse, InputComponentId.MouseScroll, 0, deltaX, deltaY, 0, 0, 0);
    }

    function onBlur() {
      dragLooking = false;
      resetAllInputs();
    }

    function onMouseLeave() {
      // Dragging to look carries on past the edge (and over the HUD) with keys held.
      if (dragLooking) return;
      resetAllInputs();
    }

    let wasLocked = document.pointerLockElement === canvas;

    function onPointerLockChange() {
      const locked = document.pointerLockElement === canvas;
      const gained = locked && !wasLocked;
      wasLocked = locked;
      if (!locked) {
        resetAllInputs();
      } else if (gained) {
        // Buzzar: on gaining the pointer, start from a clean slate: release every key the game might think is held
        // (anything stuck from before — a dropped key-up, or a key-up that never reached the page because of
        // Alt-Tab or a navigation). Keys physically held now just need pressing again.
        for (const code in lastKeyMap) {
          lastKeyMap[code] = false;
          forceEnqueue(
            InputSourceId.Keyboard,
            InputComponentId.KeyboardButton,
            0,
            0,
            0,
            0,
            0,
            codeToKeyCode(sentAs[code] ?? code)
          );
          delete sentAs[code];
        }
        forceEnqueue(InputSourceId.Mouse, InputComponentId.MouseButtons, 0, 0, 0, 0, 0, 0);
      }
    }

    // Buzzar: no context menu while playing (pointer locked). A right-click is a game input; a menu would steal
    // focus and release held keys (e.g. stop a sprint). The desktop app's own menu is skipped too.
    function onContextMenu(e: MouseEvent) {
      if (document.pointerLockElement === canvas || pointerLockBlocked()) e.preventDefault();
    }

    canvas.addEventListener("contextmenu", onContextMenu);
    canvas.addEventListener("mousedown", onMouseDown);
    canvas.addEventListener("mouseup", onMouseUp);
    canvas.addEventListener("mouseleave", onMouseLeave);
    canvas.addEventListener("wheel", onWheel);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onWindowMouseUp);
    window.addEventListener("blur", onBlur);

    document.addEventListener("pointerlockchange", onPointerLockChange);

    // Buzzar: gamepads and the touch controls (gamepad.main.ts). They drive the game only while no menu or dialog is
    // open and nothing is being typed; releases always get through. A focused button doesn't count: the touch controls
    // stopped working after tapping the HUD's fullscreen button, which kept focus. A gamepad also needs this window to
    // have focus (it may be meant for another), but the touch controls don't: they're touched on this page, whose
    // frame in another app (a widget) can lose focus with nothing to take it back, as they never take it.
    const stopGamepads = startGamepadPolling(
      forceEnqueue,
      (touch) =>
        inputModule.disableInputStack.length === 0 &&
        !camRigModule.orbiting &&
        (touch || document.hasFocus()) &&
        !isTextEntry(document.activeElement)
    );

    if (debugMovement) {
      console.info("[movement-debug] input listeners attached");
    }

    return () => {
      stopGamepads();
      if (debugMovement) {
        // A dispose without a fresh init would leave the page deaf to the keyboard; make that visible.
        fetch("/__buzzar/debug-log", {
          method: "POST",
          body: JSON.stringify({ t: Date.now(), kind: "input-module-disposed" }),
          keepalive: true,
        }).catch(() => {});
      }
      for (const dispose of debugDisposers) dispose();
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("mousedown", onMouseDown);
      canvas.removeEventListener("mouseup", onMouseUp);
      canvas.removeEventListener("mouseleave", onMouseLeave);
      canvas.removeEventListener("wheel", onWheel);

      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onWindowMouseUp);
      window.removeEventListener("blur", onBlur);

      document.removeEventListener("pointerlockchange", onPointerLockChange);
    };
  },
});
