import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { allowedLiveKitService, parseLiveKitService, setLiveKitServiceAsker } from "./livekitService";

const me = { userId: "@me:example.org", ownService: "https://rtc.example.org/jwt/", startedBy: "@them:other.org" };

beforeEach(() => localStorage.clear());
afterEach(() => setLiveKitServiceAsker(undefined));

describe("parseLiveKitService", () => {
  test("only plain https addresses", () => {
    expect(parseLiveKitService("https://rtc.example.org/jwt/")).toBe("https://rtc.example.org/jwt");
    expect(parseLiveKitService("https://rtc.example.org")).toBe("https://rtc.example.org");
    for (const bad of [
      "http://rtc.example.org",
      "javascript:alert(1)",
      "https://a@b.org",
      "https://b.org/?x=1",
      "x",
      1,
    ]) {
      expect(parseLiveKitService(bad)).toBeUndefined();
    }
  });
});

describe("allowedLiveKitService", () => {
  test("our homeserver's own isn't asked about", async () => {
    const ask = vi.fn(async () => false);
    setLiveKitServiceAsker(ask);
    expect(await allowedLiveKitService("https://rtc.example.org/jwt", me)).toBe("https://rtc.example.org/jwt");
    expect(ask).not.toHaveBeenCalled();
  });

  test("another path on our homeserver's host is asked about", async () => {
    const ask = vi.fn(async () => false);
    setLiveKitServiceAsker(ask);
    await expect(allowedLiveKitService("https://rtc.example.org/someone", me)).rejects.toThrow("chose not to");
    expect(ask).toHaveBeenCalledOnce();
  });

  test("another server's is asked about, naming it, and a yes is remembered for that user", async () => {
    const ask = vi.fn(async () => true);
    setLiveKitServiceAsker(ask);
    expect(await allowedLiveKitService("https://rtc.other.org/", me)).toBe("https://rtc.other.org");
    expect(ask).toHaveBeenCalledWith({ host: "rtc.other.org", startedBy: "@them:other.org" });
    await allowedLiveKitService("https://rtc.other.org", me);
    expect(ask).toHaveBeenCalledOnce();
    await allowedLiveKitService("https://rtc.other.org", { ...me, userId: "@else:example.org" });
    expect(ask).toHaveBeenCalledTimes(2);
  });

  test("refused when declined (and asked again), with nobody to ask, or when it isn't https", async () => {
    const ask = vi.fn(async () => false);
    setLiveKitServiceAsker(ask);
    await expect(allowedLiveKitService("https://rtc.other.org", me)).rejects.toThrow("rtc.other.org");
    await expect(allowedLiveKitService("https://rtc.other.org", me)).rejects.toThrow("rtc.other.org");
    expect(ask).toHaveBeenCalledTimes(2);
    setLiveKitServiceAsker(undefined);
    await expect(allowedLiveKitService("https://rtc.other.org", me)).rejects.toThrow("rtc.other.org");
    await expect(allowedLiveKitService("http://rtc.other.org", me)).rejects.toThrow("secure");
  });

  test("without a service of our own, nothing matches it", async () => {
    await expect(allowedLiveKitService("https://rtc.other.org", { ...me, ownService: undefined })).rejects.toThrow();
  });
});
