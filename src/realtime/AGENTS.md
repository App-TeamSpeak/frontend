# Realtime media guide

- `roomMedia.ts` is the legacy WebRTC adapter; `meteredRoomMedia.ts` is the MeteredPeer adapter. `RoomPage` selects exactly one provider from configuration.
- Do not add signaling, SDP, ICE, peer rebuilding, or a second media engine to UI modules.
- Camera, microphone, and screen tracks are independent. Screen capture starts only from a user gesture.
- Preserve media-session ownership, authorization checks, retained-track transfer, reconnect behavior, and cleanup. Do not equate a declared media state with successful remote reception.
- Socket.IO carries room authorization, presence, chat, and (legacy provider only) signaling. The media transport can outlive transient chat disconnects as defined by the existing adapter.
- Read [`../docs/webrtc-media-sessions.md`](../docs/webrtc-media-sessions.md) before changing session lifecycle or signaling order.
- `mediaTypes.ts` owns media-kind and local/remote track shapes shared between the media adapters and capture utilities. Keep these provider-neutral types out of the `RoomMedia` implementation module to avoid reverse imports.
- Focused regressions: `roomMedia.test.ts`, `meteredRoomMedia.test.ts`, and `RoomPage.test.tsx`.
