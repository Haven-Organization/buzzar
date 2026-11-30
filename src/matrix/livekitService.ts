/**
 * Buzzar: whom we show who we are when joining a world's LiveKit call. The LiveKit token service of a call is named by
 * the player who has been in it longest, so it can be anyone's. It gets a Matrix OpenID token, which anyone holding it
 * can show to other services that accept one (widgets, integrations) as if they were us, until it runs out. So only our
 * own homeserver's service gets one without asking.
 */

const APPROVED_KEY = "buzzar.liveKitServices";

/** A service address as it's compared and used: https, no sign-in, query or fragment in it, or undefined. */
export function parseLiveKitService(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try {
    const { protocol, origin, pathname, username, password, search, hash } = new URL(url);
    if (protocol !== "https:" || username || password || search || hash) return undefined;
    return (origin + pathname).replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

export interface LiveKitServiceQuestion {
  /** Where it is (its host). */
  host: string;
  /** The player whose call it is. */
  startedBy: string;
}

/** Asks the player whether to use another server's service (set by the UI). */
export type LiveKitServiceAsker = (question: LiveKitServiceQuestion) => Promise<boolean>;

let asker: LiveKitServiceAsker | undefined;

export function setLiveKitServiceAsker(value: LiveKitServiceAsker | undefined) {
  asker = value;
}

function readApproved(): Record<string, string[]> {
  try {
    const stored = JSON.parse(localStorage.getItem(APPROVED_KEY) ?? "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
  } catch {
    return {};
  }
}

function isApproved(userId: string, service: string) {
  const services = Object.entries(readApproved()).find(([user]) => user === userId)?.[1];
  return Array.isArray(services) && services.includes(service);
}

function remember(userId: string, service: string) {
  try {
    const approved = readApproved();
    const services = Array.isArray(approved[userId]) ? approved[userId] : [];
    localStorage.setItem(APPROVED_KEY, JSON.stringify({ ...approved, [userId]: [...services, service] }));
  } catch {
    // Asked again next time.
  }
}

/**
 * The service to use for a call that names `service`, as `parseLiveKitService` gives it. Throws when it isn't one
 * we'd send a token to, or the player declined (or there's nobody to ask).
 */
export async function allowedLiveKitService(
  service: string,
  context: { userId: string; ownService?: string; startedBy: string }
): Promise<string> {
  const address = parseLiveKitService(service);
  if (!address) throw new Error("This call's LiveKit service isn't a secure web address.");
  if (address === parseLiveKitService(context.ownService)) return address;
  if (isApproved(context.userId, address)) return address;
  const host = new URL(address).host;
  if (!(await asker?.({ host, startedBy: context.startedBy }))) {
    throw new Error(`This call is on ${host}, which you chose not to use.`);
  }
  remember(context.userId, address);
  return address;
}
