# Security Specification & Payload-First TDD

## 1. Data Invariants
1. **Room Ownership & Identity**: A `/rooms/{roomId}` document can only be created by an authenticated user (`request.auth != null`, including Firebase Anonymous Auth), with `hostUid == request.auth.uid`, `roomCode == roomId`, `status == 'open'`, `createdAt == request.time`, and `updatedAt == request.time`.
2. **No Room Scraping (`allow list` forbidden on `/rooms`)**: Guests join by exact `roomCode` via `get`; listing `/rooms` is explicitly denied (`allow list: if false;`) to prevent enumeration.
3. **Terminal Room Locking**: Once a room transitions to `status == 'closed'`, no further updates are permitted. Only the `hostUid` may close the room.
4. **Master Gate on `/rooms/{roomId}/peers/{peerId}`**: A signaling peer document may only be created if the parent room exists and has `status == 'open'`, and the incoming `hostUid` matches the parent room's `hostUid`.
5. **Tiered Peer Lifecycle**:
   - **Guest** creates peer doc with `guestUid == request.auth.uid`, `status in ['offering', 'relay']`, `answerSdp == ''`, `hostIce.size() == 0`, and bounded `guestIce.size() <= 24`.
   - **Host** answers peer doc (`status: 'offering' -> 'answered'`), setting `answerSdp` and `hostIce` without altering `guestUid`, `hostUid`, `roomCode`, `offerSdp`, or `createdAt`.
   - **Either Host or Guest** may close an active peer doc (`status -> 'closed'`), and once `'closed'`, further updates are blocked.
   - **List scoping**: `/rooms/{roomId}/peers` `list` is strictly restricted to documents where `resource.data.hostUid == request.auth.uid || resource.data.guestUid == request.auth.uid`.
6. **Strict Schema & Bounding**: All strings have explicit `.size()` caps, IDs match `^[a-zA-Z0-9_-]+$` (and room codes match `^[A-Z0-9]{4,8}$`), arrays are capped at `24` items, and shadow fields are blocked via `hasAll`/`hasOnly` on create and `affectedKeys().hasOnly(...)` on update.
7. **Unidirectional Relay Channels (`toHost` / `toGuest`)**: Guest connects via direct `'relay'` mode (or upgrades from P2P `'offering'`/`'answered'` to `'relay'`) and writes only to `channels/toHost` (`senderUid == guestUid`), while Host writes only to `channels/toGuest` (`senderUid == hostUid`). Channel `get` is authorized against the parent peer document's `hostUid`/`guestUid` (so listeners attach cleanly before the channel doc is created), both channels validate parent room `'open'` and parent peer `'relay'`, cap `events.size() <= 20` of native Maps, and deny `list` queries.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Be Denied)
1. **Unauthenticated Room Create**: `auth = null`, creating `/rooms/ABC123`.
2. **Guest UID Spoofing on Peer**: `auth.uid = 'anon1'`, creating `/rooms/ABC123/peers/p1` with `guestUid = 'anon2'`.
3. **Host UID Spoofing**: `auth.uid = 'userA'`, creating `/rooms/ABC123` with `hostUid = 'userB'`.
4. **Shadow Field Injection on Room**: Creating `/rooms/ABC123` with extra field `isAdmin: true`.
5. **Oversized Room Code / Path ID Poisoning**: Creating `/rooms/${'A'.repeat(200)}` or mismatched `roomCode != roomId`.
6. **Client Timestamp Forgery**: Creating `/rooms/ABC123` with client-supplied `createdAt` instead of `request.time`.
7. **Unauthorized Room Close**: `userB` attempting to update `userA`'s room `status` to `'closed'`.
8. **Mutating Closed Room**: Host attempting to re-open (`status = 'open'`) a room whose `existing().status == 'closed'`.
9. **Orphan / Closed-Room Peer Signaling**: Guest creating `/rooms/MISSING/peers/p1` or creating under a closed room.
10. **Host UID Mismatch on Peer Create**: Guest creating `/rooms/ABC123/peers/p1` with `hostUid != parentRoom.hostUid`.
11. **Guest Hijacking Host Answer**: Guest updating `/rooms/ABC123/peers/p1` to set `status = 'answered'` and `answerSdp`.
12. **Unbounded ICE Array / Value Poisoning**: Guest or Host sending `guestIce` with 25+ elements or non-string first element (`[123]`) or 1MB `offerSdp`.
