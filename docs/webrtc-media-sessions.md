# Media sessions and negotiation contract (pending runtime validation)

## Presence and ownership

A room entry assigns `mediaSessionId = socket.id:roomGeneration`. The backend emits
`room:media-snapshot` with `roomId`, `sessions` (UID to elected media session),
`selfSessionId`, `media` (microphone/camera/sharing flags) and monotonic per-socket
`revision`. `room:media-sync` requests a fresh snapshot and media state. The frontend
reconciles every five seconds and after incremental presence/state events. Once the
session contract is active, incremental events trigger sync rather than overriding
the snapshot. Events during join are reconciled after acknowledgement.

The first active socket per UID owns media. Other tabs retain chat, stop local
captures, disable media controls and suppress the permission dialog. Closing the
owner elects the next tab on sync. It gains the controls without publishing phantom
media. Captures from a closed tab cannot be transferred between browser tabs:
camera/microphone still require permission in the new owner; screen capture always
requires the browser's native user gesture and selection. No automatic screen picker
is promised during ownership transfer.

## Signaling

Every signal includes `fromSessionId`, `toSessionId`, `connectionId`, `negotiationId`
(positive increasing integer within the connection) and `toUserId`. Only the lower
UID creates offers and replacement connections. Answers echo the offer's generation.
`webrtc:ice-restart-request` references the current connection/negotiation; `rebuild`
requests a full replacement by that same initiator. There is no concurrent Perfect
Negotiation mechanism.

Backend checks authenticated source, elected ownership, active target session and
current negotiation before acknowledging delivery. Offer generations register on the
initiator socket. Stale answers, candidates, rebuilds and retired connections are
rejected. Authorization failures retain existing error/ack handling. ICE routing
continues without per-candidate Firestore reads. An ack confirms routing, not receipt
of RTP or successful browser negotiation.

Frontend serializes operations per peer; SDP precedes buffered local candidates.
Candidates carry a negotiation ID and are checked against remote ICE ufrag. Only the
current/pending generation is buffered, capped at 256 candidates. Rollback followed
by a new offer advances the generation and clears the old candidate bucket. Duplicate
offers retransmit the answer; duplicate/late answers cannot replace a new offer.
Session replacement retires the old connection and its callbacks, listeners, timers
and candidates; other pairs remain intact. Local active tracks attach to each new
transceiver set. Automatic recovery allows three ICE attempts and two peer rebuilds;
media-loss recovery has a separate bounded budget, reset by a new remote session.

## Receipt and playback

The monitor samples each expected microphone, camera and screen independently every
five seconds through its receiver/transceiver stats. Video uses decoded frame progress
when available, otherwise RTP bytes. Missing, ended, muted or never-received expected
tracks become degraded after twenty seconds. Proven degradation triggers only that
peer's recovery. A previously received unmuted track without new packets is `quiet`:
silence/DTX and static images are not enough evidence to restart a healthy connection.
The UI exposes per-medium off/waiting/receiving/quiet/degraded status independently of
transport connected. Browser play rejection exposes player controls and retries on
unmute; it does not trigger ICE recovery. Stats API errors alone do not prove loss.

## Coordinated release and validation

This is a coordinated protocol change. Do not mix these clients with the old backend
or existing legacy media sessions. Use a maintenance window: drain active rooms,
release backend and frontend together, invalidate cached frontend assets, then require
all clients to reload/rejoin. Roll back both components together and drain/rejoin again.
If rolling deployment is required, protocol-version negotiation/bridging must be added
before release; this implementation does not provide it.

Typechecks and whitespace checks passed. Session/secondary-tab/late-answer regressions
are prepared, not executed. Existing test fixtures must emit the new session and
negotiation fields before runtime validation. No campaigns or Playwright were run.
TURN reachability, real autoplay/device behavior and native screen capture remain
unverified. This implementation is not a stability certification.
