# Frontend guide

## Domain map and entry points

- `src/pages/`: route composition. Main entry points are `RoomPage.tsx`, `ProfilePage.tsx`, `DashboardPage.tsx`, and `AuthPages.tsx`.
- `src/domains/profiles/model/`: profile draft, validation, avatar URL rules.
- `src/domains/rooms/presentation/`: participant view projection and shared participant types.
- `src/domains/rooms/model/`: shared room chat payload types.
- `src/domains/rooms/hooks/`: participant membership state and chat lifecycle.
- `src/domains/rooms/realtime/`: participant and chat Socket.IO event subscriptions with explicit cleanup.
- `src/realtime/`: room media providers and realtime media transport. See [`docs/webrtc-media-sessions.md`](docs/webrtc-media-sessions.md).
- `src/services/api.ts` and `src/firebase.ts`: REST and Firebase adapters.
- [`GLOSSARY.md`](GLOSSARY.md): canonical domain terms.

## Change map

- Camera, microphone, and screen controls: `src/domains/rooms/hooks/useRoomMediaControls.ts`; provider selection, session ownership, reconciliation, and lifecycle: `src/domains/rooms/session/roomSessionRuntime.ts`; provider adapters: `src/realtime/roomMedia.ts` and `src/realtime/meteredRoomMedia.ts`.
- Remote audio/video/screen playback: `src/components/RoomMediaPlayer.tsx`, `src/components/RoomPresentation.tsx`, `src/components/RoomParticipantGrid.tsx`.
- Chat state, pagination, catch-up, sending acknowledgements, and live-message projection: `src/domains/rooms/hooks/useRoomChat.ts`; Socket.IO receipt and cleanup: `src/domains/rooms/realtime/chatEvents.ts`.
- Chat form composition and generic room access errors: `src/pages/RoomPage.tsx`; ordering and formatting rules: `src/utils/chatHistory.ts` and `src/utils/chatScroll.ts`; REST adapter: `src/services/api.ts`.
- Participant presence: `src/domains/rooms/hooks/useRoomParticipants.ts`, `src/domains/rooms/realtime/participantEvents.ts`, and `src/realtime/roomMedia.ts`.
- Room permissions and session events: `src/domains/rooms/hooks/useRoomSession.ts` and `src/domains/rooms/session/roomSessionRuntime.ts`, plus the Realtime Socket.IO contract; preserve the ordering documented in `docs/webrtc-media-sessions.md`.
- Profile editing: `src/pages/ProfilePage.tsx`, `src/domains/profiles/model/profileDraft.ts`, and `src/services/auth.ts`.
- Room create/edit/delete: `src/pages/RoomCreation.tsx`, `src/pages/DashboardPage.tsx`, and `src/components/RoomManagementDialog.tsx`.

## Conventions and invariants

- Keep page modules as composition; place domain state and rules in the owning `src/domains/<domain>/` module.
- Keep external provider work behind `src/services/`, `src/firebase.ts`, or `src/realtime/` adapters.
- Do not change media provider selection, room authorization, media ownership, screen capture gestures, or cleanup as part of structural work.
- One media session owns publication per account and room. Media state announcements do not prove remote receipt.
- Preserve chat message de-duplication, pagination cursors, scroll restoration, and retry guards.
- Preserve accessible labels, focus restoration, responsive classes, and live announcements.
- Do not add a state library or a second media engine.

## Validation

- `pnpm exec vitest run src/pages/RoomPage.test.tsx src/pages/ProfilePage.test.tsx`
- `pnpm lint`
- `pnpm build`
- `git diff --check`

Run only the suites that cover the changed domain while iterating; use CI for the full suite.

## Specialized instructions

- [`src/domains/rooms/AGENTS.md`](src/domains/rooms/AGENTS.md)
- [`src/realtime/AGENTS.md`](src/realtime/AGENTS.md)
- [`docs/webrtc-media-sessions.md`](docs/webrtc-media-sessions.md)
- [`docs/sprint-2-integration.md`](docs/sprint-2-integration.md)
- [`docs/architecture.md`](docs/architecture.md)
- [`docs/agent-navigation.md`](docs/agent-navigation.md)
