/**
 * Buzzar: Settings → Worlds: your Home World (Buzzar's own, which ships with the app, or a world you chose) and
 * whether Buzzar takes you there when it starts.
 */
import { useState } from "react";
import { useAtom } from "jotai";

import { HOME_WORLD_ID } from "../../../../matrix";
import { Switch } from "../../../atoms/button/Switch";
import { Button } from "../../../atoms/button/Button";
import { Label } from "../../../atoms/text/Label";
import { Text } from "../../../atoms/text/Text";
import { SettingTile } from "../../components/setting-tile/SettingTile";
import { useMatrix } from "../../../hooks/useMatrix";
import { setBundledHomeWorld } from "../../../hooks/useHomeWorld";
import { enterHomeOnStartupAtom, homeWorldAtom } from "../../../state/homeWorld";

export function HomeWorldSettings() {
  const { session } = useMatrix(true);
  const [enterOnStartup, setEnterOnStartup] = useAtom(enterHomeOnStartupAtom);
  const [home, setHome] = useAtom(homeWorldAtom);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const switchToBuzzarHome = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await setBundledHomeWorld(session);
      setHome({ status: "ready", roomId: HOME_WORLD_ID, bundled: true });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <SettingTile className="grow basis-0" label={<Label>Home World</Label>}>
        {home.status === "checking" ? (
          <Text variant="b3" color="surface-low">
            Checking…
          </Text>
        ) : home.bundled ? (
          <Text variant="b3">
            Buzzar's own Home World. It comes with Buzzar, and you're in it on your own. To use another world, choose
            Set as Home World from its menu in Worlds.
          </Text>
        ) : (
          <div className="flex flex-column gap-xs items-start">
            <Text variant="b3">
              {session.rooms.get(home.roomId)?.name || "A world you chose"}. To use another world, choose Set as Home
              World from its menu in Worlds.
            </Text>
            <Button size="sm" fill="outline" onClick={switchToBuzzarHome} disabled={saving}>
              {saving ? "Saving…" : "Use Buzzar's Home World"}
            </Button>
          </div>
        )}
        {error && (
          <Text variant="b3" color="danger">
            {error}
          </Text>
        )}
      </SettingTile>
      <SettingTile className="grow basis-0" label={<Label>Enter Home World When Buzzar Starts</Label>}>
        <Switch checked={enterOnStartup} onCheckedChange={setEnterOnStartup} />
        <Text variant="b3" color="surface-low">
          Off: Buzzar opens on your Home World's page instead, without going in.
        </Text>
      </SettingTile>
    </>
  );
}
