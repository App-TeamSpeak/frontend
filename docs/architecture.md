# Frontend architecture map

`GLOSSARY.md` defines the domain terms. This page is a navigation map, not a second behavioral specification.

```mermaid
flowchart TD
  Routes[Routes] --> Pages[Page composition]
  Pages --> Profiles[Profile domain model]
  Pages --> Rooms[Room domain]
  Rooms --> Roster[useRoomParticipants]
  Rooms --> PresenceEvents[participantEvents]
  Rooms --> Chat[useRoomChat]
  Rooms --> ChatEvents[chatEvents]
  Rooms --> MediaControls[useRoomMediaControls]
  Rooms --> LifecycleLease[RoomLifecycleLease]
  Rooms --> RoomView[RoomPage composition]
  RoomView --> Socket[Socket.IO room events]
  RoomView --> Provider{Configured media provider}
  Provider --> Legacy[RoomMedia]
  Provider --> Metered[MeteredRoomMedia]
  Legacy --> MediaTypes[mediaTypes]
  Metered --> MediaTypes
  RoomView --> Chat
  Chat --> Api
  ChatEvents --> Socket
  Pages --> Api[REST adapter]
  Profiles --> Api
  Chat --> Api
  Api --> Firebase[Firebase identity]
  Legacy --> Playback[Room media presentation]
  Metered --> Playback
```

## Module ownership

| Concern | Entry point | Owns | Does not own |
| --- | --- | --- | --- |
| Participant state/presence | [`useRoomParticipants`](../src/domains/rooms/hooks/useRoomParticipants.ts), [`participantEvents`](../src/domains/rooms/realtime/participantEvents.ts) | Roster, profile hydration, presence announcements, participant/media-state Socket.IO subscriptions | Room join lifecycle or peer transport |
| Chat | [`useRoomChat`](../src/domains/rooms/hooks/useRoomChat.ts) | Draft/send state, acknowledgements, initial and older pages, catch-up, message de-duplication, unread count, scroll/focus restoration, incoming message projection | Socket ownership, generic room authorization errors, chat presentation |
| Chat event subscription | [`chatEvents`](../src/domains/rooms/realtime/chatEvents.ts) | `chat:message` room/session guards and listener cleanup | Room membership, sending, history state |
| Participant projection | [`participantPresentation`](../src/domains/rooms/presentation/participantPresentation.ts) | Visible indicators and live tracks derived from state | State updates or capture |
| Media controls | [`useRoomMediaControls`](../src/domains/rooms/hooks/useRoomMediaControls.ts) | Capture requests, camera/microphone/screen toggles, provider retry action, permission feedback, stale async result guard | Provider creation, membership, snapshot revisions, track ownership |
| Session validity | [`RoomLifecycleLease`](../src/domains/rooms/lifecycle/roomLifecycleLease.ts) | Mounted identity validity, join-attempt generation and stale callback rejection | Join/ACK barrier, authorization, snapshot reconciliation |
| Room lifecycle | [`RoomPage`](../src/pages/RoomPage.tsx) | Composition, join ordering, UI state, provider selection | Media protocol internals |
| Media providers | [`roomMedia`](../src/realtime/roomMedia.ts), [`meteredRoomMedia`](../src/realtime/meteredRoomMedia.ts) | Provider-specific capture, transport and cleanup | Room UI or REST authorization policy |
| Media contracts | [`mediaTypes`](../src/realtime/mediaTypes.ts) | Provider-neutral media kind and track types shared with capture utilities | Provider selection, transport, UI |
| Profile editing | [`profileDraft`](../src/domains/profiles/model/profileDraft.ts) | Draft normalization, validation and patch generation | Network requests or navigation |
| Playback | [`RoomMediaPlayer`](../src/components/RoomMediaPlayer.tsx), [`RoomPresentation`](../src/components/RoomPresentation.tsx), [`RoomParticipantGrid`](../src/components/RoomParticipantGrid.tsx) | Attaching and displaying remote tracks | Negotiation or room membership |

## Dependency rules and state ownership

- **Presentation:** `pages/` composes route views; `components/` renders reusable views. Both may depend on room/profile domain modules and explicit application hooks. They do not own REST parsing or Firebase policy.
- **Domain models and projections:** `domains/*/model` and `domains/*/presentation` may depend on domain types and pure utilities. They must not import Firebase, Socket.IO, browser media providers, or page modules.
- **Room application hooks:** `domains/rooms/hooks` own room feature state and may depend on the REST adapter (`services/api.ts`), Firebase identity, and realtime event ports where the feature needs them. Their room-facing interfaces should group state, elements, and actions rather than expose internal mutable refs individually.
- **Realtime adapters:** `domains/rooms/realtime` own event subscription and cleanup. They may depend on Socket.IO and shared room payload types, but not on page state or presentation.
- **Infrastructure:** `services/`, `firebase.ts`, and `realtime/` own external REST, Firebase, and media-provider interactions. They must not import from `pages/` or `components/`.

State follows the behavior that changes it: chat state is in `useRoomChat`; participant state is in `useRoomParticipants`; media capture/retry actions are in `useRoomMediaControls`; mounted-session identity and join-attempt freshness are in `RoomLifecycleLease`. Room membership, snapshot ordering, provider construction, track ownership, and resource cleanup remain in `RoomPage`, where authorization and session revisions serialize those transitions. Room join and snapshot ordering is documented in [`webrtc-media-sessions.md`](webrtc-media-sessions.md). Avoid moving state without updating ownership and focused tests.
