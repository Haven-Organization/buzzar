/**
 * Buzzar in Haven without a sign-in: Haven does a fixed list of things for us as its user (its "world relay"), so there's
 * no access token here, no keys, and no rooms but worlds. Elsewhere Buzzar has its own session and none of this runs.
 *
 * - `connectRelay` says hello to the page we're framed in and waits for it to hand over a MessagePort.
 * - `RelayHomeserver` stands in for a homeserver: matrix-js-sdk and the rest of Buzzar make their usual requests to
 *   `RELAY_BASE`, which `fetch` turns into the relay's named actions (never paths), and answers `/sync` from what Haven
 *   passes on. Requests the relay has no action for are refused here, as Haven would.
 */

export const RELAY_API = "software.haven.world_relay";
export const RELAY_VERSION = 1;
/** Not a real address: every request to it is answered here (or by the service worker, for media). */
export const RELAY_BASE = "https://world-relay.invalid";

const HELLO_TIMEOUT_MS = 2500;
const HELLO_DELAY_MS = 500;
const CALL_MEMBER = "org.matrix.msc3401.call.member";
const WORLD = "org.matrix.msc3815.world";
const AVATAR_KEY = "software.haven.world.avatar";
const RTC_APPLICATION = "software.haven.world";

type Content = Record<string, any>;

interface RawEvent {
  type: string;
  state_key?: string;
  content: Content;
  sender?: string;
  event_id?: string;
}

interface RelayRoom {
  room_id: string;
  membership: "join" | "invite";
  kind: "world" | "space";
  state: RawEvent[];
}

export interface RelaySession {
  user_id: string;
  device_id: string;
  display_name?: string;
  avatar_url?: string;
  delayed_events: boolean;
  /** What the server says it allows of them, if it does. */
  delayed_events_capability?: { max_delay_ms?: number; max_scheduled?: number };
  rooms: RelayRoom[];
  account_data: { type: string; content: Content }[];
  ignored: string[];
}

export class RelayRefused extends Error {
  constructor(readonly errcode: string, message: string, readonly status: number) {
    super(message);
  }
}

/** The connection to Haven: named actions out, updates in. */
export class RelayConnection {
  onUpdate: (update: Content) => void = () => undefined;
  private nextId = 0;
  private waiting = new Map<number, { resolve(result: any): void; reject(error: Error): void }>();

  constructor(private port: MessagePort) {
    port.onmessage = ({ data }) => {
      if (data?.update) return this.onUpdate(data.update);
      const request = this.waiting.get(data?.id);
      if (!request) return;
      this.waiting.delete(data.id);
      if (data.error) {
        const { errcode, error, status } = data.error;
        request.reject(new RelayRefused(errcode ?? "M_UNKNOWN", error ?? "Request failed", status ?? 500));
      } else request.resolve(data.result);
    };
  }

  call<T = any>(action: string, params: Content = {}, transfer: Transferable[] = []): Promise<T> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.port.postMessage({ id, action, params }, transfer);
    });
  }
}

/** Asks the page we're framed in for its relay. Undefined when it has none, or the user said no. */
export function connectRelay(win: Window = window): Promise<RelayConnection | undefined> {
  if (win.parent === win) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (connection: RelayConnection | undefined) => {
      clearTimeout(timer);
      win.removeEventListener("message", onMessage);
      resolve(connection);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== win.parent || event.data?.api !== RELAY_API) return;
      if (event.data.type === "asking") {
        // The user is being asked: wait as long as that takes.
        clearTimeout(timer);
        timer = undefined;
      } else if (event.data.type === "connected" && event.ports[0]) {
        finish(new RelayConnection(event.ports[0]));
      } else if (event.data.type === "refused") finish(undefined);
    };
    win.addEventListener("message", onMessage);
    // Haven ends the connection when something loads in the frame, so it's made once this page has: and a moment
    // later, as word of that gets to Haven another way. Nothing private is in it, and desktop apps' own origins can't
    // all be named as a target.
    const hello = () =>
      setTimeout(() => {
        timer = setTimeout(() => finish(undefined), HELLO_TIMEOUT_MS);
        win.parent.postMessage({ api: RELAY_API, type: "hello", version: RELAY_VERSION }, "*");
      }, HELLO_DELAY_MS);
    if (win.document.readyState === "complete") hello();
    else win.addEventListener("load", hello, { once: true });
  });
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
/** An endpoint there's no such thing as: matrix-js-sdk then tries an older one, or goes without. */
const unrecognized = () =>
  json({ errcode: "M_UNRECOGNIZED", error: "Not available without signing in to Buzzar" }, 404);
const refused = (message = "Not available without signing in to Buzzar") =>
  json({ errcode: "M_FORBIDDEN", error: message }, 403);
const notFound = () => json({ errcode: "M_NOT_FOUND", error: "Not found" }, 404);

interface Request {
  query: URLSearchParams;
  body: Content;
  signal?: AbortSignal | null;
}
type Handler = (request: Request, ...parts: string[]) => Promise<Response | unknown> | Response | unknown;

export class RelayHomeserver {
  private rooms = new Map<string, RelayRoom>();
  private invited = new Map<string, Map<string, RawEvent>>();
  private state = new Map<string, Map<string, RawEvent>>();
  private ignored: string[];
  /** The next /sync's answer, as it builds up. */
  private pending = emptySync();
  private hasPending = true;
  private batch = 0;
  private wake: () => void = () => undefined;
  private current?: string;
  private routes: [string, RegExp, Handler][];

  constructor(readonly connection: RelayConnection, readonly session: RelaySession) {
    this.ignored = session.ignored;
    for (const room of session.rooms) this.placeRoom(room);
    for (const { type, content } of session.account_data) this.pending.account_data.events.push({ type, content });
    this.pending.account_data.events.push(this.ignoredEvent());
    connection.onUpdate = (update) => this.onUpdate(update);
    this.routes = this.makeRoutes();
  }

  static async connect(connection: RelayConnection) {
    return new RelayHomeserver(connection, await connection.call<RelaySession>("session"));
  }

  /** Says which world we're in: its chat, members and call are for that one only. */
  async enterWorld(roomId: string) {
    if (this.current === roomId) return;
    const { state, timeline, prev_batch: prevBatch } = await this.connection.call("world.enter", { room_id: roomId });
    this.current = roomId;
    const room = this.rooms.get(roomId);
    if (!room) return;
    this.setState(roomId, state);
    const join = this.join(roomId);
    join.state.events.push(...state);
    join.timeline = { events: timeline, limited: true, prev_batch: prevBatch ?? undefined };
    this.changed();
  }

  /** A pass for a world's LiveKit call. Haven asks the user about a service that isn't their homeserver's. */
  liveKitPass(params: { room_id: string; instance: string; service?: string; started_by?: string }) {
    return this.connection.call<{ url: string; jwt: string; service: string }>("call.livekit", params);
  }

  async upload(file: Blob, name?: string): Promise<{ content_uri: string }> {
    const data = await file.arrayBuffer();
    return this.connection.call("media.upload", { data, name, type: file.type }, [data]);
  }

  /** A file or thumbnail by the legacy media address Buzzar uses (MediaRepository), for the service worker. */
  async media(url: string): Promise<{ data: ArrayBuffer; type: string } | undefined> {
    const { origin, pathname, searchParams } = new URL(url);
    const match = /^\/_matrix\/media\/r0\/(download|thumbnail)\/([^/]+)\/([^/]+)$/.exec(pathname);
    if (origin !== RELAY_BASE || !match) return undefined;
    const mxc = `mxc://${decodeURIComponent(match[2])}/${decodeURIComponent(match[3])}`;
    const query = Object.fromEntries(searchParams);
    return this.connection.call(`media.${match[1]}`, match[1] === "thumbnail" ? { ...query, mxc } : { mxc });
  }

  /** `fetch`, for requests to `RELAY_BASE`. */
  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(input instanceof globalThis.Request ? input.url : String(input));
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/^\/_matrix\/client\/(?:v\d+|r0|unstable)\//, "").replace(/\/$/, "");
    if (url.pathname === "/_matrix/media/v3/upload" && init.body instanceof Blob) {
      return this.answer(() => this.upload(init.body as Blob, url.searchParams.get("filename") ?? undefined));
    }
    let body: Content = {};
    try {
      if (typeof init.body === "string") body = JSON.parse(init.body);
    } catch {
      // not JSON: nothing the relay takes
    }
    for (const [verb, pattern, handler] of this.routes) {
      const match = verb === method ? pattern.exec(path) : null;
      if (!match) continue;
      const parts = match.slice(1).map((part) => (part === undefined ? "" : decodeURIComponent(part)));
      return this.answer(() => handler({ query: url.searchParams, body, signal: init.signal }, ...parts));
    }
    return unrecognized();
  };

  private async answer(handle: () => unknown): Promise<Response> {
    try {
      const result = await handle();
      return result instanceof Response ? result : json(result ?? {});
    } catch (error) {
      if (error instanceof RelayRefused) return json({ errcode: error.errcode, error: error.message }, error.status);
      throw error;
    }
  }

  // --- What Haven passes on ---------------------------------------------------------------------------------------

  private onUpdate(update: Content) {
    const { kind, room_id: roomId } = update;
    if (kind === "room") this.placeRoom(update.room);
    else if (kind === "account_data") {
      this.pending.account_data.events.push({ type: update.type, content: update.content });
    } else if (kind === "ignored") {
      this.ignored = update.user_ids;
      this.pending.account_data.events.push(this.ignoredEvent());
    } else if (kind === "gone") {
      this.rooms.delete(roomId);
      this.state.delete(roomId);
      this.invited.delete(roomId);
      if (this.current === roomId) this.current = undefined;
      delete this.pending.rooms.join[roomId];
      delete this.pending.rooms.invite[roomId];
      const leave = {
        type: "m.room.member",
        state_key: this.session.user_id,
        sender: this.session.user_id,
        event_id: `$relay-gone-${++this.batch}`,
        origin_server_ts: Date.now(),
        content: { membership: "leave" },
      };
      this.pending.rooms.leave[roomId] = { state: { events: [] }, timeline: { events: [leave], limited: false } };
    } else if (kind === "download") {
      // A file Haven is still downloading for us: only the loading screen wants to know.
      const { mxc, loaded, total } = update;
      if (typeof mxc !== "string" || typeof loaded !== "number") return;
      const progress = { mxc, loaded, total: typeof total === "number" ? total : 0 };
      for (const listener of downloadListeners) listener(progress);
      return;
    } else if (kind === "question") {
      // Haven's question is outside our frame: let go of the mouse so it can be answered.
      if (document.pointerLockElement) document.exitPointerLock();
      return;
    } else if (!this.rooms.has(roomId)) return;
    else if (kind === "state") {
      this.setState(roomId, [update.event]);
      this.join(roomId).state.events.push(update.event);
    } else if (kind === "timeline") this.join(roomId).timeline.events.push(update.event);
    else if (kind === "typing") {
      this.join(roomId).ephemeral.events = [{ type: "m.typing", content: { user_ids: update.user_ids } }];
    } else if (kind === "reset") {
      // Haven missed some of the chat: read it again from now.
      if (this.current === roomId) {
        this.current = undefined;
        this.enterWorld(roomId).catch((error) => console.warn("Couldn't read the world again", error));
      }
      return;
    } else return;
    this.changed();
  }

  private ignoredEvent() {
    const users = Object.fromEntries(this.ignored.map((id) => [id, {}]));
    return { type: "m.ignored_user_list", content: { ignored_users: users } };
  }

  private placeRoom(room: RelayRoom) {
    const { room_id: id } = room;
    delete this.pending.rooms.leave[id];
    this.rooms.set(id, room);
    this.setState(id, room.state);
    if (room.membership === "invite") {
      this.pending.rooms.invite[id] = { invite_state: { events: room.state } };
    } else {
      delete this.pending.rooms.invite[id];
      this.join(id).state.events.push(...room.state);
    }
  }

  private setState(roomId: string, events: RawEvent[]) {
    const state = this.state.get(roomId) ?? new Map<string, RawEvent>();
    this.state.set(roomId, state);
    for (const event of events) state.set(`${event.type}\0${event.state_key ?? ""}`, event);
  }

  private join(roomId: string) {
    return (this.pending.rooms.join[roomId] ??= {
      state: { events: [] },
      timeline: { events: [], limited: false },
      ephemeral: { events: [] },
      account_data: { events: [] },
    });
  }

  private changed() {
    this.hasPending = true;
    this.wake();
  }

  private async sync({ query, signal }: Request) {
    if (!this.hasPending) {
      const timeout = Math.min(30_000, Number(query.get("timeout")) || 0);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, timeout);
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        this.wake = done;
        signal?.addEventListener("abort", done);
      });
      this.wake = () => undefined;
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      // A burst of events comes as one answer.
      if (this.hasPending) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const response = { ...this.pending, next_batch: `relay${++this.batch}` };
    this.pending = emptySync();
    this.hasPending = false;
    return response;
  }

  // --- Requests ---------------------------------------------------------------------------------------------------

  private makeRoutes(): [string, RegExp, Handler][] {
    const call = (action: string, params?: Content) => this.connection.call(action, params);
    const me = this.session.user_id;
    const getState = async (roomId: string, type: string, key: string) => {
      const event = this.state.get(roomId)?.get(`${type}\0${key}`);
      if (event) return event.content;
      // A world we're not in may still show its scene's picture.
      if (!this.rooms.has(roomId) && type === WORLD && !key) return call("explore.state", { room_id: roomId });
      return notFound();
    };
    const summary = ({ query }: Request, target: string) =>
      call("explore.summary", { room: target, via: query.getAll("via") });
    const join = async ({ query }: Request, target: string) =>
      call("world.join", { room: target, via: [...query.getAll("via"), ...query.getAll("server_name")] });
    return [
      // Starting up
      ["GET", /^\/_matrix\/client\/versions$/, () => this.versions()],
      ["GET", /^account\/whoami$/, () => ({ user_id: me, device_id: this.session.device_id })],
      ["GET", /^pushrules$/, () => ({ global: { override: [], content: [], room: [], sender: [], underride: [] } })],
      ["GET", /^capabilities$/, () => ({ capabilities: this.capabilities() })],
      ["GET", /^voip\/turnServer$/, () => ({})],
      ["GET", /^media\/config$/, () => ({})],
      ["POST", /^user\/[^/]+\/filter$/, () => ({ filter_id: "relay" })],
      ["GET", /^sync$/, (request) => this.sync(request)],
      ["GET", /^joined_rooms$/, () => ({ joined_rooms: this.joined() })],
      ["GET", /^notifications$/, () => ({ notifications: [] })],
      ["POST", /^user_directory\/search$/, () => ({ results: [], limited: false })],
      ["PUT", /^presence\//, () => ({})],
      ["POST", /^rooms\/[^/]+\/(?:receipt\/.*|read_markers|forget)$/, () => ({})],

      // Worlds
      ["GET", /^rooms\/([^/]+)\/state$/, (_, id) => [...(this.state.get(id)?.values() ?? [])]],
      ["GET", /^rooms\/([^/]+)\/state\/([^/]+)(?:\/([^/]*))?$/, (_, id, type, key) => getState(id, type, key)],
      [
        "GET",
        /^rooms\/([^/]+)\/members$/,
        async (_, id) => ({
          chunk: (await call("world.members", { room_id: id })).events,
        }),
      ],
      [
        "GET",
        /^rooms\/([^/]+)\/messages$/,
        ({ query }, id) => call("world.messages", { room_id: id, from: query.get("from") }),
      ],
      ["POST", /^join\/([^/]+)$/, join],
      ["POST", /^rooms\/([^/]+)\/join$/, join],
      ["POST", /^rooms\/([^/]+)\/leave$/, (_, id) => call("world.leave", { room_id: id })],
      [
        "POST",
        /^rooms\/([^/]+)\/(invite|kick|ban|unban)$/,
        ({ body }, id, what) => call(`world.${what}`, { room_id: id, user_id: body.user_id, reason: body.reason }),
      ],
      ["POST", /^createRoom$/, ({ body }) => this.createRoom(body)],
      [
        "PUT",
        /^rooms\/([^/]+)\/state\/([^/]+)(?:\/([^/]*))?$/,
        ({ query, body }, id, type, key) => this.putState(id, type, key, body, query),
      ],

      // Chat
      [
        "PUT",
        /^rooms\/([^/]+)\/send\/m\.room\.message\/([^/]+)$/,
        ({ body }, id, txn) => call("chat.send", { room_id: id, txn_id: txn.slice(0, 64), content: body }),
      ],
      [
        "PUT",
        /^rooms\/([^/]+)\/redact\/([^/]+)\/[^/]+$/,
        ({ body }, id, event) => call("chat.redact", { room_id: id, event_id: event, reason: body.reason }),
      ],
      [
        "PUT",
        /^rooms\/([^/]+)\/typing\/[^/]+$/,
        ({ body }, id) => call("chat.typing", { room_id: id, typing: body.typing === true }),
      ],

      // Calls
      [
        "PUT",
        /^org\.matrix\.msc4140\/rooms\/([^/]+)\/delayed_event\/([^/]+)\/[^/]+$/,
        ({ body }, id, type) =>
          type === CALL_MEMBER && typeof body.state_key === "string"
            ? this.callMembership(id, body.state_key, body.content, body.delay_ms)
            : refused(),
      ],
      [
        "POST",
        /^org\.matrix\.msc4140\/delayed_events\/([^/]+)(?:\/([^/]+))?$/,
        ({ body }, id, action) => call("call.delayed", { delay_id: id, action: action || body.action }),
      ],

      // Settings, profiles, blocking
      [
        "GET",
        /^user\/[^/]+\/account_data\/([^/]+)$/,
        (_, type) => (type === "m.ignored_user_list" ? this.ignoredEvent().content : this.getAccountData(type)),
      ],
      [
        "PUT",
        /^user\/[^/]+\/account_data\/([^/]+)$/,
        ({ body }, type) =>
          type === "m.ignored_user_list" ? this.setIgnored(body) : call("account.set", { type, content: body }),
      ],
      ["GET", /^profile\/([^/]+)$/, (_, user) => call("profile.get", { user_id: user })],
      [
        "GET",
        /^profile\/([^/]+)\/([^/]+)$/,
        async (_, user, key) => {
          const profile = await call("profile.get", { user_id: user });
          return key in profile ? { [key]: profile[key] } : notFound();
        },
      ],
      [
        "PUT",
        /^profile\/[^/]+\/software\.haven\.world\.avatar$/,
        ({ body }) => call("profile.set_avatar", { avatar: body[AVATAR_KEY] }),
      ],
      ["DELETE", /^profile\/[^/]+\/software\.haven\.world\.avatar$/, () => call("profile.set_avatar")],

      // Explore
      [
        "POST",
        /^publicRooms$/,
        ({ query, body }) =>
          call("explore.list", {
            server: query.get("server") ?? undefined,
            search: body.filter?.generic_search_term,
            since: body.since,
          }),
      ],
      ["GET", /^room_summary\/([^/]+)$/, summary],
      ["GET", /^im\.nheko\.summary\/summary\/([^/]+)$/, summary],
      ["GET", /^im\.nheko\.summary\/rooms\/([^/]+)\/summary$/, summary],
      [
        "GET",
        /^directory\/room\/([^/]+)$/,
        async (request, alias) => ({
          room_id: (await summary(request, alias)).room_id,
          servers: [],
        }),
      ],
    ];
  }

  /** Types Haven doesn't give out (old names of Buzzar's, the user's own) read as not there. */
  private async getAccountData(type: string) {
    try {
      return await this.connection.call("account.get", { type });
    } catch (error) {
      if (error instanceof RelayRefused && error.errcode === "M_FORBIDDEN") return notFound();
      throw error;
    }
  }

  /** matrix-js-sdk takes delayed events left out here to be off: then nothing leaves a call for us if we vanish. */
  private capabilities() {
    if (!this.session.delayed_events) return {};
    const { max_delay_ms: delay, max_scheduled: scheduled } = this.session.delayed_events_capability ?? {};
    return {
      "org.matrix.msc4140.delayed_events": {
        max_delay_ms: typeof delay === "number" ? delay : 24 * 60 * 60 * 1000,
        max_scheduled: typeof scheduled === "number" ? scheduled : 100,
      },
    };
  }

  private versions() {
    return {
      versions: ["v1.11", "v1.12", "v1.13", "v1.14", "v1.15"],
      unstable_features: { "org.matrix.msc4140": this.session.delayed_events },
    };
  }

  private joined() {
    return [...this.rooms.values()].filter((room) => room.membership === "join").map((room) => room.room_id);
  }

  private async createRoom(body: Content) {
    const type = body.creation_content?.type;
    if (type === "m.space") return this.connection.call("space.create");
    if (type !== WORLD) return refused();
    const created = await this.connection.call("world.create", {
      name: body.name,
      topic: body.topic,
      alias: body.room_alias_name,
      is_public: body.preset === "public_chat",
      initial_state: (body.initial_state ?? []).map(({ type, content }: Content) => ({ type, content })),
      power_levels: body.power_level_content_override,
    });
    for (const user of body.invite ?? []) {
      await this.connection.call("world.invite", { room_id: created.room_id, user_id: user }).catch(() => undefined);
    }
    return created;
  }

  private callMembership(roomId: string, key: string, content: Content, delay?: number) {
    const prefix = `_${this.session.user_id}_${this.session.device_id}_${RTC_APPLICATION}`;
    if (!key.startsWith(prefix)) return refused("Peer-to-peer calls need you to sign in to Buzzar");
    return this.connection.call("call.membership", {
      room_id: roomId,
      instance: key.slice(prefix.length),
      content,
      ...(delay ? { delay } : {}),
    });
  }

  private putState(roomId: string, type: string, key: string, content: Content, query: URLSearchParams) {
    const { user_id: me } = this.session;
    if (type === CALL_MEMBER) {
      const delay = query.get("org.matrix.msc4140.delay");
      return this.callMembership(roomId, key, content, delay ? Number(delay) : undefined);
    }
    if (type === "m.room.member") {
      if (key !== me || content.membership !== "join") return refused();
      return this.connection.call("world.set_avatar", { room_id: roomId, avatar: content[AVATAR_KEY] });
    }
    if (type === "m.space.child") {
      return this.connection.call("space.set_child", { room_id: roomId, child_id: key, content });
    }
    return this.connection.call("world.set_state", { room_id: roomId, type, state_key: key, content });
  }

  private async setIgnored(body: Content) {
    const next = Object.keys(body.ignored_users ?? {});
    const added = next.filter((id) => !this.ignored.includes(id));
    const removed = this.ignored.filter((id) => !next.includes(id));
    for (const id of added) await this.connection.call("block.set", { user_id: id, blocked: true });
    for (const id of removed) await this.connection.call("block.set", { user_id: id, blocked: false });
    return {};
  }
}

function emptySync() {
  return {
    rooms: { join: {} as Content, invite: {} as Content, leave: {} as Content },
    account_data: { events: [] as Content[] },
    presence: { events: [] },
    to_device: { events: [] },
  };
}

let active: RelayHomeserver | undefined;

/** How far Haven has got with a file it's fetching for us. total is 0 when the homeserver didn't say. */
export interface RelayDownloadProgress {
  mxc: string;
  loaded: number;
  total: number;
}

const downloadListeners = new Set<(progress: RelayDownloadProgress) => void>();

/**
 * Hears Haven's progress on the files it downloads for us (relayed media arrives whole, so the page's own download
 * progress only starts once Haven has all of it). Haven versions without it say nothing. Returns the unsubscribe.
 */
export function onRelayDownload(listener: (progress: RelayDownloadProgress) => void): () => void {
  downloadListeners.add(listener);
  return () => downloadListeners.delete(listener);
}

/** The relay this session runs on, if it has no sign-in of its own. */
export function activeRelay(): RelayHomeserver | undefined {
  return active;
}

/** Makes `fetch` to `RELAY_BASE` go to the relay. Media stays with the service worker, which keeps it cached. */
export function installRelay(relay: RelayHomeserver, win: Pick<Window, "fetch"> = window) {
  active = relay;
  const original = win.fetch.bind(win);
  win.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const ours = url.startsWith(`${RELAY_BASE}/`);
    const media = url.startsWith(`${RELAY_BASE}/_matrix/media/r0/`);
    return ours && !media ? relay.fetch(input, init) : original(input, init);
  }) as typeof fetch;
}
