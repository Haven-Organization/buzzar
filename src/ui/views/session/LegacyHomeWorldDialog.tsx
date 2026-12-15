/**
 * Buzzar: for someone an earlier Buzzar made a "Home World" room for. The default Home World now ships with Buzzar and
 * isn't a room, so that room isn't needed: offer to leave it, or keep it as an ordinary world (never asked again).
 * One room at a time, newest first.
 */
import { useState } from "react";
import { useAtom, useAtomValue } from "jotai";

import { Dialog } from "../../atoms/dialog/Dialog";
import { Header } from "../../atoms/header/Header";
import { HeaderTitle } from "../../atoms/header/HeaderTitle";
import { Button } from "../../atoms/button/Button";
import { Text } from "../../atoms/text/Text";
import { useMatrix } from "../../hooks/useMatrix";
import { useDisableInput } from "../../hooks/useDisableInput";
import { keepLegacyHomeWorlds } from "../../hooks/useHomeWorld";
import { legacyHomeWorldsAtom } from "../../state/homeWorld";
import { worldAtom } from "../../state/world";

export function LegacyHomeWorldDialog() {
  const { session } = useMatrix(true);
  const [rooms, setRooms] = useAtom(legacyHomeWorldsAtom);
  const { worldId, loading } = useAtomValue(worldAtom);
  const [busy, setBusy] = useState<"leave" | "keep">();
  const [error, setError] = useState<string>();

  // Not while a world is loading (it would cover the loading card), nor about the world you're in.
  const room = loading ? undefined : rooms.find((r) => r.id !== worldId);
  // Pauses the player (and frees the mouse) while it's open.
  useDisableInput(!!room);
  if (!room) return null;

  const done = () => {
    setRooms((list) => list.filter((r) => r.id !== room.id));
    setBusy(undefined);
  };

  const act = async (kind: "leave" | "keep") => {
    setBusy(kind);
    setError(undefined);
    try {
      if (kind === "leave") await room.leave();
      else await keepLegacyHomeWorlds(session, [room.id]);
      done();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(undefined);
    }
  };

  const name = room.name || "Home World";
  const others = room.joinedMemberCount - 1;

  return (
    <Dialog open onOpenChange={() => undefined}>
      <div className="flex flex-column">
        <Header className="shrink-0" left={<HeaderTitle size="lg">Your Home World Has Moved</HeaderTitle>} />
        <div className="flex flex-column gap-md" style={{ padding: "var(--sp-md)" }}>
          <Text variant="b2">
            Buzzar's Home World now comes with Buzzar itself, so it no longer needs a room of its own. It loads faster,
            and you're in it on your own, without a call.
          </Text>
          <Text variant="b2">
            The room Buzzar made for it earlier, <b>{name}</b>, isn't needed any more. You can leave it, or keep it as
            an ordinary world.
          </Text>
          {others > 0 && (
            <Text variant="b3" color="surface-low">
              {others} other {others === 1 ? "person is" : "people are"} in it. If you keep it, you can still meet
              there.
            </Text>
          )}
          {error && (
            <Text variant="b3" color="danger">
              {error}
            </Text>
          )}
          <div className="flex gap-sm justify-end items-center">
            <Button size="sm" fill="none" onClick={() => act("keep")} disabled={!!busy}>
              {busy === "keep" ? "Saving…" : "Keep It"}
            </Button>
            <Button onClick={() => act("leave")} disabled={!!busy}>
              {busy === "leave" ? "Leaving…" : "Leave Room"}
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
