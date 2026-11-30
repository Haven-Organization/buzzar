import { afterEach, describe, expect, test, vi } from "vitest";

import {
  DeviceLogin,
  discoverOidcIssuer,
  isLoopbackOrigin,
  oidcRedirectUri,
  startDeviceLogin,
  waitForDeviceLogin,
} from "./oidc";

function mockFetch(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = routes[url];
      return {
        ok: body !== undefined,
        status: body !== undefined ? 200 : 404,
        json: async () => body,
      } as Response;
    })
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("discoverOidcIssuer", () => {
  const hs = "https://matrix-client.example.org";

  test("stable auth_metadata (MAS on Matrix 1.15+)", async () => {
    mockFetch({
      [`${hs}/_matrix/client/v1/auth_metadata`]: {
        issuer: "https://account.example.org/",
        authorization_endpoint: "https://account.example.org/authorize",
        account_management_uri: "https://account.example.org/account/",
      },
    });
    expect(await discoverOidcIssuer(`${hs}/`)).toEqual({
      issuer: "https://account.example.org/",
      account: "https://account.example.org/account/",
    });
  });

  test("unstable MSC2965 auth_metadata", async () => {
    mockFetch({
      [`${hs}/_matrix/client/unstable/org.matrix.msc2965/auth_metadata`]: {
        issuer: "https://auth.example.org/",
        authorization_endpoint: "https://auth.example.org/authorize",
      },
    });
    expect(await discoverOidcIssuer(hs)).toEqual({ issuer: "https://auth.example.org/", account: "" });
  });

  test("first MSC2965 auth_issuer", async () => {
    mockFetch({ [`${hs}/_matrix/client/unstable/org.matrix.msc2965/auth_issuer`]: { issuer: "https://old.example/" } });
    expect(await discoverOidcIssuer(hs)).toEqual({ issuer: "https://old.example/", account: "" });
  });

  test("password-only homeserver", async () => {
    mockFetch({});
    expect(await discoverOidcIssuer(hs)).toBeUndefined();
  });
});

describe("redirect and loopback", () => {
  test("redirect URI is the origin with a slash", () => {
    expect(oidcRedirectUri("https://buzzar.example")).toBe("https://buzzar.example/");
  });

  test("loopback origins register as native clients", () => {
    expect(isLoopbackOrigin("http://localhost:3000")).toBe(true);
    expect(isLoopbackOrigin("http://127.0.0.1:8090")).toBe(true);
    expect(isLoopbackOrigin("https://buzzar.haven.software")).toBe(false);
  });
});

describe("device sign-in", () => {
  const issuer = "https://device.example.org/";
  const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body } as Response);
  const platform = { config: {} } as never;

  function mockServer(device: Record<string, unknown>, polls: (Response | Error)[] = []) {
    const requests: { url: string; body: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        requests.push({ url, body: String(init?.body ?? "") });
        if (url.endsWith("openid-configuration")) {
          return answer(200, {
            issuer,
            authorization_endpoint: `${issuer}authorize`,
            token_endpoint: `${issuer}token`,
            registration_endpoint: `${issuer}register`,
            device_authorization_endpoint: `${issuer}device`,
          });
        }
        if (url.endsWith("/register")) return answer(201, { client_id: "client" });
        if (url.endsWith("/device")) return answer(200, device);
        const next = polls.shift();
        if (next instanceof Error) throw next;
        return next ?? answer(400, { error: "access_denied" });
      })
    );
    return requests;
  }

  const login: DeviceLogin = {
    issuer,
    clientId: "client",
    deviceCode: "secret",
    userCode: "ABCD",
    approveUrl: `${issuer}link`,
    codeFilledIn: false,
    expiresAt: Date.now() + 60_000,
    interval: 0.001,
  };

  test("asks for a code, with a registration that has the device grant", async () => {
    const requests = mockServer({
      device_code: "secret",
      user_code: "ABCD",
      verification_uri: `${issuer}link`,
      verification_uri_complete: `${issuer}link?code=ABCD`,
      expires_in: 1200,
      interval: 5,
    });
    const device = await startDeviceLogin(platform, issuer);
    expect(device).toMatchObject({
      clientId: "client",
      userCode: "ABCD",
      approveUrl: `${issuer}link?code=ABCD`,
      codeFilledIn: true,
    });
    const registration = JSON.parse(requests.find((r) => r.url.endsWith("/register"))!.body);
    expect(registration.grant_types).toContain("urn:ietf:params:oauth:grant-type:device_code");
  });

  test("a server that doesn't fill the code in", async () => {
    mockServer({ device_code: "secret", user_code: "ABCD", verification_uri: `${issuer}link` });
    expect(await startDeviceLogin(platform, issuer)).toMatchObject({
      approveUrl: `${issuer}link`,
      codeFilledIn: false,
    });
  });

  test("only opens web pages", async () => {
    mockServer({ device_code: "secret", user_code: "ABCD", verification_uri: "javascript:alert(1)" });
    await expect(startDeviceLogin(platform, issuer)).rejects.toThrow("where to approve");
  });

  test("waits through pending answers and dropped connections", async () => {
    mockServer({}, [
      answer(400, { error: "authorization_pending" }),
      new TypeError("Failed to fetch"),
      answer(200, { access_token: "access", refresh_token: "refresh" }),
    ]);
    const tokens = await waitForDeviceLogin(login, new AbortController().signal);
    expect(tokens).toMatchObject({ accessToken: "access", refreshToken: "refresh" });
  });

  test("stops when refused, expired or cancelled", async () => {
    const signal = new AbortController().signal;
    mockServer({}, [answer(400, { error: "access_denied" })]);
    await expect(waitForDeviceLogin(login, signal)).rejects.toThrow("refused");
    mockServer({}, [answer(400, { error: "expired_token" })]);
    await expect(waitForDeviceLogin(login, signal)).rejects.toThrow("in time");
    const abort = new AbortController();
    abort.abort();
    await expect(waitForDeviceLogin(login, abort.signal)).rejects.toThrow("Cancelled");
  });
});
