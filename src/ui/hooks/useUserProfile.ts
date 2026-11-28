import { useCallback, useEffect } from "react";
import { useSetAtom } from "jotai";
import { User, UserEvent } from "matrix-js-sdk";

import { Session, Client } from "../../matrix";
import { getMxIdUsername } from "../utils/matrixUtils";
import { useIsMounted } from "./useIsMounted";
import { userProfileAtom } from "../state/userProfile";

/**
 * Keeps `userProfileAtom` (your display name and picture) up to date: read from your profile at sign-in, then
 * followed as it changes (here or on another device: the SDK updates its User from your member events).
 */
export function useUserProfile(client: Client, session?: Session) {
  const setUserProfile = useSetAtom(userProfileAtom);
  const isMounted = useIsMounted();

  const updateProfile = useCallback(
    (userId: string, displayName?: string, avatarUrl?: string) => {
      setUserProfile({
        userId,
        displayName: displayName || getMxIdUsername(userId),
        avatarUrl,
      });
    },
    [setUserProfile]
  );

  useEffect(() => {
    if (!session) return;
    const { userId } = session;
    updateProfile(userId);
    session.hsApi
      .profile(userId)
      .response()
      .then((data) => {
        if (isMounted()) updateProfile(userId, data.displayname, data.avatar_url);
      })
      .catch(() => {
        // Silence error since not all users have profile routes
      });

    const user = session.client.getUser(userId);
    const onChange = (_event: unknown, changed: User) => updateProfile(userId, changed.displayName, changed.avatarUrl);
    user?.on(UserEvent.DisplayName, onChange);
    user?.on(UserEvent.AvatarUrl, onChange);
    return () => {
      user?.off(UserEvent.DisplayName, onChange);
      user?.off(UserEvent.AvatarUrl, onChange);
      updateProfile("@dummy:server.xyz");
    };
  }, [client, session, updateProfile, isMounted]);
}
