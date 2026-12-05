# Room domain

- `hooks/useRoomParticipants.ts` owns participant state, snapshot reconciliation, profile hydration, and presence announcements.
- `realtime/participantEvents.ts` owns the four participant/media-state Socket.IO subscriptions and returns their cleanup function.
- `model/chatMessage.ts` owns the shared live message payload shape.
- `hooks/useRoomChat.ts` owns chat draft/send state, acknowledgements, message history, pagination, catch-up, de-duplication, scroll position, unread count, and local message announcements.
- `realtime/chatEvents.ts` owns the `chat:message` subscription guards and listener cleanup. Generic room access/revocation errors are coordinated by `session/roomSessionRuntime.ts`.
- `hooks/useRoomMediaControls.ts` owns device requests, media toggles, retry actions, permission feedback, and stale capture-result guards. It uses the currently active provider session through a narrow interface; provider construction, session ownership, snapshot reconciliation, and resource transfer are owned by `session/roomSessionRuntime.ts`.
- `hooks/useRoomSession.ts` is the room-facing interface. Callers provide `{ roomId, account }` and receive grouped room, connection, presence, media, chat, UI, and action facets; it does not expose sockets, provider objects, or lifecycle refs.
- `session/roomSessionRuntime.ts` owns room loading and the Socket.IO session, including authorization, the connect + join ACK + `room:joined` barrier, revisioned media snapshots, provider creation and reconciliation, token requests, track transfer, reconnect behavior, and cleanup. Keep this ordering together because each decision depends on the current Account identity and media-session owner.
- `lifecycle/roomLifecycleLease.ts` owns mounted-session identity validity and join-attempt freshness. The runtime uses it to reject callbacks from prior attempts.
- `presentation/participantPresentation.ts` derives visible participant indicators and media tracks; keep it a projection without side effects.
- `presentation/RoomParticipant.ts` is the shared view type. Presentation components import it directly to avoid import cycles.
- `src/pages/RoomPage.tsx` composes presentation and binds UI actions through `useRoomSession`; it must not import Socket.IO, media provider implementations, or session refs. The session runtime owns membership and provider lifecycle; `useRoomMediaControls` owns capture/retry policy; provider implementations remain under `src/realtime/`.
- When changing entry/leave behavior, preserve session identity, snapshot revision ordering, single media ownership, and existing participants' unaffected sessions.
- When changing chat history, preserve identity/generation guards, cursor ordering, duplicate suppression, unread accounting, scroll restoration, and focus restoration.
- Focused regressions: `src/pages/RoomPage.test.tsx`, `hooks/useRoomMediaControls.test.tsx`, and `lifecycle/roomLifecycleLease.test.ts`.
