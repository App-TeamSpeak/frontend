# Runtime efficiency measurements

These checks measure avoidable state and room-snapshot work, not CPU, memory, latency, or real-browser performance.

## Frontend

Reproduce with:

```sh
pnpm exec vitest run src/domains/rooms/hooks/useRoomParticipants.test.tsx src/realtime/mediaTypes.test.ts src/components/RoomMediaPlayer.test.tsx src/pages/RoomPage.test.tsx
```

| Case | Before | After |
| --- | --- | --- |
| Identical participant snapshot | One extra hook render; participant array and rows recreated | No state setter call or extra render; array and row references preserved |
| Identical remote tracks | New per-user track map | Existing map reference preserved |
| Changed camera, microphone, screen, participant list, track, or label | Existing behavior | Focused tests verify the changed state and track still propagate |

The no-op render count was measured in `useRoomParticipants.test.tsx`: after initial mount and one participant update, a second equivalent snapshot must not increase the count. The same fixture asserts object identity. `RoomMediaPlayer` is memoized by its stable track and display props; its regression verifies track replacement and accessible-label changes remain visible.

## Backend Realtime

Reproduce with:

```sh
npm test -- src/realtime/room-media-presence.test.ts src/realtime/socket.test.ts
```

| Case | Before | After |
| --- | ---: | ---: |
| `announceMediaSnapshot` adapter room lookups, four connected participants | 7 | 1 |
| `announceMediaSnapshot` adapter room lookups, tested sizes 2 / 4 / 6 | Grew with repeated per-user aggregation and nested snapshots | 1 per operation at each size |
| `aggregate` revision side effect after an emitted snapshot at revision 1 | Revision became 2 without emitting another snapshot | Remains 1; next emitted snapshot becomes revision 2 |

The tests count adapter lookups and revision changes. The announcement now collects membership/session/media state once and aggregates from that capture; each loop remains proportional to room membership. The `room:media-sync` frequency, event order, payload shape, selected session, generation checks, and authorization paths are unchanged. No Firestore security subscription changed.

Neither suite measures wall-clock duration, CPU, or memory. The results demonstrate reduced allocations, renders, redundant room reads, and hidden revision increments only.
