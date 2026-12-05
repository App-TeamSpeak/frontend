# Room domain

- `hooks/useRoomParticipants.ts` owns participant state, snapshot reconciliation, profile hydration, and presence announcements.
- `realtime/participantEvents.ts` owns the four participant/media-state Socket.IO subscriptions and returns their cleanup function.
- `model/chatMessage.ts` owns the shared live message payload shape.
- `hooks/useRoomChat.ts` owns chat draft/send state, acknowledgements, message history, pagination, catch-up, de-duplication, scroll position, unread count, and local message announcements.
- `realtime/chatEvents.ts` owns the `chat:message` subscription guards and listener cleanup. Generic room access/revocation errors remain coordinated by the room session in `RoomPage.tsx`.
- `hooks/useRoomMediaControls.ts` owns device requests, media toggles, retry actions, permission feedback, and stale capture-result guards. It uses the currently active provider session through a narrow interface; provider construction, session ownership, snapshot reconciliation, and resource transfer remain coordinated with room membership in `RoomPage.tsx`.
- `lifecycle/roomLifecycleLease.ts` owns mounted-session identity validity and join-attempt freshness. The Socket.IO join barrier and its authorization/snapshot effects stay in `RoomPage.tsx` because they must commit together with provider and roster reconciliation.
- `presentation/participantPresentation.ts` derives visible participant indicators and media tracks; keep it a projection without side effects.
- `presentation/RoomParticipant.ts` is the shared view type. Presentation components import it directly to avoid import cycles.
- Socket membership, join/ack/snapshot ordering, provider lifecycle, and the chat form composition remain in `src/pages/RoomPage.tsx`. Keep membership and provider ownership transitions together: authorization and snapshot revision checks determine whether local tracks may be retained or released. User-triggered capture/retry behavior lives in `hooks/useRoomMediaControls.ts`; provider implementations remain under `src/realtime/`.
- When changing entry/leave behavior, preserve session identity, snapshot revision ordering, single media ownership, and existing participants' unaffected sessions.
- When changing chat history, preserve identity/generation guards, cursor ordering, duplicate suppression, unread accounting, scroll restoration, and focus restoration.
- Focused regression: `src/pages/RoomPage.test.tsx`.
