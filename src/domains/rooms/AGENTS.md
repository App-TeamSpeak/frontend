# Room domain

- `hooks/useRoomParticipants.ts` owns participant state, snapshot reconciliation, profile hydration, and presence announcements.
- `realtime/participantEvents.ts` owns the four participant/media-state Socket.IO subscriptions and returns their cleanup function.
- `model/chatMessage.ts` owns the shared live message payload shape.
- `hooks/useRoomChat.ts` owns chat draft/send state, acknowledgements, message history, pagination, catch-up, de-duplication, scroll position, unread count, and local message announcements.
- `realtime/chatEvents.ts` owns the `chat:message` subscription guards and listener cleanup. Generic room access/revocation errors remain coordinated by the room session in `RoomPage.tsx`.
- `presentation/participantPresentation.ts` derives visible participant indicators and media tracks; keep it a projection without side effects.
- `presentation/RoomParticipant.ts` is the shared view type. Presentation components import it directly to avoid import cycles.
- Socket membership, provider lifecycle, media controls, and the chat form composition remain in `src/pages/RoomPage.tsx`; media implementations remain under `src/realtime/`.
- When changing entry/leave behavior, preserve session identity, snapshot revision ordering, single media ownership, and existing participants' unaffected sessions.
- When changing chat history, preserve identity/generation guards, cursor ordering, duplicate suppression, unread accounting, scroll restoration, and focus restoration.
- Focused regression: `src/pages/RoomPage.test.tsx`.
