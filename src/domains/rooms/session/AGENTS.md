# Room session runtime

- `hooks/useRoomSession.ts` is the page-facing interface: `{ roomId, account }` in; grouped room, connection, presence, media, chat, UI and action facets out. It allocates private React refs for the runtime/control bridge but does not expose them, Socket.IO instances, or media adapters through the interface.
- `roomSessionRuntime.ts` owns room loading, the Socket.IO connection, join timers, event queues/listeners, provider instances, token requests, session reconciliation, retained tracks, and teardown. This is the only module that should create or close `RoomMedia` or `MeteredRoomMedia` for a room session.
- Commit membership only when the socket is connected, the `room:join` acknowledgement succeeds, and the matching `room:joined` event is present. Preserve media arriving during that barrier until the session can safely consume it.
- Accept only increasing safe snapshot revisions. The snapshot selects the single media-session owner; only that session may publish. Never adopt retained tracks for a different session identity.
- A transient Socket.IO disconnect must preserve a healthy MeteredPeer session. Full leave, identity replacement, authorization revocation, or unmount invalidates callbacks, closes listeners/timers/providers, and releases owned or retained tracks according to existing behavior.
- Keep `useRoomChat`, `useRoomParticipants`, `useRoomMediaControls`, and `RoomLifecycleLease` as the owners of their existing responsibilities. Do not bind their listeners twice or duplicate their stale-operation guards.
- Dependencies: room REST API, Firebase Auth identity, Socket.IO, room chat/participant hooks, media-provider adapters. Do not import presentation components or modify backend contracts here.
- Focused lifecycle and provider regressions: `src/pages/RoomPage.test.tsx`; control regressions: `src/domains/rooms/hooks/useRoomMediaControls.test.tsx`; attempt freshness: `src/domains/rooms/lifecycle/roomLifecycleLease.test.ts`.
