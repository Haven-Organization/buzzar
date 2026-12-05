# 03: Buzzar in Haven without a sign-in

Built (2026-11-30): Haven's side is `src/apps/framework/worldRelay/` in haven-desktop, Buzzar's is `src/matrix/relay.ts`. This is the list it was built from. Where it differs, after two security reviews:

- No peer-to-peer calls, TURN or to-device messages. Without a LiveKit call to join, the world is entered alone (`src/matrix/soloCall.ts`).
- Other servers' LiveKit: only one that somebody in that world's call is on, and never an address on the user's own network; asked about.
- Leaving a public world asks when the user helps run it or is alone in it; declining an invite asks.
- Script permissions ask every time they're saved, and a Home World not made here asks when it's set.
- Explore lists only the user's own server and their saved ones. Profiles only of people in worlds with them.
- Permissions: every change is listed, at most 12; what everyone starts with can't be changed; not in old rooms with levels written as text.
- No stickers or reactions. Media redirects are followed (the SDK does). Pop-outs have no relay.
- Scene and script edits ask once per world per session.

In Haven, Buzzar asks Haven to do a fixed list of things as the user. The access token stays in Haven. Elsewhere (Element, the normal site, or "Sign in fully" in Haven) Buzzar keeps its own full session and none of this applies.

Anything not listed is refused. Actions are named, with checked fields: Buzzar never sends a path, a method or a query. Haven builds each request itself.

## Definitions

- **World**: a room whose `m.room.create` type is `org.matrix.msc3815.world`, and that isn't encrypted. Checked by Haven from the room's state, never taken from Buzzar.
- **Buzzar space**: the one `m.space` room that the `software.haven.world.space` account data names.
- **Current world**: the world Buzzar last told Haven it entered. One at a time.
- **Confirm**: Haven asks in its own window, naming the room and what changes.

## 1. Allowed without asking (after the first consent)

| Action | Limits |
|---|---|
| Who am I | User ID, display name, avatar, server name. Not the device ID's other sessions, not the email |
| List my worlds | Joined and invited worlds, and the Buzzar space. No other rooms |
| Watch a world | State types in section 4, members, and (current world only) timeline messages, typing and call state. Sent from what Haven has already synced: Buzzar gets no sync of its own |
| Page back world chat | Current world, `m.room.message`, `m.sticker`, redactions |
| Read profiles | Members of worlds I'm in, and Explore results: name, avatar, `software.haven.world.avatar`, pronouns, banner |
| Send to world chat | Current world. `m.room.message` of type text, emote, notice, image, video, audio or file. No relations to events outside that world. No mentions of the whole room. 1 per second on average |
| Typing in world chat | Current world |
| Join and leave the call | Current world. Own `org.matrix.msc3401.call.member` only, with the state keys of section 5. Delayed leave (MSC4140) for that same event |
| LiveKit pass | Current world. Haven fetches it and returns only the server address and pass (section 5) |
| TURN servers | The homeserver's, for peer-to-peer calls |
| Read account data | Types in section 6 |
| Read my block list | `m.ignored_user_list`, user IDs only |
| Explore | Public worlds (`room_types` fixed by Haven to worlds) on my server and my saved Explore servers; summaries of one world by ID or alias |
| Media download | mxc URIs, by Haven, as bytes. Size capped (500 MB); no redirects or other addresses. Encrypted attachments aren't decrypted |
| Download progress | While Haven downloads a file (`media.download`, not thumbnails), it may push `{ kind: "download", mxc, loaded, total }` updates (bytes; `total` 0 when the homeserver gave no size), a few per second at most. Buzzar's loading screen shows them for the scene. Optional: without them Buzzar shows the size once the file arrives |
| Leave a world | Worlds only |

## 2. Allowed with a Confirm

| Action | Limits |
|---|---|
| Join a world | Haven checks the type after joining and leaves if it isn't a world. Confirm is skipped for worlds already joined and for accepting an invite shown in Haven. "Don't ask again" for public worlds |
| Create a world | Type fixed to world, unencrypted. State from section 4 only. Name, public or private and alias are shown |
| Create the Home World and the Buzzar space | Once each, private. Asked as one question |
| Upload media | 1 question per Buzzar session; size and type shown; 100 MB each, 1 GB per session |
| Set my Buzzar avatar | `software.haven.world.avatar` in my profile, or that key in my own member event of a world (Haven edits its own copy of the event: nothing else in it changes) |
| Save Buzzar settings | Account data of section 6; asked once, not each time |
| Edit a world I may edit | State types marked "edit" in section 4. Asked once per world per session |
| Invite to a world | One user at a time |
| Block or unblock someone | Haven's own block action |

## 3. Confirmed every time

| Action | Limits |
|---|---|
| Kick, ban, unban | Worlds; user, reason and world shown |
| Change permissions | `m.room.power_levels` of a world. Haven shows who and what changes, and never lets my own level or another admin's be lowered |
| Who can join | `m.room.join_rules` of a world: public, invite, restricted |
| World ban rules | `m.policy.rule.user` and `m.policy.rule.server` in a world |
| Remove a message | In a world: mine, or anyone's if I may |
| Send by a world's script | On top of Buzzar's own question: 1 at a time |

## 4. World state

| Type | Read | Edit |
|---|---|---|
| `m.room.create`, `m.room.canonical_alias`, `m.room.tombstone`, `m.room.encryption`, `m.room.history_visibility`, `m.room.guest_access` | yes | no |
| `m.room.member` | yes | own avatar key only |
| `m.room.name`, `m.room.topic`, `m.room.avatar` | yes | yes |
| `m.room.join_rules`, `m.room.power_levels`, `m.policy.rule.*` | yes | section 3 |
| `org.matrix.msc3815.world` (scene and script) | yes | yes |
| `software.haven.world.rules`, `.call`, `.map`, `.moderation` | yes | yes |
| `software.haven.world.moderation_bot` | yes | no |
| `org.matrix.msc3401.call`, `.call.member` | yes | section 5 |
| `m.space.child` (Buzzar space only) | yes | adding and removing worlds |
| anything else | no | no |

A world's script is code that everyone who enters runs, so the confirmation for a script change says so.

## 5. Calls

- Own member state keys: `_<me>_<this device>_software.haven.world<instance>` (LiveKit) and `<me>` (peer-to-peer), with this device's entry only. Haven writes the user and device parts. This event is one Element Call also uses: Haven keeps other apps' entries in it.
- LiveKit: Haven asks the service for the pass, with the OpenID token. Buzzar never gets that token.
- Which service: the homeserver's own, without asking. Another one (a call started by someone on another server) gets a Confirm naming the host, because whoever runs it receives an OpenID token and could show it to other services that accept it. It's also fetched over https only, with no redirects.
- Peer-to-peer: to-device `m.call.*` and `org.matrix.call.*` only, encrypted, to devices in the current world's call, and the same types received from them. No others are passed on.
- Microphone and screen sharing: the browser's own permissions, as now.

## 6. Account data

Read and write: `software.haven.world.avatars`, `.items`, `.item_keys`, `.item_clones`, `.explore_servers`, `.script_grants`, `.space`, `org.matrix.msc3815.world.home`, `io.thirdroom.onboarding`.

Checks: the room in `.space` and `.home` has to be one Haven created or confirmed. 64 KB each.

Not `m.direct` (who the user talks to). Avatar culling's "friends" setting falls back to everyone.

## 7. Never

- Access, refresh, OpenID and login tokens; sessions and devices; password; email and phone; deactivating
- Keys of any kind: device, cross-signing, backup, secret storage, dehydrated devices
- Any other account data, push rules, pushers, notifications, presence, read receipts, room tags
- Rooms that aren't worlds, DMs, encrypted rooms (names and members too)
- `m.room.server_acl`, `m.room.encryption`, tombstones, aliases and the room directory of existing rooms, room upgrades
- Changing display name, profile picture or other profile fields
- Admin APIs, reporting, knocking, third-party invites, the user directory
- Repository rooms (Discover) and policy lists other than the world's own

## 8. Around it

- Only for an entry of `haven.apps.bundled` that says `"relay": "buzzar"`, at an https origin (localhost for development). Not for widgets from rooms or users' own apps.
- Every message: from that exact frame's window and that exact origin; answered to that origin only, never `*`. If the frame goes to another origin the relay ends until the page is opened again.
- First use: "Let Buzzar act as you in its worlds?" with what that means, per account. Off switch and "ask again" in Settings > Apps, which end the relay at once.
- Confirms: can't be answered from inside the frame, appear on a short delay so a click meant for the game can't accept one, and at most 1 open at a time. The mouse is released first.
- Per-minute limits per action, and a log of the last 200 actions in Settings > Apps.
- Haven's frame for it doesn't share storage, cookies or window access beyond this.

## 9. Decided by the list, worth noticing

- Moderators: banning and permissions work, but ask every time.
- Not available in relayed mode: DMs and chats, profile edits, Discover administration, room upgrades, shared ban lists, notifications.
- What someone running code in Buzzar could still do without a Confirm: read the user's worlds and their members, read the world chat, write in the current world's chat, join its call, leave worlds.

