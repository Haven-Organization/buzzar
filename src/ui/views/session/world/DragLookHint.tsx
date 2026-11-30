/** Buzzar: how to look around where the mouse can't be captured (engine/input/dragLook.ts), for a little while. */
import { useEffect, useState } from "react";

import { onPointerLockBlocked, pointerLockBlocked } from "../../../../engine/input/dragLook";
import { Text } from "../../../atoms/text/Text";

const SHOWN_MS = 12_000;

export function DragLookHint() {
  const [blocked, setBlocked] = useState(pointerLockBlocked);
  const [over, setOver] = useState(false);

  useEffect(() => onPointerLockBlocked(() => setBlocked(true)), []);
  useEffect(() => {
    if (!blocked) return;
    const timer = setTimeout(() => setOver(true), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [blocked]);

  if (!blocked || over) return null;
  return (
    <div className="WorldView__click-to-play WorldView__drag-look">
      <Text color="world" weight="semi-bold">
        Hold the right mouse button to look around
      </Text>
      <a href={window.location.origin + window.location.pathname} target="_blank" rel="noopener noreferrer">
        <Text color="world" variant="b2" type="span">
          For full mouse aiming, open Buzzar in a tab
        </Text>
      </a>
    </div>
  );
}
