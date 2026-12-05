# Room domain

- `hooks/useRoomParticipants.ts` owns participant state, snapshot reconciliation, profile hydration, and presence announcements.
- `realtime/participantEvents.ts` owns the four participant/media-state Socket.IO subscriptions and returns their cleanup function.
- `presentation/participantPresentation.ts` derives visible participant indicators and media tracks; keep it a projection without side effects.
- `presentation/RoomParticipant.ts` is the shared view type. Presentation components import it directly to avoid import cycles.
- Socket membership and signaling remain coordinated by `src/pages/RoomPage.tsx`; media implementations remain under `src/realtime/`.
- When changing entry/leave behavior, preserve session identity, snapshot revision ordering, single media ownership, and existing participants' unaffected sessions.
- Focused regression: `src/pages/RoomPage.test.tsx`.
