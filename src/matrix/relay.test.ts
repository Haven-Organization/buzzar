import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  connectRelay,
  onRelayDownload,
  RELAY_API,
  RELAY_BASE,
  RelayConnection,
  RelayDownloadProgress,
  RelayHomeserver,
  RelayRefused,
} from "./relay";

const ME = "@me:example.org";
const WORLD = "!world:example.org";
const CALL_MEMBER = "org.matrix.msc3401.call.member";

function makeRelay(answers: Record<string, unknown> = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const connection = {
    onUpdate: (_update: unknown) => undefined,
    call: vi.fn(async (action: string, params: Record<string, unknown> = {}) => {
      calls.push([action, params]);
      const answer = answers[action];
      if (answer instanceof Error) throw answer;
      return answer ?? {};
    }),
  };
  const relay = new RelayHomeserver(connection as unknown as RelayConnection, {
    user_id: ME,
    device_id: "DEV",
    delayed_events: true,
    rooms: [
      {
        room_id: WORLD,
        membership: "join",
        kind: "world",
        state: [{ type: "m.room.name", state_key: "", content: { name: "World" } }],
      },
    ],
    account_data: [{ type: "software.haven.world.items", content: { items: [] } }],
    ignored: ["@bad:example.org"],
  });
  const request = async (method: string, path: string, body?: unknown) => {
    const res = await relay.fetch(`${RELAY_BASE}${path}`, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { relay, connection, calls, request, push: (update: unknown) => connection.onUpdate(update) };
}

const room = `/_matrix/client/v3/rooms/${encodeURIComponent(WORLD)}`;

describe("relay homeserver", () => {
  test("passes on Haven's download progress, and drops malformed reports", () => {
    const { push } = makeRelay();
    const heard: RelayDownloadProgress[] = [];
    const stop = onRelayDownload((progress) => heard.push(progress));
    push({ kind: "download", mxc: "mxc://example.org/scene", loaded: 1000, total: 4000 });
    push({ kind: "download", mxc: "mxc://example.org/scene", loaded: 2000 });
    push({ kind: "download", mxc: 5, loaded: 1 });
    stop();
    push({ kind: "download", mxc: "mxc://example.org/scene", loaded: 4000, total: 4000 });
    expect(heard).toEqual([
      { mxc: "mxc://example.org/scene", loaded: 1000, total: 4000 },
      { mxc: "mxc://example.org/scene", loaded: 2000, total: 0 },
    ]);
  });

  test("first sync has the worlds and settings; later ones wait for updates", async () => {
    const { request, push } = makeRelay();
    const first = (await request("GET", "/_matrix/client/v3/sync?timeout=0")).body;
    expect(Object.keys(first.rooms.join)).toEqual([WORLD]);
    expect(first.rooms.join[WORLD].state.events[0].content).toEqual({ name: "World" });
    expect(first.account_data.events.map((e: { type: string }) => e.type)).toEqual([
      "software.haven.world.items",
      "m.ignored_user_list",
    ]);
    const second = request("GET", "/_matrix/client/v3/sync?timeout=30000");
    push({ kind: "state", room_id: "!other:example.org", event: { type: "m.room.name", state_key: "", content: {} } });
    push({ kind: "timeline", room_id: WORLD, event: { type: "m.room.message", content: { body: "hi" } } });
    const { rooms } = (await second).body;
    expect(Object.keys(rooms.join)).toEqual([WORLD]);
    expect(rooms.join[WORLD].timeline.events).toHaveLength(1);
  });

  test("a world that's gone arrives as left", async () => {
    const { request, push } = makeRelay();
    await request("GET", "/_matrix/client/v3/sync?timeout=0");
    push({ kind: "gone", room_id: WORLD });
    const { rooms } = (await request("GET", "/_matrix/client/v3/sync?timeout=0")).body;
    expect(Object.keys(rooms.leave)).toEqual([WORLD]);
    expect((await request("GET", "/_matrix/client/v3/joined_rooms")).body.joined_rooms).toEqual([]);
  });

  test("entering a world brings its members and chat", async () => {
    const member = { type: "m.room.member", state_key: ME, content: { membership: "join" } };
    const { relay, request } = makeRelay({
      "world.enter": { state: [member], timeline: [{ type: "m.room.message", content: {} }], prev_batch: "p" },
    });
    await request("GET", "/_matrix/client/v3/sync?timeout=0");
    await relay.enterWorld(WORLD);
    const join = (await request("GET", "/_matrix/client/v3/sync?timeout=0")).body.rooms.join[WORLD];
    expect(join.state.events).toEqual([member]);
    expect(join.timeline).toMatchObject({ limited: true, prev_batch: "p" });
    expect((await request("GET", `${room}/state/m.room.member/${encodeURIComponent(ME)}`)).body).toEqual(
      member.content
    );
  });

  test("requests become named actions", async () => {
    const { request, calls } = makeRelay();
    await request("PUT", `${room}/send/m.room.message/txn1`, { msgtype: "m.text", body: "hi" });
    await request("POST", `${room}/kick`, { user_id: "@x:y", reason: "r" });
    await request("PUT", `${room}/state/m.room.name/`, { name: "N" });
    await request("POST", `/_matrix/client/v3/join/${encodeURIComponent("#w:example.org")}?server_name=a.org`, {});
    await request("PUT", `/_matrix/client/v3/user/x/account_data/software.haven.world.items`, { items: [1] });
    await request("POST", `/_matrix/client/v3/createRoom`, {
      name: "W",
      preset: "public_chat",
      creation_content: { type: "org.matrix.msc3815.world" },
      initial_state: [{ type: "org.matrix.msc3815.world", state_key: "", content: {} }],
    });
    expect(calls).toEqual([
      ["chat.send", { room_id: WORLD, txn_id: "txn1", content: { msgtype: "m.text", body: "hi" } }],
      ["world.kick", { room_id: WORLD, user_id: "@x:y", reason: "r" }],
      ["world.set_state", { room_id: WORLD, type: "m.room.name", state_key: "", content: { name: "N" } }],
      ["world.join", { room: "#w:example.org", via: ["a.org"] }],
      ["account.set", { type: "software.haven.world.items", content: { items: [1] } }],
      [
        "world.create",
        {
          name: "W",
          topic: undefined,
          alias: undefined,
          is_public: true,
          initial_state: [{ type: "org.matrix.msc3815.world", content: {} }],
          power_levels: undefined,
        },
      ],
    ]);
  });

  test("call memberships: this device's LiveKit one, also delayed, and no other", async () => {
    const { request, calls } = makeRelay();
    const key = encodeURIComponent(`_${ME}_DEV_software.haven.worldmain`);
    const content = { application: "software.haven.world" };
    await request("PUT", `${room}/state/${CALL_MEMBER}/${key}`, content);
    await request("PUT", `${room}/state/${CALL_MEMBER}/${key}?org.matrix.msc4140.delay=8000`, {});
    const delayed = `/_matrix/client/unstable/org.matrix.msc4140/rooms/${encodeURIComponent(WORLD)}/delayed_event`;
    const body = { delay_ms: 9000, content: {}, state_key: decodeURIComponent(key) };
    await request("PUT", `${delayed}/${CALL_MEMBER}/txn`, body);
    expect((await request("PUT", `${delayed}/m.room.name/txn`, body)).status).toBe(403);
    await request("POST", `/_matrix/client/unstable/org.matrix.msc4140/delayed_events/d1/restart`);
    expect(calls).toEqual([
      ["call.membership", { room_id: WORLD, instance: "main", content }],
      ["call.membership", { room_id: WORLD, instance: "main", content: {}, delay: 8000 }],
      ["call.membership", { room_id: WORLD, instance: "main", content: {}, delay: 9000 }],
      ["call.delayed", { delay_id: "d1", action: "restart" }],
    ]);
    expect((await request("PUT", `${room}/state/${CALL_MEMBER}/${encodeURIComponent(ME)}`, {})).status).toBe(403);
  });

  test("says delayed events are allowed, or vanishing would leave us in the call", async () => {
    const { request } = makeRelay();
    const { capabilities } = (await request("GET", "/_matrix/client/v3/capabilities")).body;
    expect(capabilities["org.matrix.msc4140.delayed_events"]).toEqual({ max_delay_ms: 86400000, max_scheduled: 100 });
  });

  test("blocking is said person by person", async () => {
    const { request, calls } = makeRelay();
    await request("PUT", `/_matrix/client/v3/user/x/account_data/m.ignored_user_list`, {
      ignored_users: { "@new:example.org": {} },
    });
    expect(calls).toEqual([
      ["block.set", { user_id: "@new:example.org", blocked: true }],
      ["block.set", { user_id: "@bad:example.org", blocked: false }],
    ]);
  });

  test("anything else is refused here", async () => {
    const { request, calls } = makeRelay();
    for (const [method, path] of [
      ["POST", "/_matrix/client/v3/user/x/openid/request_token"],
      ["GET", "/_matrix/client/v3/devices"],
      ["POST", "/_matrix/client/v3/keys/query"],
      ["PUT", "/_matrix/client/v3/sendToDevice/m.call.invite/1"],
      ["PUT", `${room}/send/m.room.encrypted/1`],
      ["PUT", "/_matrix/client/v3/profile/x/displayname"],
      ["POST", "/_matrix/client/v3/account/password"],
    ]) {
      expect([403, 404]).toContain((await request(method, path, {})).status);
    }
    expect((await request("POST", "/_matrix/client/v3/createRoom", { is_direct: true })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("a refusal from Haven is an error from the server", async () => {
    const { request } = makeRelay({ "world.leave": new RelayRefused("M_FORBIDDEN", "You said no", 403) });
    expect(await request("POST", `${room}/leave`)).toEqual({
      status: 403,
      body: { errcode: "M_FORBIDDEN", error: "You said no" },
    });
  });

  test("media by the address Buzzar uses, and no other", async () => {
    const { relay, calls } = makeRelay({ "media.thumbnail": { data: new ArrayBuffer(1), type: "image/png" } });
    await relay.media(`${RELAY_BASE}/_matrix/media/r0/thumbnail/example.org/abc?width=10&height=20&method=crop`);
    expect(calls).toEqual([
      ["media.thumbnail", { mxc: "mxc://example.org/abc", width: "10", height: "20", method: "crop" }],
    ]);
    expect(await relay.media("https://example.org/_matrix/media/r0/download/example.org/abc")).toBeUndefined();
    expect(await relay.media(`${RELAY_BASE}/_matrix/client/v3/sync`)).toBeUndefined();
  });
});

describe("connectRelay", () => {
  let listeners: ((event: unknown) => void)[];
  let parent: { postMessage: ReturnType<typeof vi.fn> };
  let win: Window;
  const send = (data: unknown, source: unknown = parent, ports: unknown[] = []) =>
    [...listeners].forEach((listener) => listener({ data, source, ports }));

  beforeEach(() => {
    vi.useFakeTimers();
    listeners = [];
    parent = { postMessage: vi.fn() };
    win = {
      parent,
      document: { readyState: "complete" },
      addEventListener: (_: string, listener: (event: unknown) => void) => listeners.push(listener),
      removeEventListener: () => (listeners = []),
    } as unknown as Window;
    return () => vi.useRealTimers();
  });

  test("a host without one, like Element, is given up on", async () => {
    const connection = connectRelay(win);
    expect(parent.postMessage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(600);
    expect(parent.postMessage).toHaveBeenCalledWith({ api: RELAY_API, type: "hello", version: 1 }, "*");
    vi.advanceTimersByTime(3000);
    expect(await connection).toBeUndefined();
  });

  test("waits while the user is asked, and takes only the parent's answer", async () => {
    const connection = connectRelay(win);
    vi.advanceTimersByTime(600);
    send({ api: RELAY_API, type: "asking" });
    vi.advanceTimersByTime(60_000);
    send({ api: RELAY_API, type: "connected" }, {}, [{}]);
    send({ api: RELAY_API, type: "connected" }, parent, [{ postMessage: vi.fn() }]);
    expect(await connection).toBeInstanceOf(RelayConnection);
  });

  test("refused", async () => {
    const connection = connectRelay(win);
    send({ api: RELAY_API, type: "refused" });
    expect(await connection).toBeUndefined();
  });

  test("not in a frame", async () => {
    const top = { parent: undefined as unknown } as { parent: unknown };
    top.parent = top;
    expect(await connectRelay(top as Window)).toBeUndefined();
  });
});
