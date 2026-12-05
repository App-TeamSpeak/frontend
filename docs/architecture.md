# Frontend architecture map

`GLOSSARY.md` defines the domain terms. This page is a navigation map, not a second behavioral specification.

```mermaid
flowchart TD
  Routes[Routes] --> Pages[Page composition]
  Pages --> Profiles[Profile domain model]
  Pages --> Rooms[Room domain]
  Rooms --> Roster[useRoomParticipants]
  Rooms --> PresenceEvents[participantEvents]
  Rooms --> ChatHistory[useRoomChatHistory]
  Rooms --> ChatEvents[chatEvents]
  Rooms --> RoomView[RoomPage composition]
  RoomView --> Socket[Socket.IO room events]
  RoomView --> Provider{Configured media provider}
  Provider --> Legacy[RoomMedia]
  Provider --> Metered[MeteredRoomMedia]
  RoomView --> Chat[Chat composition and send acknowledgements]
  ChatHistory --> Api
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
| Chat history | [`useRoomChatHistory`](../src/domains/rooms/hooks/useRoomChatHistory.ts) | Initial and older pages, catch-up, message de-duplication, unread count, scroll/focus restoration, incoming message projection | Socket ownership, send acknowledgements, chat presentation |
| Chat event subscription | [`chatEvents`](../src/domains/rooms/realtime/chatEvents.ts) | `chat:message` room/session guards and listener cleanup | Room membership, sending, history state |
| Participant projection | [`participantPresentation`](../src/domains/rooms/presentation/participantPresentation.ts) | Visible indicators and live tracks derived from state | State updates or capture |
| Room lifecycle | [`RoomPage`](../src/pages/RoomPage.tsx) | Composition, join ordering, UI state, provider selection | Media protocol internals |
| Media providers | [`roomMedia`](../src/realtime/roomMedia.ts), [`meteredRoomMedia`](../src/realtime/meteredRoomMedia.ts) | Provider-specific capture, transport and cleanup | Room UI or REST authorization policy |
| Profile editing | [`profileDraft`](../src/domains/profiles/model/profileDraft.ts) | Draft normalization, validation and patch generation | Network requests or navigation |
| Playback | [`RoomMediaPlayer`](../src/components/RoomMediaPlayer.tsx), [`RoomPresentation`](../src/components/RoomPresentation.tsx), [`RoomParticipantGrid`](../src/components/RoomParticipantGrid.tsx) | Attaching and displaying remote tracks | Negotiation or room membership |

Room join and snapshot ordering is documented in [`webrtc-media-sessions.md`](webrtc-media-sessions.md). `RoomPage` still owns room/socket and provider lifecycles, media controls, and send acknowledgement coordination; those remain the largest locality gaps. Avoid moving state across modules without updating its owner and focused tests.
