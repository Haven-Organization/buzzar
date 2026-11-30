/**
 * Buzzar: signing in as a widget (ui/utils/widget.ts). The homeserver's sign-in page won't load in a frame, so it opens
 * in a tab of its own, where the user approves; Buzzar carries on by itself once they have.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  DeviceLogin,
  DeviceLoginMethod,
  QueryLoginResult,
  startDeviceLogin,
  waitForDeviceLogin,
} from "../../../matrix";
import { Button } from "../../atoms/button/Button";
import { Dots } from "../../atoms/loading/Dots";
import { Text } from "../../atoms/text/Text";
import { useMatrix } from "../../hooks/useMatrix";

interface Props {
  homeserver: string;
  oidc: NonNullable<QueryLoginResult["oidc"]>;
  userId?: string;
}

/** How long before a code runs out it's replaced rather than offered. */
const MIN_LEFT_MS = 60_000;

export function DeviceSignIn({ homeserver, oidc, userId }: Props) {
  const { platform, login } = useMatrix();
  // Asked for before the click, so the click itself can open the page: popup blockers refuse a window any later, and
  // the Haven desktop app hands its address straight to the browser.
  const [device, setDevice] = useState<DeviceLogin>();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string>();
  const controller = useRef<AbortController>();

  const prepare = useCallback(async () => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setWaiting(false);
    setDevice(undefined);
    try {
      const next = await startDeviceLogin(platform, oidc.issuer);
      if (!abort.signal.aborted) setDevice(next);
    } catch (e) {
      if (!abort.signal.aborted) setError(messageOf(e));
    }
  }, [platform, oidc.issuer]);

  useEffect(() => {
    prepare();
    return () => controller.current?.abort();
  }, [prepare]);

  // A code left unused for long enough is replaced, so the button never offers one that's about to run out.
  useEffect(() => {
    if (!device || waiting) return;
    const timer = setTimeout(prepare, Math.max(0, device.expiresAt - Date.now() - MIN_LEFT_MS));
    return () => clearTimeout(timer);
  }, [device, waiting, prepare]);

  const start = async () => {
    const abort = controller.current;
    if (!device || !abort) return;
    // Before the new tab takes focus, without which the clipboard can't be written.
    if (!device.codeFilledIn) copy(device.userCode);
    window.open(device.approveUrl, "_blank", "noopener");
    setError(undefined);
    setWaiting(true);
    try {
      const tokens = await waitForDeviceLogin(device, abort.signal);
      const method = await DeviceLoginMethod.fromTokens(
        homeserver,
        tokens,
        { issuer: device.issuer, clientId: device.clientId, accountManagementUrl: oidc.account || undefined },
        userId
      );
      await login(method);
    } catch (e) {
      if (abort.signal.aborted) return;
      setError(messageOf(e));
      prepare();
    }
  };

  if (device && waiting) {
    return (
      <>
        <div className="flex items-center gap-sm">
          <Dots />
          <Text>Waiting for you to approve</Text>
        </div>
        <Text variant="b2" color="surface-low">
          {device.codeFilledIn
            ? "Approve Buzzar in the tab that opened. It should show this code:"
            : "Enter this code in the tab that opened, and approve Buzzar:"}
        </Text>
        <div className="flex items-center gap-md">
          <Text className="DeviceSignIn__code" variant="h2" weight="bold">
            {device.userCode}
          </Text>
          <Button size="sm" fill="outline" type="button" onClick={() => copy(device.userCode)}>
            Copy
          </Button>
        </div>
        <a href={device.approveUrl} target="_blank" rel="noopener noreferrer">
          <Text variant="b2" type="span">
            Open the approval page again
          </Text>
        </a>
      </>
    );
  }

  return (
    <>
      {error && (
        <Text color="danger" variant="b2">
          {error}
        </Text>
      )}
      <Text variant="b2" color="surface-low">
        {`Approve Buzzar${userId ? ` for ${userId}` : ""} on ${new URL(oidc.issuer).host}. You only do this once.`}
      </Text>
      <Button size="lg" variant="primary" type="button" onClick={device ? start : prepare} disabled={!device && !error}>
        {device ? (
          device.codeFilledIn ? (
            "Sign in to Buzzar"
          ) : (
            "Copy Code and Sign In"
          )
        ) : error ? (
          "Try again"
        ) : (
          <Dots color="on-primary" />
        )}
      </Button>
    </>
  );
}

function copy(text: string) {
  // Hosts may not allow it; the code is on screen either way.
  navigator.clipboard?.writeText(text).catch(() => undefined);
}

function messageOf(e: unknown) {
  return e instanceof Error ? e.message : "Couldn't reach the homeserver's sign-in service.";
}
