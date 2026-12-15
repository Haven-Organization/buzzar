/**
 * Buzzar: the Worlds screen. "Your Worlds" shows the worlds you've joined and "Explore" shows the public worlds in
 * the room directories of your homeserver and any others you add, all as big picture tiles.
 */
import { FormEvent, useCallback, useEffect, useMemo, useState } from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";

import { GroupCall, Room } from "../../../../matrix";
import { useOpenDetails } from "../../../hooks/useOpenDetails";
import { Content } from "../../../atoms/content/Content";
import { Header } from "../../../atoms/header/Header";
import { HeaderTitle } from "../../../atoms/header/HeaderTitle";
import { Icon } from "../../../atoms/icon/Icon";
import { IconButton } from "../../../atoms/button/IconButton";
import { Input } from "../../../atoms/input/Input";
import { Button } from "../../../atoms/button/Button";
import { Text } from "../../../atoms/text/Text";
import { Dots } from "../../../atoms/loading/Dots";
import { Scroll } from "../../../atoms/scroll/Scroll";
import { Dialog } from "../../../atoms/dialog/Dialog";
import { DropdownMenu } from "../../../atoms/menu/DropdownMenu";
import { InstancesDialog } from "../overlay/InstancesDialog";
import { DropdownMenuItem } from "../../../atoms/menu/DropdownMenuItem";
import { Checkbox } from "../../../atoms/checkbox/Checkbox";
import { SegmentControl } from "../../../atoms/segment-control/SegmentControl";
import { SegmentControlItem } from "../../../atoms/segment-control/SegmentControlItem";
import { Window } from "../../components/window/Window";
import { TileFallback, WorldTile, WorldTileGrid } from "../../components/world-tile/WorldTile";
import { WorldTileMembers } from "../sidebar/WorldTileMembers";
import { EnterWorldButton } from "../overlay/WorldPreview";
import { SetHomeWorldDialog } from "../dialogs/SetHomeWorldDialog";
import { homeWorldAtom } from "../../../state/homeWorld";
import { setBundledHomeWorld } from "../../../hooks/useHomeWorld";
import { InviteDialog } from "../dialogs/InviteDialog";
import { JoinWithAliasDialog } from "../dialogs/JoinWithAliasDialog";
import { ExploreServersDialog } from "./ExploreServersDialog";
import { useMatrix } from "../../../hooks/useMatrix";
import { useRoomsOfType, RoomTypes } from "../../../hooks/useRoomsOfType";
import { useCalls } from "../../../hooks/useCalls";
import { useRoom } from "../../../hooks/useRoom";
import { useDialog } from "../../../hooks/useDialog";
import { useReturnToWorld } from "../../../hooks/useReturnToWorld";
import { usePowerLevels } from "../../../hooks/usePowerLevels";
import { getIdentifierColorNumber } from "../../../utils/avatar";
import { getSessionAuth } from "../../../utils/avatarMatrix";
import { copyToClipboard } from "../../../utils/common";
import {
  DirectoryWorld,
  fetchExploreServers,
  fetchWorldDirectory,
  fetchSuggestedWorld,
  fetchWorldPreviewUrl,
  joinDirectoryWorld,
  worldMatchesSearch,
  serverNameOf,
  worldLink,
} from "../../../utils/worldDirectory";
import { exploreConfig } from "../../../utils/exploreConfig";
import { worldAtom } from "../../../state/world";
import { activeChatsAtom } from "../../../state/overlayChat";
import { OverlayWindow, overlayWindowAtom, WorldsTab } from "../../../state/overlayWindow";
import { sidebarTabAtom, SidebarTab } from "../../../state/sidebarTab";
import { developerModeAtom } from "../../../state/developerMode";
import PlanetIC from "../../../../../res/ic/planet.svg";
import AddIC from "../../../../../res/ic/add.svg";
import ChevronBottomIC from "../../../../../res/ic/chevron-bottom.svg";
import { activeRelay, getLocalWorld, HOME_WORLD_ID } from "../../../../matrix";
import "./WorldsView.css";
import { confirmDialog } from "../../components/confirm-dialog/ConfirmDialog";
import { useJoinedMemberCount } from "../../../hooks/useJoinedMemberCount";

const TILE_IMAGE = { width: 640, height: 360 };

function useThumbnail(mxcOrHttp: string | undefined) {
  const { session } = useMatrix(true);
  if (!mxcOrHttp) return undefined;
  if (!mxcOrHttp.startsWith("mxc:")) return mxcOrHttp;
  return session.mediaRepository.mxcUrlThumbnail(mxcOrHttp, TILE_IMAGE.width, TILE_IMAGE.height, "scale") ?? undefined;
}

export function WorldsView() {
  const [overlayWindow, setOverlayWindow] = useAtom(overlayWindowAtom);
  const tab: WorldsTab = (overlayWindow.type === OverlayWindow.Worlds && overlayWindow.tab) || "yours";
  const setTab = (value: WorldsTab) => setOverlayWindow({ type: OverlayWindow.Worlds, tab: value });
  const join = useDialog(false);

  return (
    <Window className="TileScreen">
      <Content
        top={
          <Header
            left={<HeaderTitle icon={<Icon color="surface" className="shrink-0" src={PlanetIC} />}>Worlds</HeaderTitle>}
            right={
              <>
                <Dialog open={join.open} onOpenChange={join.setOpen}>
                  <JoinWithAliasDialog requestClose={join.closeDialog} />
                </Dialog>
                <DropdownMenu
                  align="end"
                  content={
                    <>
                      <DropdownMenuItem onSelect={() => setOverlayWindow({ type: OverlayWindow.CreateWorld })}>
                        Create World
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={join.openDialog}>Join with Alias</DropdownMenuItem>
                    </>
                  }
                >
                  <IconButton label="Add" iconSrc={AddIC} />
                </DropdownMenu>
              </>
            }
          />
        }
      >
        <div className="TileScreen__bar flex items-center gap-sm">
          <SegmentControl>
            <SegmentControlItem value="yours" isSelected={tab === "yours"} onSelect={setTab}>
              Your Worlds
            </SegmentControlItem>
            <SegmentControlItem value="explore" isSelected={tab === "explore"} onSelect={setTab}>
              Explore
            </SegmentControlItem>
          </SegmentControl>
        </div>
        {tab === "yours" ? <YourWorlds /> : <ExploreWorlds />}
      </Content>
    </Window>
  );
}

// --- Your Worlds ----------------------------------------------------------------------------------------------------

function YourWorlds() {
  const { session } = useMatrix(true);
  const [worlds] = useRoomsOfType(session, RoomTypes.World);
  const calls = useCalls(session);
  const { worldId, entered } = useAtomValue(worldAtom);
  const setOverlayWindow = useSetAtom(overlayWindowAtom);
  const [filter, setFilter] = useState("");
  // Buzzar: the Home World that ships with the app (localWorld.ts) isn't a room you've joined: listed first.
  const home = useAtomValue(homeWorldAtom);
  // Always listed, so a user who chose another world as their home can come back to it (and make it home again).
  const bundledHome = getLocalWorld(session, HOME_WORLD_ID);
  const bundledIsHome = home.status === "ready" && home.bundled;
  const showHome =
    !!bundledHome &&
    [bundledHome.name ?? "", "buzzar's home world"].some((v) => v.toLowerCase().includes(filter.trim().toLowerCase()));

  // Buzzar: every call of each world (its instances: src/matrix/instances.ts, and a peer-to-peer call if any).
  const groupCalls = useMemo(() => {
    const map = new Map<string, GroupCall[]>();
    for (const [, groupCall] of calls) map.set(groupCall.roomId, [...(map.get(groupCall.roomId) ?? []), groupCall]);
    return map;
  }, [calls]);
  const peopleIn = useCallback(
    (roomId: string) => (groupCalls.get(roomId) ?? []).reduce((sum, call) => sum + call.members.size, 0),
    [groupCalls]
  );

  const shown = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const list = needle
      ? worlds.filter((room) =>
          [room.name, room.canonicalAlias, room.id].some((value) => value?.toLowerCase().includes(needle))
        )
      : [...worlds];
    // The world you're in first, then busy worlds, then by name.
    return list.sort((a, b) => {
      if (a.id === worldId) return -1;
      if (b.id === worldId) return 1;
      const live = peopleIn(b.id) - peopleIn(a.id);
      if (live !== 0) return live;
      return (a.name || "").localeCompare(b.name || "");
    });
  }, [worlds, filter, worldId, peopleIn]);

  return (
    <>
      <div className="TileScreen__bar flex items-center gap-sm">
        <Input
          className="TileScreen__search"
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter your worlds"
          aria-label="Filter your worlds"
        />
      </div>
      <Scroll type="hover">
        <div className="TileScreen__body">
          {worlds.length === 0 && (
            <div className="flex flex-column items-start gap-sm">
              <Text variant="b2">You haven’t joined any worlds yet. Find some in Explore, or make your own.</Text>
              <Button onClick={() => setOverlayWindow({ type: OverlayWindow.CreateWorld })}>Create World</Button>
            </div>
          )}
          {(worlds.length > 0 || showHome) && (
            <WorldTileGrid>
              {showHome && bundledHome && (
                <BundledHomeTile
                  room={bundledHome}
                  isHere={entered && worldId === HOME_WORLD_ID}
                  isHome={bundledIsHome}
                />
              )}
              {shown.map((room) => (
                <YourWorldTile
                  key={room.id}
                  room={room}
                  groupCalls={groupCalls.get(room.id) ?? NO_CALLS}
                  isHere={entered && room.id === worldId}
                />
              ))}
            </WorldTileGrid>
          )}
        </div>
      </Scroll>
    </>
  );
}

function useJoinedWorldPreview(room: Room) {
  const [preview, setPreview] = useState<string>();
  const [topic, setTopic] = useState<string>();
  const [hasScript, setHasScript] = useState(false);
  useEffect(() => {
    let cancelled = false;
    room
      .getStateEvent("org.matrix.msc3815.world")
      .then((result: any) => {
        const url = result?.event?.content?.scene_preview_url;
        if (!cancelled && typeof url === "string") setPreview(url);
        if (!cancelled) setHasScript(typeof result?.event?.content?.script_url === "string");
      })
      .catch(() => undefined);
    room
      .getStateEvent("m.room.topic")
      .then((result: any) => {
        const value = result?.event?.content?.topic;
        if (!cancelled && typeof value === "string") setTopic(value);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [room]);
  return { preview, topic, hasScript };
}

const NO_CALLS: GroupCall[] = [];

/** Buzzar: the Home World that ships with the app: no members, chat, invites or menu, as it's yours alone. */
function BundledHomeTile({ room, isHere, isHome }: { room: Room; isHere: boolean; isHome: boolean }) {
  const { session } = useMatrix(true);
  const returnToWorld = useReturnToWorld();
  const preview = useJoinedWorldPreview(room).preview;
  const setHome = useSetAtom(homeWorldAtom);
  // Back to the Home World that comes with Buzzar (nothing to warn about: it's yours alone).
  const makeHome = async () => {
    try {
      await setBundledHomeWorld(session);
      setHome({ status: "ready", roomId: HOME_WORLD_ID, bundled: true });
    } catch (e) {
      console.error("Couldn't set the Home World", e);
    }
  };
  return (
    <WorldTile
      isActive={isHere}
      imageSrc={preview}
      fallback={<TileFallback name="Home" color="var(--usercolor1)" />}
      title="Buzzar's Home World"
      subtitle={
        <Text variant="b3" color="surface-low">
          Comes with Buzzar. Just you, no call.
        </Text>
      }
      badge={isHere ? "You're here" : isHome ? "Home" : undefined}
      action={
        isHere ? (
          <Button size="sm" variant="primary" onClick={() => returnToWorld()}>
            Return
          </Button>
        ) : (
          <EnterWorldButton room={room} size="sm" label="Enter" />
        )
      }
      menu={isHome ? undefined : <DropdownMenuItem onSelect={makeHome}>Set as Home World</DropdownMenuItem>}
    />
  );
}

function YourWorldTile({ room, groupCalls, isHere }: { room: Room; groupCalls: GroupCall[]; isHere: boolean }) {
  const { session, platform } = useMatrix(true);
  const memberCount = useJoinedMemberCount(room);
  const { preview, topic, hasScript } = useJoinedWorldPreview(room);
  const openDetails = useOpenDetails();
  const previewSrc = useThumbnail(preview);
  const avatarSrc = useThumbnail(room.avatarUrl ?? undefined);
  const [withoutScriptRequest, setWithoutScriptRequest] = useState(0);
  const developerMode = useAtomValue(developerModeAtom);
  const { getPowerLevel, canSendStateEvent } = usePowerLevels(room);
  const setOverlayWindow = useSetAtom(overlayWindowAtom);
  const returnToWorld = useReturnToWorld();
  const setActiveChat = useSetAtom(activeChatsAtom);
  const setSidebarTab = useSetAtom(sidebarTabAtom);
  const invite = useDialog(false);
  const setHome = useDialog(false);
  // Buzzar: the world's instances (src/matrix/instances.ts).
  const [instancesOpen, setInstancesOpen] = useState(false);
  const home = useAtomValue(homeWorldAtom);
  const isHome = home.status === "ready" && home.roomId === room.id;
  const name = room.name || "Unnamed world";
  const address = room.canonicalAlias ?? room.id;

  return (
    <>
      <InstancesDialog room={room} open={instancesOpen} onOpenChange={setInstancesOpen} />
      <Dialog open={invite.open} onOpenChange={invite.setOpen}>
        <InviteDialog roomId={room.id} requestClose={invite.closeDialog} />
      </Dialog>
      <Dialog open={setHome.open} onOpenChange={setHome.setOpen}>
        <SetHomeWorldDialog room={room} requestClose={setHome.closeDialog} />
      </Dialog>
      <WorldTile
        isActive={isHere}
        imageSrc={previewSrc ?? avatarSrc}
        fallback={<TileFallback name={name} color={`var(--usercolor${getIdentifierColorNumber(room.id)})`} />}
        title={name}
        onTitleClick={() => openDetails({ kind: "world", roomId: room.id })}
        subtitle={
          <>
            {room.canonicalAlias && (
              <Text variant="b3" color="surface-low">
                {room.canonicalAlias}
              </Text>
            )}
            {topic && <Text variant="b3">{topic}</Text>}
          </>
        }
        memberCount={memberCount}
        badge={isHere ? "You're here" : isHome ? "Home" : undefined}
        overlay={
          groupCalls.length > 0 ? (
            <WorldTileMembers session={session} platform={platform} groupCalls={groupCalls} room={room} />
          ) : undefined
        }
        action={
          isHere ? (
            <Button size="sm" variant="primary" onClick={() => returnToWorld()}>
              Return
            </Button>
          ) : (
            <EnterWorldButton room={room} size="sm" label="Enter" withoutScriptRequest={withoutScriptRequest} />
          )
        }
        menu={
          <>
            {/* Buzzar: on Haven's world relay, only the chat of the world you're in. */}
            {(isHere || !activeRelay()) && (
              <DropdownMenuItem
                onSelect={() => {
                  setSidebarTab(SidebarTab.Chat);
                  setActiveChat({ type: "OPEN", roomId: room.id });
                }}
              >
                Chat
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => setInstancesOpen(true)}>Instances</DropdownMenuItem>
            <DropdownMenuItem onSelect={invite.openDialog}>Invite</DropdownMenuItem>
            {!isHome && <DropdownMenuItem onSelect={setHome.openDialog}>Set as Home World</DropdownMenuItem>}
            <DropdownMenuItem onSelect={() => copyToClipboard(worldLink(address))}>Copy Link</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => copyToClipboard(address)}>
              {room.canonicalAlias ? "Copy Alias" : "Copy Room ID"}
            </DropdownMenuItem>
            {canSendStateEvent(undefined, getPowerLevel(session.userId)) && (
              <DropdownMenuItem
                onSelect={() => setOverlayWindow({ type: OverlayWindow.WorldSettings, roomId: room.id })}
              >
                Settings
              </DropdownMenuItem>
            )}
            {developerMode && hasScript && !isHere && (
              // Buzzar: Developer Mode only; this visit only, so a world never stays without its script by accident.
              <DropdownMenuItem onSelect={() => setWithoutScriptRequest((n) => n + 1)}>
                Enter Without Script
              </DropdownMenuItem>
            )}
            <DropdownMenuItem
              variant="danger"
              onSelect={() => {
                confirmDialog({
                  title: `Leave ${name}?`,
                  message:
                    "It will no longer be in your worlds. You can join again later if it's public or you're invited.",
                  confirmLabel: "Leave",
                  danger: true,
                }).then((ok) => {
                  if (!ok) return;
                  room.leave().catch((e) =>
                    confirmDialog({
                      title: "Couldn't Leave",
                      message: e instanceof Error ? e.message : String(e),
                      cancelLabel: "Close",
                    })
                  );
                });
              }}
            >
              Leave
            </DropdownMenuItem>
          </>
        }
      />
    </>
  );
}

// --- Explore --------------------------------------------------------------------------------------------------------

interface ServerResult {
  nextBatch?: string;
  error?: string;
}

interface FoundWorld {
  world: DirectoryWorld;
  /** Servers to route the join through (the remote directory it was listed in, or a suggested world's via). */
  via: string[];
}

/** The Suggested Worlds source in the directory picker (not a valid server name, so it can't clash with one). */
const SUGGESTED = ":suggested";
const SUGGESTED_LABEL = "Suggested Worlds";

function ExploreWorlds() {
  const { session, platform, client } = useMatrix(true);
  const ownServer = serverNameOf(session.userId);
  const hasSuggested = exploreConfig.suggestedWorlds.length > 0;

  const [extraServers, setExtraServers] = useState<string[]>();
  /** Directories listed for everyone (config), before the user's own additions. */
  const defaultServers = useMemo(
    () => [...(exploreConfig.includeOwnServer ? [ownServer] : []), ...exploreConfig.directoryServers],
    [ownServer]
  );
  const servers = useMemo(
    () => [...new Set([...defaultServers, ...(extraServers ?? [])])],
    [defaultServers, extraServers]
  );
  /** Every source the picker offers: the servers, then Suggested Worlds. */
  const sources = useMemo(() => (hasSuggested ? [...servers, SUGGESTED] : servers), [servers, hasSuggested]);
  /** undefined = all sources (the default each time you open the tab). */
  const [selected, setSelected] = useState<string[]>();
  const activeSources = useMemo(
    () => (selected ? sources.filter((s) => selected.includes(s)) : sources),
    [selected, sources]
  );
  const activeServers = useMemo(() => activeSources.filter((s) => s !== SUGGESTED), [activeSources]);
  const suggestedOn = activeSources.includes(SUGGESTED);

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<FoundWorld[]>([]);
  const [results, setResults] = useState<Record<string, ServerResult>>({});
  const [loading, setLoading] = useState(false);
  const manage = useDialog(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const auth = await getSessionAuth(platform, client.sessionId);
      const list = auth ? await fetchExploreServers(auth, session.userId).catch(() => []) : [];
      if (!cancelled) setExtraServers(list);
    })();
    return () => {
      cancelled = true;
    };
  }, [platform, client, session]);

  const load = useCallback(
    async (more?: Record<string, ServerResult>) => {
      if (extraServers === undefined) return;
      setLoading(true);
      const auth = await getSessionAuth(platform, client.sessionId);
      const targets = more ? activeServers.filter((server) => more[server]?.nextBatch) : activeServers;
      const pages: { source: string; worlds: FoundWorld[]; result: ServerResult }[] = await Promise.all(
        targets.map(async (server) => {
          try {
            if (!auth) throw new Error("Not signed in");
            const page = await fetchWorldDirectory(auth, {
              server: server === ownServer ? undefined : server,
              search: search || undefined,
              since: more?.[server]?.nextBatch,
            });
            const via = server === ownServer ? [] : [server];
            return {
              source: server,
              worlds: page.worlds.map((world) => ({ world, via })),
              result: { nextBatch: page.nextBatch } as ServerResult,
            };
          } catch (e) {
            return { source: server, worlds: [], result: { error: e instanceof Error ? e.message : String(e) } };
          }
        })
      );
      if (!more && suggestedOn && auth) {
        const looked = await Promise.all(
          exploreConfig.suggestedWorlds.map(async (ref) => {
            try {
              const world = await fetchSuggestedWorld(auth, ref.target, ref.via);
              return world ? { world, via: ref.via } : undefined;
            } catch (e) {
              return { error: e instanceof Error ? e.message : String(e) };
            }
          })
        );
        const isFound = (w: (typeof looked)[number]): w is FoundWorld => !!w && "world" in w;
        const worlds = looked.filter(isFound).filter((w) => worldMatchesSearch(w.world, search));
        const missing = looked.filter((w) => !isFound(w)).length;
        // Say why (the first failure), so a server problem can be told apart from one dead world.
        const firstError = looked.find((w): w is { error: string } => !!w && "error" in w)?.error;
        pages.push({
          source: SUGGESTED,
          worlds,
          result: missing
            ? { error: `${missing} couldn't be reached right now${firstError ? ` (${firstError})` : ""}.` }
            : {},
        });
      }
      setResults((current) => {
        const next: Record<string, ServerResult> = more ? { ...current } : {};
        for (const page of pages) next[page.source] = page.result;
        return next;
      });
      setFound((current) => {
        const byId = new Map<string, FoundWorld>();
        for (const item of more ? current : []) byId.set(item.world.room_id, item);
        for (const page of pages) {
          for (const item of page.worlds) {
            if (!byId.has(item.world.room_id)) byId.set(item.world.room_id, item);
          }
        }
        return [...byId.values()].sort((a, b) => b.world.num_joined_members - a.world.num_joined_members);
      });
      setLoading(false);
    },
    [platform, client, activeServers, suggestedOn, ownServer, search, extraServers]
  );

  useEffect(() => {
    load();
  }, [load]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSearch(searchInput.trim());
  };

  const toggleSource = (source: string) => {
    const current = selected ?? sources;
    const next = current.includes(source) ? current.filter((s) => s !== source) : [...current, source];
    setSelected(next.length === sources.length || next.length === 0 ? undefined : next);
  };

  const sourceName = (source: string) =>
    source === SUGGESTED ? SUGGESTED_LABEL : source === ownServer ? `${source} (yours)` : source;
  const errors = Object.entries(results).filter(([, r]) => r.error);
  const hasMore = Object.values(results).some((r) => r.nextBatch);
  const sourceLabel =
    extraServers === undefined
      ? "Loading…"
      : activeSources.length === sources.length
      ? "All"
      : activeSources.length === 1
      ? sourceName(activeSources[0])
      : `${activeSources.length} of ${sources.length}`;
  const listedOn = [...activeServers, ...(suggestedOn ? [SUGGESTED_LABEL.toLowerCase()] : [])];

  return (
    <>
      <ExploreServersDialog
        open={manage.open}
        onOpenChange={manage.setOpen}
        ownServer={ownServer}
        defaultServers={defaultServers}
        servers={extraServers ?? []}
        onChange={(list) => {
          setExtraServers(list);
          setSelected(undefined);
        }}
      />
      <form className="TileScreen__bar flex items-center gap-sm" onSubmit={submit}>
        <Input
          className="TileScreen__search"
          type="search"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search world names and topics"
        />
        <Button type="submit" disabled={loading}>
          Search
        </Button>
        <DropdownMenu
          align="start"
          content={
            <>
              <DropdownMenuItem
                onSelect={(e) => {
                  e.preventDefault();
                  setSelected(undefined);
                }}
              >
                All
              </DropdownMenuItem>
              {sources.map((source) => (
                <DropdownMenuItem
                  key={source}
                  onSelect={(e) => {
                    e.preventDefault();
                    toggleSource(source);
                  }}
                  before={<Checkbox checked={activeSources.includes(source)} />}
                >
                  {sourceName(source)}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem onSelect={manage.openDialog}>Add or Remove Servers…</DropdownMenuItem>
            </>
          }
        >
          <button type="button" className="ExploreSourcePicker flex items-center gap-xs" aria-label="Where to look">
            <Text className="grow truncate" variant="b2">
              {sourceLabel}
            </Text>
            <Icon src={ChevronBottomIC} size="sm" color="surface" />
          </button>
        </DropdownMenu>
      </form>
      <Scroll type="hover">
        <div className="TileScreen__body flex flex-column gap-sm">
          <Text variant="b3" color="surface-low">
            {listedOn.length ? `Public worlds from ${listedOn.join(", ")}` : "Nothing selected to look in"}
            {search ? ` matching “${search}”` : ""}.
          </Text>
          {errors.map(([source, r]) => (
            <Text key={source} variant="b3" color="danger">
              {sourceName(source)}: {r.error}
            </Text>
          ))}
          {!loading && found.length === 0 && (
            <Text variant="b2">
              No public worlds found. World owners can list a world here by making it public when they create it, and
              you can add more homeservers with the servers button.
            </Text>
          )}
          <WorldTileGrid>
            {found.map(({ world, via }) => (
              <ExploreWorldTile key={world.room_id} world={world} via={via} />
            ))}
          </WorldTileGrid>
          {loading && <Dots size="md" />}
          {!loading && hasMore && (
            <div>
              <Button fill="outline" onClick={() => load(results)}>
                Load more
              </Button>
            </div>
          )}
        </div>
      </Scroll>
    </>
  );
}

function ExploreWorldTile({ world, via }: { world: DirectoryWorld; via: string[] }) {
  const { session, platform, client } = useMatrix(true);
  const [preview, setPreview] = useState<string>();
  const [joining, setJoining] = useState(false);
  const [joinedId, setJoinedId] = useState<string>();
  const [error, setError] = useState<string>();
  const { worldId, entered } = useAtomValue(worldAtom);
  const returnToWorld = useReturnToWorld();

  const joinedRoom = useRoom(session, joinedId ?? world.room_id);
  const previewSrc = useThumbnail(preview);
  const avatarSrc = useThumbnail(world.avatar_url);
  const name = world.name || world.canonical_alias || world.room_id;
  const address = world.canonical_alias ?? world.room_id;
  const isHere = entered && worldId === world.room_id;
  const openDetails = useOpenDetails();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const auth = await getSessionAuth(platform, client.sessionId);
      if (!auth) return;
      const url = await fetchWorldPreviewUrl(auth, world.room_id);
      if (!cancelled && url) setPreview(url);
    })();
    return () => {
      cancelled = true;
    };
  }, [platform, client, world.room_id]);

  const join = async () => {
    setJoining(true);
    setError(undefined);
    try {
      const auth = await getSessionAuth(platform, client.sessionId);
      if (!auth) throw new Error("Not signed in");
      setJoinedId(await joinDirectoryWorld(auth, world, via));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setJoining(false);
    }
  };

  let action;
  if (isHere) {
    action = (
      <Button size="sm" variant="primary" onClick={() => returnToWorld()}>
        Return
      </Button>
    );
  } else if (joinedRoom) {
    action = <EnterWorldButton room={joinedRoom} size="sm" label="Enter" />;
  } else {
    action = (
      <Button size="sm" variant="secondary" disabled={joining || !!joinedId} onClick={join}>
        {joining || joinedId ? "Joining…" : "Join"}
      </Button>
    );
  }

  return (
    <WorldTile
      isActive={isHere}
      imageSrc={previewSrc ?? avatarSrc}
      fallback={<TileFallback name={name} color={`var(--usercolor${getIdentifierColorNumber(world.room_id)})`} />}
      title={name}
      onTitleClick={() => openDetails({ kind: "world", roomId: world.room_id, alias: world.canonical_alias, via })}
      subtitle={
        <>
          {world.canonical_alias && (
            <Text variant="b3" color="surface-low">
              {world.canonical_alias}
            </Text>
          )}
          {error ? (
            <Text variant="b3" color="danger">
              {error}
            </Text>
          ) : (
            world.topic && <Text variant="b3">{world.topic}</Text>
          )}
        </>
      }
      memberCount={world.num_joined_members}
      badge={isHere ? "You're here" : joinedRoom ? "Joined" : undefined}
      action={action}
      menu={
        <>
          <DropdownMenuItem onSelect={() => copyToClipboard(worldLink(address))}>Copy Link</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => copyToClipboard(address)}>
            {world.canonical_alias ? "Copy Alias" : "Copy Room ID"}
          </DropdownMenuItem>
          {!joinedRoom && (
            <DropdownMenuItem onSelect={join} disabled={joining}>
              Join
            </DropdownMenuItem>
          )}
        </>
      }
    />
  );
}
