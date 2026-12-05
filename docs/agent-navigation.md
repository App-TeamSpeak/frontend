# Agent task navigation

This compares the focused source surface for representative changes. Counts are files and source lines to inspect in the normal path, not token measurements. Integration ordering may still require `RoomPage` and the named regression test.

| Task | Before phase II | After phase II | Entry point and regression |
| --- | --- | --- | --- |
| Reconcile participant join/leave and profile hydration | `RoomPage.tsx` (1,296-line page; participant add/profile/socket handlers were inline) + `RoomPage.test.tsx` | `useRoomParticipants.ts` (178 lines) + `participantEvents.ts` (82 lines) + `RoomPage.tsx` snapshot/provider composition + `RoomPage.test.tsx` | Start at [`useRoomParticipants`](../src/domains/rooms/hooks/useRoomParticipants.ts) and [`participantEvents`](../src/domains/rooms/realtime/participantEvents.ts); check `RoomPage.test.tsx` presence cases. Snapshot/provider order remains in `RoomPage`. |
| Change participant indicators/tracks | `RoomPage.tsx` projection + room presentation component cycle | `participantPresentation.ts` (65 lines), `RoomParticipant.ts` (14 lines), and consuming presentation modules | Start at [`participantPresentation`](../src/domains/rooms/presentation/participantPresentation.ts); regression: `RoomPage.test.tsx`. |
| Change profile draft validation/patch rules | `ProfilePage.tsx` (271-line component contained draft helpers) + `ProfileAvatar.tsx` | `profileDraft.ts` (52 lines), `avatarUrl.ts` (5 lines), page callsite; regression: `ProfilePage.test.tsx` | Start at [`profileDraft`](../src/domains/profiles/model/profileDraft.ts). |
| Change room membership ordering or provider lifecycle | `RoomPage.tsx` | Still `RoomPage.tsx` (1,194 lines), the relevant provider adapter, and `RoomPage.test.tsx` | Entry: `RoomPage.tsx` and `webrtc-media-sessions.md`. This is not yet localized enough; continue the room lifecycle decomposition before claiming the page is small. |

The roster extraction localizes participant state and profile hydration, but did not remove the need to inspect the room coordinator for event ordering. No reduction in tokens is claimed or measured.
