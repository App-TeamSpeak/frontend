# Media sessions and negotiation contract

## Presence and ownership

A new room entry assigns `mediaSessionId = socket.id:roomGeneration`. After a
transient Socket.IO disconnect, a still-valid detached media lease may resume its
existing logical `mediaSessionId` when the reconnect presents the lease's original
session proof. The socket identity and room generation still advance, so stale
socket events remain fenced; a re-entry without a valid detached lease creates a
new media session identity. The backend emits
`room:media-snapshot` with `roomId`, `sessions` (UID to elected media session),
`selfSessionId`, `media` (microphone/camera/sharing flags) and monotonic per-socket
`revision`. `room:media-sync` requests a fresh snapshot and media state. The frontend
reconciles every five seconds and after incremental presence or media state events.
Once the session contract is active, participant joins and departures and state
updates carrying `fromSessionId` trigger sync. Realtime also replays aggregated
`media:state` and `screen:state` without `fromSessionId` after each sync response.
The snapshot already contains those values, so the replays do not request another
sync. Events during join are reconciled after acknowledgement.

The first active socket per UID owns media. Other tabs retain chat, stop local
captures, disable media controls and suppress the permission dialog. Closing the
owner elects the next tab on sync. It gains the controls without publishing phantom
media. Captures from a closed tab cannot be transferred between browser tabs:
camera/microphone still require permission in the new owner; screen capture always
requires the browser's native user gesture and selection. No automatic screen picker
is promised during ownership transfer.

## Legacy signaling

Every signal includes `fromSessionId`, `toSessionId`, `connectionId`, `negotiationId`
(positive increasing integer within the connection) and `toUserId`. Only the lower
UID creates offers and replacement connections. Answers echo the offer's generation.
`webrtc:ice-restart-request` references the current connection/negotiation; `rebuild`
requests a full replacement by that same initiator. There is no concurrent Perfect
Negotiation mechanism.

Backend checks authenticated source, elected ownership, active target session and
current negotiation before acknowledging delivery. Offer generations register on the
initiator socket. Stale answers, candidates, rebuilds and retired connections are
rejected. Peer-scoped rejections return the existing error in the event ack. Clients
omitting the ack receive the existing error event. Loss of
room or account authorization still emits the connection-wide error. ICE routing
continues without per-candidate Firestore reads. An ack confirms routing, not receipt
of RTP or successful browser negotiation.

Frontend serializes operations per peer; SDP precedes buffered local candidates.
Candidates carry a negotiation ID and are checked against remote ICE ufrag. Only the
current/pending generation is buffered, capped at 256 candidates. Rollback followed
by a new offer advances the generation and clears the old candidate bucket. Retries
use the original transmitted SDP for that generation. Duplicate offers retransmit
the saved answer; duplicate/late answers cannot replace a new offer.
Session replacement retires the old connection and its callbacks, listeners, timers
and candidates; other pairs remain intact. Local active tracks attach to each new
transceiver set. Automatic recovery allows three ICE attempts and two peer rebuilds;
media-loss recovery has a separate bounded budget, reset by a new remote session.

## MeteredPeer signaling and playback

Metered handles peer signaling and supplies browser ICE configuration. Socket.IO
handles room authorization, presence and declared media states. After the join
barrier, Metered state publications are coalesced and wait for the server's ack.
Renewals use the session and proof associated with that manager, including during
a transient Socket.IO disconnect. A live received track can mount a player while
the browser reports it muted; the player can retry playback on unmute.
Capture controls for the owner become available after Metered joins, so the
browser's screen picker can open while the initiating user gesture is active.

To sample a room in a test browser, run
`sessionStorage.setItem('teamspeak.av-diagnostics', '1')` in the console and
reload. Filter console output to `[TeamSpeak A/V]`. Records use per-tab aliases and
include 10-second samples of ICE, the selected pair, RTP counters, and track state,
plus signaling transitions, peer events and token/state-ack outcomes. The negotiation
number counts locally observed offers on each connection. Counter deltas are comparable within
the same peer, connection, and media section. Enable sampling in both test tabs and
match their `pairCorrelation` values to compare the two directions of the same DTLS
connection. The browser derives this 16-digit hexadecimal alias from the sorted
certificate fingerprints with SHA-256, stores only the alias for the connection,
and recomputes it when the peer connection is replaced. A replacement that uses
new certificates gets a new alias. Samples omit the alias when certificate stats
or Web Crypto are unavailable, or when transports identify different certificate
pairs. Remove the storage key and reload to stop. Logs omit candidate addresses,
tokens, SDP, and the certificate fingerprints and identifiers.

## Legacy receipt monitor

The monitor samples each expected microphone, camera and screen independently every
five seconds through its receiver/transceiver stats. Video uses decoded frame progress
when available, otherwise RTP bytes. Missing, ended, muted or never-received expected
tracks become degraded after twenty seconds. Proven degradation triggers only that
peer's recovery. A previously received unmuted track without new packets is `quiet`:
silence/DTX and static images are not enough evidence to restart a healthy connection.
The UI exposes per-medium off/waiting/receiving/quiet/degraded status independently of
transport connected. Browser play rejection exposes player controls and retries on
unmute; it does not trigger ICE recovery. Stats API errors alone do not prove loss.

## Release compatibility

The Sprint 5 stability fixes preserve the current Socket.IO event names, payloads
and join order. Release Realtime first, then the frontend with the same provider
setting. Test both patched clients when enabling the legacy fallback, since an older
client still uses browser-mutated SDP during retries. Clients and servers from
before the session contract require a separate coordinated migration.
