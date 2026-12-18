import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import {
  MultiplayerRoomManager,
  type RoomSocket,
} from '../../server/roomManager.ts';
import {
  db,
  ensureFirebaseSignedIn,
  formatWebViewHint,
  handleFirestoreError,
  OperationType,
} from '../firebase';
import type {
  ClientToServerMessage,
  ServerToClientMessage,
  SyncedMonsterState,
} from './types';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];
const MAX_ICE_CANDIDATES = 24;
const RELAY_JOIN_TIMEOUT_MS = 12_000;
const MAX_RELAY_EVENTS_PER_BATCH = 20;
const MAX_RELAY_CRITICAL_EVENTS = 19;
const MAX_RELAY_MONSTERS_PER_SNAPSHOT = 65;
const RELAY_CRITICAL_RETENTION_MS = 6500;
const HOST_RELAY_SNAPSHOT_INTERVAL_MS = 100;
const HOST_RELAY_CRITICAL_INTERVAL_MS = 25;
const GUEST_RELAY_SYNC_INTERVAL_MS = 100;
const GUEST_RELAY_CRITICAL_INTERVAL_MS = 25;
const FIRESTORE_OP_TIMEOUT_MS = 8000;
const HEARTBEAT_INTERVAL_MS = 6000;
const PEER_OFFLINE_TIMEOUT_MS = 20_000;
const LIVENESS_CHECK_INTERVAL_MS = 3000;
const DIRECT_RELAY_OFFER_SDP = 'relay-direct-v1';

function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function generateRoomCode(): string {
  let code = '';
  for (let i = 0; i < 6; i++) {
    code +=
      ROOM_CODE_ALPHABET[
        Math.floor(Math.random() * ROOM_CODE_ALPHABET.length)
      ];
  }
  return code;
}

function generatePeerId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().replace(/[^a-zA-Z0-9_-]/g, '');
  }
  return (
    Math.random().toString(36).slice(2, 12) +
    Math.random().toString(36).slice(2, 12)
  );
}

function sanitizeHostName(raw: string): string {
  const clean = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 18);
  return clean || 'Lãng Khách';
}

function sanitizeRoomCode(raw: string): string {
  return String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

function serializeCandidate(candidate: RTCIceCandidate): string | null {
  try {
    const json = JSON.stringify(candidate.toJSON());
    if (json.length > 1024) return null;
    return json;
  } catch {
    return null;
  }
}

function parseCandidate(raw: unknown): RTCIceCandidateInit | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 1024) {
    return null;
  }
  try {
    return JSON.parse(raw) as RTCIceCandidateInit;
  } catch {
    return null;
  }
}

type RelayWireEvent = Record<string, unknown> & {
  type: string;
  eid: number;
};

interface PendingRelayEventItem {
  eid: number;
  wire: RelayWireEvent;
  sentAt: number | null;
  sticky?: boolean;
}

function stripUndefined(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const arr: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      const cleaned = stripUndefined(value[i]);
      if (cleaned !== undefined) {
        arr.push(cleaned);
      }
    }
    return arr;
  }
  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined) continue;
    const cleaned = stripUndefined(v);
    if (cleaned !== undefined) {
      out[k] = cleaned;
    }
  }
  return out;
}

function encodeRelayEvent(
  msg: ClientToServerMessage | ServerToClientMessage,
  eid: number
): RelayWireEvent {
  const base = stripUndefined(msg) as Record<string, unknown>;
  if ('alliances' in base && Array.isArray(base.alliances)) {
    base.alliances = base.alliances
      .filter((pair): pair is [string, string] => Array.isArray(pair) && pair.length >= 2)
      .map((pair) => ({ a: String(pair[0]), b: String(pair[1]) }));
  }
  base.eid = eid;
  return base as RelayWireEvent;
}

function decodeRelayEvent<T extends ClientToServerMessage | ServerToClientMessage>(
  raw: unknown
): { eid: number; msg: T } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  if (
    typeof source.type !== 'string' ||
    source.type.length === 0 ||
    typeof source.eid !== 'number' ||
    !Number.isFinite(source.eid)
  ) {
    return null;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(source)) {
    if (k === 'eid') continue;
    copy[k] = v;
  }
  if ('alliances' in copy && Array.isArray(copy.alliances)) {
    const tuples: [string, string][] = [];
    for (const item of copy.alliances) {
      if (Array.isArray(item) && item.length >= 2) {
        tuples.push([String(item[0]), String(item[1])]);
      } else if (item && typeof item === 'object') {
        const pairObj = item as Record<string, unknown>;
        if (typeof pairObj.a === 'string' && typeof pairObj.b === 'string') {
          tuples.push([pairObj.a, pairObj.b]);
        }
      }
    }
    copy.alliances = tuples;
  }
  return { eid: source.eid, msg: copy as T };
}

function computeSnapshotSignature(
  msg: Extract<ServerToClientMessage, { type: 'world:snapshot' }>
): string {
  const playerPart = msg.players
    .map(
      (p) =>
        `${p.id}:${Math.round(p.x)}:${Math.round(p.y)}:${p.facing}:${p.isMoving ? 1 : 0}:${p.hp}:${p.shieldHp}:${p.dead ? 1 : 0}`
    )
    .join(',');
  const monsterPart = msg.monsters
    .map(
      (m) =>
        `${m.id}:${Math.round(m.x)}:${Math.round(m.y)}:${m.hp}:${m.aiState}:${m.dead ? 1 : 0}`
    )
    .join(',');
  return `${msg.worldId}|${playerPart}|${monsterPart}`;
}

function computePlayerSyncSignature(
  msg: Extract<ClientToServerMessage, { type: 'player:sync' }>
): string {
  return `${msg.worldId}|${Math.round(msg.x)}|${Math.round(msg.y)}|${msg.facing}|${msg.isMoving ? 1 : 0}|${msg.level}|${Math.round(msg.maxHp)}|${Math.round(msg.shieldHp)}|${msg.kills}|${Math.round(msg.attackDamage)}|${Math.round(msg.defensePct)}`;
}

function trimMonstersForGuest(
  monsters: SyncedMonsterState[],
  guestX: number,
  guestY: number,
  hasGuestPos: boolean
): SyncedMonsterState[] {
  if (monsters.length <= MAX_RELAY_MONSTERS_PER_SNAPSHOT) {
    return monsters;
  }
  if (!hasGuestPos) {
    return monsters.slice(0, MAX_RELAY_MONSTERS_PER_SNAPSHOT);
  }
  return monsters
    .slice()
    .sort(
      (a, b) =>
        Math.hypot(a.x - guestX, a.y - guestY) -
        Math.hypot(b.x - guestX, b.y - guestY)
    )
    .slice(0, MAX_RELAY_MONSTERS_PER_SNAPSHOT);
}

function buildRelayBatch(
  recentEvents: PendingRelayEventItem[],
  latestTailWire: RelayWireEvent | null
): RelayWireEvent[] {
  const now = Date.now();
  const kept: PendingRelayEventItem[] = [];
  for (let i = 0; i < recentEvents.length; i++) {
    const item = recentEvents[i];
    if (
      item.sentAt === null ||
      item.sticky ||
      now - item.sentAt <= RELAY_CRITICAL_RETENTION_MS
    ) {
      kept.push(item);
    }
  }
  while (kept.length > MAX_RELAY_CRITICAL_EVENTS) {
    const nonStickyIdx = kept.findIndex((item) => !item.sticky);
    kept.splice(nonStickyIdx >= 0 ? nonStickyIdx : 0, 1);
  }
  recentEvents.length = 0;
  recentEvents.push(...kept);

  const batch: RelayWireEvent[] = kept.map((item) => item.wire);
  if (latestTailWire && batch.length < MAX_RELAY_EVENTS_PER_BATCH) {
    batch.push(latestTailWire);
  }
  return batch.slice(0, MAX_RELAY_EVENTS_PER_BATCH);
}

export interface FirebaseRtcCallbacks {
  onMessage: (msg: ServerToClientMessage) => void;
  onClose: () => void;
  onError: (message: string) => void;
}

interface HostPeerEntry {
  peerId: string;
  pc: RTCPeerConnection;
  socket: RoomSocket | null;
  appliedGuestIceCount: number;
  hostIce: string[];
  answered: boolean;
  switchedToRelay: boolean;
}

interface HostRelayPeerEntry {
  peerId: string;
  roomCode: string;
  hostUid: string;
  guestUid: string;
  socket: RoomSocket;
  toHostUnsub: Unsubscribe | null;
  lastProcessedGuestEid: number;
  lastGuestX: number;
  lastGuestY: number;
  hasGuestPos: boolean;
  nextEid: number;
  seq: number;
  channelCreated: boolean;
  recentEvents: PendingRelayEventItem[];
  pendingSnapshot: Extract<ServerToClientMessage, { type: 'world:snapshot' }> | null;
  lastFlushedSnapshotSig: string | null;
  dirtyCritical: boolean;
  dirtySnapshot: boolean;
  flushTimer: number | null;
  flushing: boolean;
  flushAgain: boolean;
  lastFlushStartAt: number;
  lastInboundAt: number;
  lastOutboundAt: number;
  closed: boolean;
}

export class FirebaseRtcSession {
  private readonly callbacks: FirebaseRtcCallbacks;
  private closed = false;
  private role: 'host' | 'guest' | null = null;
  private roomCode: string | null = null;

  // Host state
  private roomManager: MultiplayerRoomManager | null = null;
  private hostLoopSocket: RoomSocket | null = null;
  private hostTickId: number | null = null;
  private hostPeersUnsub: Unsubscribe | null = null;
  private readonly hostPeers = new Map<string, HostPeerEntry>();
  private readonly hostRelayPeers = new Map<string, HostRelayPeerEntry>();

  // Guest state
  private guestPeerUnsub: Unsubscribe | null = null;
  private guestPeerId: string | null = null;
  private guestHostUid: string | null = null;
  private guestUid: string | null = null;
  private guestPendingQueue: ClientToServerMessage[] = [];

  // Guest Firestore relay state
  private guestRelayActive = false;
  private guestToGuestUnsub: Unsubscribe | null = null;
  private guestRelayJoinTimer: number | null = null;
  private guestRelayLastHostEid = 0;
  private guestRelayNextEid = 0;
  private guestRelaySeq = 0;
  private guestRelayChannelCreated = false;
  private guestRelayRecentEvents: PendingRelayEventItem[] = [];
  private guestRelayPendingSync: Extract<
    ClientToServerMessage,
    { type: 'player:sync' }
  > | null = null;
  private guestRelayLastFlushedSyncSig: string | null = null;
  private guestRelayDirtyCritical = false;
  private guestRelayDirtySync = false;
  private guestRelayFlushTimer: number | null = null;
  private guestRelayFlushing = false;
  private guestRelayFlushAgain = false;
  private guestRelayLastFlushStartAt = 0;
  private guestRelayLastInboundAt = 0;
  private guestRelayLastOutboundAt = 0;
  private guestLastSyncMsg: Extract<
    ClientToServerMessage,
    { type: 'player:sync' }
  > | null = null;
  private livenessTimerId: number | null = null;
  private unloadCleanupHandler: (() => void) | null = null;

  constructor(callbacks: FirebaseRtcCallbacks) {
    this.callbacks = callbacks;
  }

  isClosed(): boolean {
    return this.closed;
  }

  isOpen(): boolean {
    if (this.closed) return false;
    if (this.role === 'host') {
      return this.roomManager !== null && this.hostLoopSocket !== null;
    }
    if (this.role === 'guest') {
      return this.guestRelayActive;
    }
    return false;
  }

  async prepare(): Promise<void> {
    await ensureFirebaseSignedIn();
  }

  async send(msg: ClientToServerMessage): Promise<void> {
    if (this.closed) return;

    if (msg.type === 'room:create' && this.role === null) {
      await this.startHostRoom(msg);
      return;
    }

    if (msg.type === 'room:join' && this.role === null) {
      await this.startGuestJoin(msg);
      return;
    }

    if (msg.type === 'room:leave') {
      this.close(true);
      return;
    }

    if (this.role === 'host' && this.roomManager && this.hostLoopSocket) {
      this.roomManager.handleMessage(this.hostLoopSocket, JSON.stringify(msg));
      return;
    }

    if (this.role === 'guest') {
      if (this.guestRelayActive) {
        this.enqueueGuestRelayMessage(msg);
        return;
      }
      this.guestPendingQueue.push(msg);
    }
  }

  private async startHostRoom(
    msg: Extract<ClientToServerMessage, { type: 'room:create' }>
  ): Promise<void> {
    const user = await ensureFirebaseSignedIn();
    if (this.closed) return;

    const hostName = sanitizeHostName(msg.playerName);
    const worldId =
      msg.worldId === 'summer' ||
      msg.worldId === 'autumn' ||
      msg.worldId === 'winter'
        ? msg.worldId
        : 'spring';

    let chosenCode = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const candidate = generateRoomCode();
      const checkPath = `rooms/${candidate}`;
      try {
        const snap = await withTimeout(
          getDoc(doc(db, 'rooms', candidate)),
          3500,
          'Quá thời gian kiểm tra mã phòng.'
        );
        if (!snap.exists() || snap.data()?.status === 'closed') {
          chosenCode = candidate;
          break;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (
          message.includes('permission') ||
          message.includes('Missing or insufficient')
        ) {
          continue;
        }
        try {
          handleFirestoreError(err, OperationType.GET, checkPath);
        } catch {
          // Structured error logged via handleFirestoreError
        }
        throw new Error(
          formatWebViewHint(
            'Không thể kết nối tới máy chủ phòng trực tuyến. Vui lòng kiểm tra kết nối mạng và thử lại.'
          )
        );
      }
    }

    if (!chosenCode) {
      chosenCode = generateRoomCode();
    }

    const roomPath = `rooms/${chosenCode}`;
    try {
      await withTimeout(
        setDoc(doc(db, 'rooms', chosenCode), {
          roomCode: chosenCode,
          hostUid: user.uid,
          hostName,
          worldId,
          status: 'open',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
        FIRESTORE_OP_TIMEOUT_MS,
        'Quá thời gian tạo phòng trực tuyến.'
      );
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, roomPath);
      } catch {
        // Structured error logged via handleFirestoreError
      }
      throw new Error(
        formatWebViewHint(
          'Không thể tạo phòng trực tuyến. Vui lòng kiểm tra kết nối mạng và thử lại.'
        )
      );
    }

    if (this.closed) {
      void this.closeRoomDoc(chosenCode);
      return;
    }

    this.role = 'host';
    this.roomCode = chosenCode;

    const manager = new MultiplayerRoomManager();
    this.roomManager = manager;

    const loopSocket: RoomSocket = {
      readyState: 1,
      OPEN: 1,
      send: (raw: string) => {
        if (this.closed) return;
        try {
          const parsed = JSON.parse(raw) as ServerToClientMessage;
          this.callbacks.onMessage(parsed);
        } catch {
          // Ignore malformed message
        }
      },
    };
    this.hostLoopSocket = loopSocket;

    manager.registerConnection(loopSocket);
    manager.handleMessage(
      loopSocket,
      JSON.stringify({
        type: 'room:create',
        roomCode: chosenCode,
        playerName: hostName,
        gender: msg.gender,
        worldId,
      } satisfies ClientToServerMessage)
    );

    this.hostTickId = window.setInterval(() => {
      if (!this.closed && this.roomManager) {
        this.roomManager.tick(0.05);
      }
    }, 50);

    this.registerUnloadCleanup();
    this.startHostLivenessMonitor();

    const peersPath = `rooms/${chosenCode}/peers`;
    const peersQuery = query(
      collection(db, 'rooms', chosenCode, 'peers'),
      where('hostUid', '==', user.uid),
      limit(20)
    );

    this.hostPeersUnsub = onSnapshot(
      peersQuery,
      (snapshot) => {
        if (this.closed) return;
        const activePeerIds = new Set<string>();
        for (const docSnap of snapshot.docs) {
          const peerId = docSnap.id;
          activePeerIds.add(peerId);
          const data = docSnap.data();

          if (data.status === 'closed') {
            this.cleanupHostPeer(peerId);
            this.cleanupHostRelayPeer(peerId);
            continue;
          }

          if (data.status === 'relay') {
            const existingRtc = this.hostPeers.get(peerId);
            if (existingRtc) {
              existingRtc.switchedToRelay = true;
              this.cleanupHostPeer(peerId);
            }
            if (!this.hostRelayPeers.has(peerId)) {
              const guestUid =
                typeof data.guestUid === 'string' ? data.guestUid : '';
              if (guestUid) {
                this.activateHostRelayForPeer(
                  chosenCode,
                  peerId,
                  user.uid,
                  guestUid
                );
              }
            }
            continue;
          }

          if (
            !this.hostPeers.has(peerId) &&
            !this.hostRelayPeers.has(peerId) &&
            data.status === 'offering'
          ) {
            void this.acceptIncomingPeer(chosenCode, peerId, data);
          } else {
            const existing = this.hostPeers.get(peerId);
            if (existing && Array.isArray(data.guestIce)) {
              void this.applyExtraGuestIce(existing, data.guestIce);
            }
          }
        }

        for (const relayPeerId of Array.from(this.hostRelayPeers.keys())) {
          if (!activePeerIds.has(relayPeerId)) {
            this.cleanupHostRelayPeer(relayPeerId);
          }
        }
      },
      (error) => {
        if (!this.closed) {
          handleFirestoreError(error, OperationType.LIST, peersPath);
        }
      }
    );
  }

  private async acceptIncomingPeer(
    roomCode: string,
    peerId: string,
    data: Record<string, unknown>
  ): Promise<void> {
    const offerSdp = typeof data.offerSdp === 'string' ? data.offerSdp : '';
    if (offerSdp.length < 10) return;

    const pc = new RTCPeerConnection({ iceServers: RTC_ICE_SERVERS });
    const entry: HostPeerEntry = {
      peerId,
      pc,
      socket: null,
      appliedGuestIceCount: 0,
      hostIce: [],
      answered: false,
      switchedToRelay: false,
    };
    this.hostPeers.set(peerId, entry);

    const peerRef = doc(db, 'rooms', roomCode, 'peers', peerId);
    const peerPath = `rooms/${roomCode}/peers/${peerId}`;

    pc.ondatachannel = (event) => {
      const channel = event.channel;
      const peerSocket: RoomSocket = {
        get readyState() {
          return channel.readyState === 'open' ? 1 : 3;
        },
        OPEN: 1,
        send: (raw: string) => {
          if (channel.readyState === 'open') {
            channel.send(raw);
          }
        },
      };
      entry.socket = peerSocket;

      channel.onopen = () => {
        if (this.closed || entry.switchedToRelay || !this.roomManager) return;
        this.roomManager.registerConnection(peerSocket);
      };

      channel.onmessage = (msgEvent) => {
        if (this.closed || entry.switchedToRelay || !this.roomManager) return;
        this.roomManager.handleMessage(peerSocket, String(msgEvent.data));
      };

      channel.onclose = () => {
        if (!entry.switchedToRelay && this.roomManager && entry.socket) {
          this.roomManager.handleDisconnect(entry.socket);
        }
        this.cleanupHostPeer(peerId);
      };
    };

    pc.onicecandidate = (event) => {
      if (
        !event.candidate ||
        entry.switchedToRelay ||
        entry.hostIce.length >= MAX_ICE_CANDIDATES
      ) {
        return;
      }
      const serialized = serializeCandidate(event.candidate);
      if (!serialized) return;
      entry.hostIce.push(serialized);
      if (entry.answered && !entry.switchedToRelay && !this.closed) {
        void updateDoc(peerRef, {
          hostIce: entry.hostIce.slice(0, MAX_ICE_CANDIDATES),
          updatedAt: serverTimestamp(),
        }).catch(() => {
          // Best-effort late ICE trickle
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (entry.switchedToRelay) return;
      if (
        pc.connectionState === 'failed' ||
        pc.connectionState === 'closed'
      ) {
        if (this.roomManager && entry.socket) {
          this.roomManager.handleDisconnect(entry.socket);
        }
        this.cleanupHostPeer(peerId);
      }
    };

    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
      if (Array.isArray(data.guestIce)) {
        await this.applyExtraGuestIce(entry, data.guestIce);
      }

      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      await this.waitForIceBatch(pc, 750);

      if (
        this.closed ||
        entry.switchedToRelay ||
        this.hostRelayPeers.has(peerId)
      ) {
        this.cleanupHostPeer(peerId);
        return;
      }

      const answerSdp = (pc.localDescription?.sdp ?? '').slice(0, 12000);
      if (answerSdp.length < 10) {
        this.cleanupHostPeer(peerId);
        return;
      }

      entry.answered = true;
      await updateDoc(peerRef, {
        status: 'answered',
        answerSdp,
        hostIce: entry.hostIce.slice(0, MAX_ICE_CANDIDATES),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      this.cleanupHostPeer(peerId);
      if (this.closed || entry.switchedToRelay || this.hostRelayPeers.has(peerId)) {
        return;
      }
      // Check if guest concurrently transitioned to relay/closed while host was answering
      try {
        const latest = await getDoc(peerRef);
        const latestStatus = latest.exists() ? latest.data()?.status : 'closed';
        if (latestStatus === 'relay' || latestStatus === 'closed') {
          return;
        }
      } catch {
        // Fall through to structured error handler below
      }
      handleFirestoreError(err, OperationType.UPDATE, peerPath);
    }
  }

  private activateHostRelayForPeer(
    roomCode: string,
    peerId: string,
    hostUid: string,
    guestUid: string
  ): void {
    if (this.closed || !this.roomManager || this.hostRelayPeers.has(peerId)) {
      return;
    }

    const relayPeer: HostRelayPeerEntry = {
      peerId,
      roomCode,
      hostUid,
      guestUid,
      socket: null as unknown as RoomSocket,
      toHostUnsub: null,
      lastProcessedGuestEid: 0,
      lastGuestX: 0,
      lastGuestY: 0,
      hasGuestPos: false,
      nextEid: 0,
      seq: 0,
      channelCreated: false,
      recentEvents: [],
      pendingSnapshot: null,
      lastFlushedSnapshotSig: null,
      dirtyCritical: false,
      dirtySnapshot: false,
      flushTimer: null,
      flushing: false,
      flushAgain: false,
      lastFlushStartAt: 0,
      lastInboundAt: Date.now(),
      lastOutboundAt: Date.now(),
      closed: false,
    };

    const relaySocket: RoomSocket = {
      get readyState() {
        return relayPeer.closed ? 3 : 1;
      },
      OPEN: 1,
      send: (raw: string) => {
        if (this.closed || relayPeer.closed) return;
        let msg: ServerToClientMessage;
        try {
          msg = JSON.parse(raw) as ServerToClientMessage;
        } catch {
          return;
        }
        this.enqueueHostRelayMessage(relayPeer, msg);
      },
    };
    relayPeer.socket = relaySocket;

    this.hostRelayPeers.set(peerId, relayPeer);
    this.roomManager.registerConnection(relaySocket);

    const toHostPath = `rooms/${roomCode}/peers/${peerId}/channels/toHost`;
    const toHostRef = doc(db, 'rooms', roomCode, 'peers', peerId, 'channels', 'toHost');

    relayPeer.toHostUnsub = onSnapshot(
      toHostRef,
      (snap) => {
        if (this.closed || relayPeer.closed || !snap.exists() || !this.roomManager) {
          return;
        }
        const data = snap.data();
        if (!Array.isArray(data.events)) return;

        for (let i = 0; i < data.events.length; i++) {
          const decoded = decodeRelayEvent<ClientToServerMessage>(data.events[i]);
          if (!decoded || decoded.eid <= relayPeer.lastProcessedGuestEid) {
            continue;
          }
          relayPeer.lastProcessedGuestEid = decoded.eid;
          relayPeer.lastInboundAt = Date.now();
          if (decoded.msg.type === 'player:sync') {
            if (
              Number.isFinite(decoded.msg.x) &&
              Number.isFinite(decoded.msg.y)
            ) {
              relayPeer.lastGuestX = decoded.msg.x;
              relayPeer.lastGuestY = decoded.msg.y;
              relayPeer.hasGuestPos = true;
            }
          }
          this.roomManager.handleMessage(relaySocket, JSON.stringify(decoded.msg));
        }
      },
      (error) => {
        if (!this.closed && !relayPeer.closed) {
          try {
            handleFirestoreError(error, OperationType.GET, toHostPath);
          } catch {
            // Structured error already logged via handleFirestoreError
          }
          this.cleanupHostRelayPeer(peerId);
        }
      }
    );
  }

  private enqueueHostRelayMessage(
    peer: HostRelayPeerEntry,
    msg: ServerToClientMessage
  ): void {
    if (this.closed || peer.closed) return;

    if (msg.type === 'world:snapshot') {
      const trimmedMonsters = trimMonstersForGuest(
        msg.monsters,
        peer.lastGuestX,
        peer.lastGuestY,
        peer.hasGuestPos
      );
      const compacted: Extract<ServerToClientMessage, { type: 'world:snapshot' }> = {
        type: 'world:snapshot',
        worldId: msg.worldId,
        players: msg.players,
        monsters: trimmedMonsters,
      };
      const sig = computeSnapshotSignature(compacted);
      peer.pendingSnapshot = compacted;
      if (sig === peer.lastFlushedSnapshotSig) {
        return;
      }
      peer.dirtySnapshot = true;
      this.scheduleHostRelayFlush(peer, HOST_RELAY_SNAPSHOT_INTERVAL_MS);
      return;
    }

    let outboundMsg: ServerToClientMessage = msg;
    if (msg.type === 'room:joined') {
      const trimmedMonsters = trimMonstersForGuest(
        msg.monsters,
        peer.lastGuestX,
        peer.lastGuestY,
        peer.hasGuestPos
      );
      outboundMsg = {
        ...msg,
        monsters: trimmedMonsters,
      };
      const joinedPlayerId = msg.playerId;
      const me = msg.players.find((p) => p.id === joinedPlayerId);
      if (me) {
        peer.lastGuestX = me.x;
        peer.lastGuestY = me.y;
        peer.hasGuestPos = true;
      }
    }

    const eid = ++peer.nextEid;
    const wire = encodeRelayEvent(outboundMsg, eid);
    peer.recentEvents.push({
      eid,
      wire,
      sentAt: null,
      sticky: msg.type === 'room:joined',
    });
    peer.dirtyCritical = true;
    if (msg.type === 'room:joined' || msg.type === 'room:error') {
      if (peer.flushTimer !== null) {
        window.clearTimeout(peer.flushTimer);
        peer.flushTimer = null;
      }
      void this.flushHostRelayPeer(peer);
      return;
    }
    this.scheduleHostRelayFlush(peer, HOST_RELAY_CRITICAL_INTERVAL_MS);
  }

  private scheduleHostRelayFlush(peer: HostRelayPeerEntry, delayMs: number): void {
    if (this.closed || peer.closed) return;
    if (peer.flushTimer !== null) {
      if (delayMs > HOST_RELAY_CRITICAL_INTERVAL_MS) {
        return;
      }
      window.clearTimeout(peer.flushTimer);
      peer.flushTimer = null;
    }
    peer.flushTimer = window.setTimeout(() => {
      peer.flushTimer = null;
      void this.flushHostRelayPeer(peer);
    }, delayMs);
  }

  private async flushHostRelayPeer(peer: HostRelayPeerEntry): Promise<void> {
    if (this.closed || peer.closed) return;
    if (peer.flushing) {
      peer.flushAgain = true;
      return;
    }
    const hasSnapshotToSend = peer.dirtySnapshot && peer.pendingSnapshot !== null;
    if (!peer.dirtyCritical && !hasSnapshotToSend) {
      return;
    }

    peer.flushing = true;
    peer.flushAgain = false;
    peer.lastFlushStartAt = Date.now();

    let snapWire: RelayWireEvent | null = null;
    let flushedSnapSig: string | null = null;
    if (hasSnapshotToSend && peer.pendingSnapshot) {
      const snapEid = ++peer.nextEid;
      snapWire = encodeRelayEvent(peer.pendingSnapshot, snapEid);
      flushedSnapSig = computeSnapshotSignature(peer.pendingSnapshot);
    }

    const batch = buildRelayBatch(peer.recentEvents, snapWire);
    const now = Date.now();
    for (let i = 0; i < peer.recentEvents.length; i++) {
      if (peer.recentEvents[i].sentAt === null) {
        peer.recentEvents[i].sentAt = now;
      }
    }
    if (flushedSnapSig !== null) {
      peer.lastFlushedSnapshotSig = flushedSnapSig;
    }
    peer.dirtyCritical = false;
    peer.dirtySnapshot = false;

    const toGuestPath = `rooms/${peer.roomCode}/peers/${peer.peerId}/channels/toGuest`;
    const toGuestRef = doc(
      db,
      'rooms',
      peer.roomCode,
      'peers',
      peer.peerId,
      'channels',
      'toGuest'
    );

    try {
      if (batch.length > 0) {
        if (!peer.channelCreated) {
          const nextSeq = 1;
          await setDoc(toGuestRef, {
            roomCode: peer.roomCode,
            peerId: peer.peerId,
            hostUid: peer.hostUid,
            guestUid: peer.guestUid,
            senderUid: peer.hostUid,
            seq: nextSeq,
            events: batch,
            updatedAt: serverTimestamp(),
          });
          peer.seq = nextSeq;
          peer.channelCreated = true;
        } else {
          const nextSeq = peer.seq + 1;
          await updateDoc(toGuestRef, {
            seq: nextSeq,
            events: batch,
            updatedAt: serverTimestamp(),
          });
          peer.seq = nextSeq;
        }
        peer.lastOutboundAt = Date.now();
      }
    } catch (err) {
      if (!this.closed && !peer.closed) {
        // Check if peer or room closed concurrently while write was in flight
        try {
          const peerSnap = await getDoc(
            doc(db, 'rooms', peer.roomCode, 'peers', peer.peerId)
          );
          const peerStatus = peerSnap.exists() ? peerSnap.data()?.status : 'closed';
          if (peerStatus !== 'relay') {
            this.cleanupHostRelayPeer(peer.peerId);
            return;
          }
        } catch {
          // Fall through to structured error handler
        }
        try {
          handleFirestoreError(
            err,
            peer.channelCreated ? OperationType.UPDATE : OperationType.CREATE,
            toGuestPath
          );
        } catch {
          // Structured error already logged via handleFirestoreError
        }
        this.cleanupHostRelayPeer(peer.peerId);
      }
    } finally {
      peer.flushing = false;
      if (
        !this.closed &&
        !peer.closed &&
        (peer.flushAgain ||
          peer.dirtyCritical ||
          (peer.dirtySnapshot && peer.pendingSnapshot !== null))
      ) {
        const targetInterval = peer.dirtyCritical
          ? HOST_RELAY_CRITICAL_INTERVAL_MS
          : HOST_RELAY_SNAPSHOT_INTERVAL_MS;
        const elapsed = Date.now() - peer.lastFlushStartAt;
        const nextDelay = Math.max(15, targetInterval - elapsed);
        this.scheduleHostRelayFlush(peer, nextDelay);
      }
    }
  }

  private cleanupHostRelayPeer(peerId: string): void {
    const peer = this.hostRelayPeers.get(peerId);
    if (!peer) return;
    peer.closed = true;
    this.hostRelayPeers.delete(peerId);

    if (peer.flushTimer !== null) {
      window.clearTimeout(peer.flushTimer);
      peer.flushTimer = null;
    }
    if (peer.toHostUnsub) {
      peer.toHostUnsub();
      peer.toHostUnsub = null;
    }
    if (this.roomManager) {
      this.roomManager.handleDisconnect(peer.socket);
    }
  }

  private async applyExtraGuestIce(
    entry: HostPeerEntry,
    guestIce: unknown[]
  ): Promise<void> {
    for (
      let i = entry.appliedGuestIceCount;
      i < guestIce.length && i < MAX_ICE_CANDIDATES;
      i++
    ) {
      entry.appliedGuestIceCount = i + 1;
      const parsed = parseCandidate(guestIce[i]);
      if (parsed) {
        try {
          await entry.pc.addIceCandidate(parsed);
        } catch {
          // Ignore duplicate or late ICE candidate errors
        }
      }
    }
  }

  private cleanupHostPeer(peerId: string): void {
    const entry = this.hostPeers.get(peerId);
    if (!entry) return;
    this.hostPeers.delete(peerId);
    if (this.roomManager && entry.socket) {
      this.roomManager.handleDisconnect(entry.socket);
      entry.socket = null;
    }
    try {
      entry.pc.close();
    } catch {
      // Ignore close errors
    }
  }

  private reportGuestFatalFirestoreError(
    err: unknown,
    op: OperationType,
    path: string,
    friendlyMessage: string
  ): void {
    try {
      handleFirestoreError(err, op, path);
    } catch {
      // Structured FirestoreErrorInfo already logged via handleFirestoreError
    }
    if (!this.closed) {
      this.callbacks.onMessage({
        type: 'room:error',
        message: formatWebViewHint(friendlyMessage),
      });
      this.close(true);
    }
  }

  private async startGuestJoin(
    msg: Extract<ClientToServerMessage, { type: 'room:join' }>
  ): Promise<void> {
    const user = await ensureFirebaseSignedIn();
    if (this.closed) return;

    const roomCode = sanitizeRoomCode(msg.roomCode);
    if (roomCode.length < 4) {
      this.callbacks.onMessage({
        type: 'room:error',
        message: 'Mã phòng không hợp lệ.',
      });
      return;
    }

    const roomPath = `rooms/${roomCode}`;
    let roomData: Record<string, unknown> | undefined;
    try {
      const snap = await withTimeout(
        getDoc(doc(db, 'rooms', roomCode)),
        FIRESTORE_OP_TIMEOUT_MS,
        'Quá thời gian kiểm tra phòng trực tuyến.'
      );
      if (!snap.exists()) {
        this.callbacks.onMessage({
          type: 'room:error',
          message: `Không tìm thấy phòng "${roomCode}".`,
        });
        return;
      }
      roomData = snap.data();
    } catch (err) {
      this.reportGuestFatalFirestoreError(
        err,
        OperationType.GET,
        roomPath,
        'Không thể kiểm tra phòng trực tuyến. Vui lòng thử lại.'
      );
      return;
    }

    if (this.closed) return;

    if (!roomData || roomData.status !== 'open') {
      this.callbacks.onMessage({
        type: 'room:error',
        message: `Phòng "${roomCode}" đã đóng hoặc không tồn tại.`,
      });
      return;
    }

    const hostUid = typeof roomData.hostUid === 'string' ? roomData.hostUid : '';
    if (!hostUid) {
      this.callbacks.onMessage({
        type: 'room:error',
        message: 'Dữ liệu phòng không hợp lệ.',
      });
      return;
    }

    this.role = 'guest';
    this.roomCode = roomCode;
    this.guestHostUid = hostUid;
    this.guestUid = user.uid;
    this.guestPendingQueue = [msg, ...this.guestPendingQueue];

    const peerId = generatePeerId();
    this.guestPeerId = peerId;
    const peerRef = doc(db, 'rooms', roomCode, 'peers', peerId);
    const peerPath = `rooms/${roomCode}/peers/${peerId}`;

    try {
      await withTimeout(
        setDoc(peerRef, {
          roomCode,
          guestUid: user.uid,
          hostUid,
          status: 'relay',
          offerSdp: DIRECT_RELAY_OFFER_SDP,
          answerSdp: '',
          guestIce: [],
          hostIce: [],
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }),
        FIRESTORE_OP_TIMEOUT_MS,
        'Quá thời gian khởi tạo kết nối tới phòng.'
      );
    } catch (err) {
      this.reportGuestFatalFirestoreError(
        err,
        OperationType.CREATE,
        peerPath,
        'Không thể khởi tạo kết nối tới phòng. Vui lòng kiểm tra mã phòng và thử lại.'
      );
      return;
    }

    if (this.closed) {
      void updateDoc(peerRef, {
        status: 'closed',
        updatedAt: serverTimestamp(),
      }).catch(() => {
        // Ignore cleanup errors
      });
      return;
    }

    this.guestRelayActive = true;
    this.guestRelayLastInboundAt = Date.now();
    this.guestRelayLastOutboundAt = Date.now();
    this.registerUnloadCleanup();
    this.startGuestLivenessMonitor();

    const toGuestPath = `rooms/${roomCode}/peers/${peerId}/channels/toGuest`;
    const toGuestRef = doc(
      db,
      'rooms',
      roomCode,
      'peers',
      peerId,
      'channels',
      'toGuest'
    );

    this.guestRelayJoinTimer = window.setTimeout(() => {
      this.guestRelayJoinTimer = null;
      if (!this.closed && this.guestRelayLastHostEid === 0) {
        this.callbacks.onMessage({
          type: 'room:error',
          message: formatWebViewHint(
            'Chủ phòng không phản hồi. Vui lòng kiểm tra lại mã phòng hoặc nhờ chủ phòng tạo phòng mới.'
          ),
        });
        this.close(true);
      }
    }, RELAY_JOIN_TIMEOUT_MS);

    this.guestPeerUnsub = onSnapshot(
      peerRef,
      (snap) => {
        if (this.closed) return;
        const status = snap.exists() ? snap.data()?.status : 'closed';
        if (status === 'closed') {
          if (this.guestRelayJoinTimer !== null) {
            window.clearTimeout(this.guestRelayJoinTimer);
            this.guestRelayJoinTimer = null;
          }
          if (this.guestRelayLastHostEid === 0) {
            this.callbacks.onMessage({
              type: 'room:error',
              message: 'Phòng đã đóng hoặc chủ phòng đã ngắt kết nối.',
            });
            this.close(true);
          } else {
            this.close(false);
            this.callbacks.onClose();
          }
        }
      },
      (error) => {
        if (this.guestRelayJoinTimer !== null) {
          window.clearTimeout(this.guestRelayJoinTimer);
          this.guestRelayJoinTimer = null;
        }
        this.reportGuestFatalFirestoreError(
          error,
          OperationType.GET,
          peerPath,
          'Kết nối tới phòng bị gián đoạn. Vui lòng thử lại.'
        );
      }
    );

    this.guestToGuestUnsub = onSnapshot(
      toGuestRef,
      (snap) => {
        if (this.closed || !snap.exists()) return;
        const data = snap.data();
        if (!Array.isArray(data.events)) return;

        for (let i = 0; i < data.events.length; i++) {
          const decoded = decodeRelayEvent<ServerToClientMessage>(data.events[i]);
          if (!decoded || decoded.eid <= this.guestRelayLastHostEid) {
            continue;
          }
          this.guestRelayLastHostEid = decoded.eid;
          this.guestRelayLastInboundAt = Date.now();
          if (this.guestRelayJoinTimer !== null) {
            window.clearTimeout(this.guestRelayJoinTimer);
            this.guestRelayJoinTimer = null;
          }
          if (decoded.msg.type === 'room:joined') {
            for (const item of this.guestRelayRecentEvents) {
              if (item.wire.type === 'room:join') {
                item.sticky = false;
              }
            }
          }
          this.callbacks.onMessage(decoded.msg);
        }
      },
      (error) => {
        if (this.guestRelayJoinTimer !== null) {
          window.clearTimeout(this.guestRelayJoinTimer);
          this.guestRelayJoinTimer = null;
        }
        this.reportGuestFatalFirestoreError(
          error,
          OperationType.GET,
          toGuestPath,
          'Không thể nhận dữ liệu đồng bộ từ chủ phòng. Vui lòng thử lại.'
        );
      }
    );

    while (this.guestPendingQueue.length > 0) {
      const next = this.guestPendingQueue.shift()!;
      this.enqueueGuestRelayMessage(next);
    }
    if (this.guestRelayFlushTimer !== null) {
      window.clearTimeout(this.guestRelayFlushTimer);
      this.guestRelayFlushTimer = null;
    }
    void this.flushGuestRelay();
  }

  private enqueueGuestRelayMessage(msg: ClientToServerMessage): void {
    if (this.closed || !this.guestRelayActive) return;

    if (msg.type === 'player:sync') {
      this.guestLastSyncMsg = msg;
      const sig = computePlayerSyncSignature(msg);
      if (sig === this.guestRelayLastFlushedSyncSig) {
        return;
      }
      this.guestRelayPendingSync = msg;
      this.guestRelayDirtySync = true;
      this.scheduleGuestRelayFlush(GUEST_RELAY_SYNC_INTERVAL_MS);
      return;
    }

    const eid = ++this.guestRelayNextEid;
    const wire = encodeRelayEvent(msg, eid);
    this.guestRelayRecentEvents.push({
      eid,
      wire,
      sentAt: null,
      sticky: msg.type === 'room:join',
    });
    this.guestRelayDirtyCritical = true;
    if (msg.type === 'room:join' || msg.type === 'party:teleport') {
      if (this.guestRelayFlushTimer !== null) {
        window.clearTimeout(this.guestRelayFlushTimer);
        this.guestRelayFlushTimer = null;
      }
      void this.flushGuestRelay();
      return;
    }
    this.scheduleGuestRelayFlush(GUEST_RELAY_CRITICAL_INTERVAL_MS);
  }

  private scheduleGuestRelayFlush(delayMs: number): void {
    if (this.closed || !this.guestRelayActive) return;
    if (this.guestRelayFlushTimer !== null) {
      if (delayMs > GUEST_RELAY_CRITICAL_INTERVAL_MS) {
        return;
      }
      window.clearTimeout(this.guestRelayFlushTimer);
      this.guestRelayFlushTimer = null;
    }
    this.guestRelayFlushTimer = window.setTimeout(() => {
      this.guestRelayFlushTimer = null;
      void this.flushGuestRelay();
    }, delayMs);
  }

  private async flushGuestRelay(): Promise<void> {
    if (
      this.closed ||
      !this.guestRelayActive ||
      !this.roomCode ||
      !this.guestPeerId ||
      !this.guestHostUid ||
      !this.guestUid
    ) {
      return;
    }
    if (this.guestRelayFlushing) {
      this.guestRelayFlushAgain = true;
      return;
    }

    const hasSyncToSend =
      this.guestRelayDirtySync && this.guestRelayPendingSync !== null;
    if (!this.guestRelayDirtyCritical && !hasSyncToSend) {
      return;
    }

    this.guestRelayFlushing = true;
    this.guestRelayFlushAgain = false;
    this.guestRelayLastFlushStartAt = Date.now();

    let syncWire: RelayWireEvent | null = null;
    let flushedSyncSig: string | null = null;
    if (hasSyncToSend && this.guestRelayPendingSync) {
      const syncEid = ++this.guestRelayNextEid;
      syncWire = encodeRelayEvent(this.guestRelayPendingSync, syncEid);
      flushedSyncSig = computePlayerSyncSignature(this.guestRelayPendingSync);
    }

    const batch = buildRelayBatch(this.guestRelayRecentEvents, syncWire);
    const now = Date.now();
    for (let i = 0; i < this.guestRelayRecentEvents.length; i++) {
      if (this.guestRelayRecentEvents[i].sentAt === null) {
        this.guestRelayRecentEvents[i].sentAt = now;
      }
    }
    if (flushedSyncSig !== null) {
      this.guestRelayLastFlushedSyncSig = flushedSyncSig;
    }
    this.guestRelayDirtyCritical = false;
    this.guestRelayDirtySync = false;

    const toHostPath = `rooms/${this.roomCode}/peers/${this.guestPeerId}/channels/toHost`;
    const toHostRef = doc(
      db,
      'rooms',
      this.roomCode,
      'peers',
      this.guestPeerId,
      'channels',
      'toHost'
    );

    try {
      if (batch.length > 0) {
        if (!this.guestRelayChannelCreated) {
          const nextSeq = 1;
          await setDoc(toHostRef, {
            roomCode: this.roomCode,
            peerId: this.guestPeerId,
            hostUid: this.guestHostUid,
            guestUid: this.guestUid,
            senderUid: this.guestUid,
            seq: nextSeq,
            events: batch,
            updatedAt: serverTimestamp(),
          });
          this.guestRelaySeq = nextSeq;
          this.guestRelayChannelCreated = true;
        } else {
          const nextSeq = this.guestRelaySeq + 1;
          await updateDoc(toHostRef, {
            seq: nextSeq,
            events: batch,
            updatedAt: serverTimestamp(),
          });
          this.guestRelaySeq = nextSeq;
        }
        this.guestRelayLastOutboundAt = Date.now();
      }
    } catch (err) {
      if (!this.closed) {
        try {
          const roomSnap = await getDoc(doc(db, 'rooms', this.roomCode));
          const roomStatus = roomSnap.exists() ? roomSnap.data()?.status : 'closed';
          if (roomStatus !== 'open') {
            if (this.guestRelayLastHostEid === 0) {
              this.callbacks.onMessage({
                type: 'room:error',
                message: `Phòng "${this.roomCode}" đã đóng hoặc không tồn tại.`,
              });
              this.close(true);
            } else {
              this.close(false);
              this.callbacks.onClose();
            }
            return;
          }
        } catch {
          // Fall through to structured error handler
        }
        this.reportGuestFatalFirestoreError(
          err,
          this.guestRelayChannelCreated
            ? OperationType.UPDATE
            : OperationType.CREATE,
          toHostPath,
          'Không thể gửi dữ liệu tới chủ phòng. Vui lòng kiểm tra kết nối và thử lại.'
        );
      }
    } finally {
      this.guestRelayFlushing = false;
      if (
        !this.closed &&
        this.guestRelayActive &&
        (this.guestRelayFlushAgain ||
          this.guestRelayDirtyCritical ||
          (this.guestRelayDirtySync && this.guestRelayPendingSync !== null))
      ) {
        const targetInterval = this.guestRelayDirtyCritical
          ? GUEST_RELAY_CRITICAL_INTERVAL_MS
          : GUEST_RELAY_SYNC_INTERVAL_MS;
        const elapsed = Date.now() - this.guestRelayLastFlushStartAt;
        const nextDelay = Math.max(15, targetInterval - elapsed);
        this.scheduleGuestRelayFlush(nextDelay);
      }
    }
  }

  private waitForIceBatch(
    pc: RTCPeerConnection,
    maxWaitMs: number
  ): Promise<void> {
    if (pc.iceGatheringState === 'complete') {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          window.clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', onStateChange);
          resolve();
        }
      };
      const onStateChange = () => {
        if (pc.iceGatheringState === 'complete') {
          finish();
        }
      };
      const timer = window.setTimeout(finish, maxWaitMs);
      pc.addEventListener('icegatheringstatechange', onStateChange);
    });
  }

  private async closeRoomDoc(code: string): Promise<void> {
    try {
      await updateDoc(doc(db, 'rooms', code), {
        status: 'closed',
        updatedAt: serverTimestamp(),
      });
    } catch {
      // Ignore cleanup errors on disconnect
    }
  }

  private registerUnloadCleanup(): void {
    if (this.unloadCleanupHandler || typeof window === 'undefined') return;
    const handler = () => {
      this.close(true);
    };
    this.unloadCleanupHandler = handler;
    window.addEventListener('pagehide', handler);
    window.addEventListener('beforeunload', handler);
  }

  private startHostLivenessMonitor(): void {
    if (this.livenessTimerId !== null) {
      window.clearInterval(this.livenessTimerId);
    }
    this.livenessTimerId = window.setInterval(() => {
      if (this.closed || this.role !== 'host') return;
      const now = Date.now();
      for (const peer of Array.from(this.hostRelayPeers.values())) {
        if (peer.closed) continue;
        if (now - peer.lastInboundAt >= PEER_OFFLINE_TIMEOUT_MS) {
          this.cleanupHostRelayPeer(peer.peerId);
          void updateDoc(
            doc(db, 'rooms', peer.roomCode, 'peers', peer.peerId),
            {
              status: 'closed',
              updatedAt: serverTimestamp(),
            }
          ).catch(() => {
            // Ignore cleanup errors
          });
          continue;
        }
        if (
          now - peer.lastOutboundAt >= HEARTBEAT_INTERVAL_MS &&
          !peer.flushing &&
          peer.pendingSnapshot !== null
        ) {
          peer.dirtySnapshot = true;
          void this.flushHostRelayPeer(peer);
        }
      }
    }, LIVENESS_CHECK_INTERVAL_MS);
  }

  private startGuestLivenessMonitor(): void {
    if (this.livenessTimerId !== null) {
      window.clearInterval(this.livenessTimerId);
    }
    this.livenessTimerId = window.setInterval(() => {
      if (this.closed || this.role !== 'guest' || !this.guestRelayActive) {
        return;
      }
      const now = Date.now();
      if (
        this.guestRelayLastHostEid > 0 &&
        now - this.guestRelayLastInboundAt >= PEER_OFFLINE_TIMEOUT_MS
      ) {
        this.close(false);
        this.callbacks.onClose();
        return;
      }
      if (
        now - this.guestRelayLastOutboundAt >= HEARTBEAT_INTERVAL_MS &&
        !this.guestRelayFlushing &&
        this.guestLastSyncMsg
      ) {
        this.guestRelayPendingSync = this.guestLastSyncMsg;
        this.guestRelayDirtySync = true;
        void this.flushGuestRelay();
      }
    }, LIVENESS_CHECK_INTERVAL_MS);
  }

  close(manual: boolean): void {
    if (this.closed) return;
    this.closed = true;
    this.guestPendingQueue.length = 0;
    this.guestRelayRecentEvents.length = 0;
    this.guestRelayPendingSync = null;
    this.guestLastSyncMsg = null;

    if (this.unloadCleanupHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.unloadCleanupHandler);
      window.removeEventListener('beforeunload', this.unloadCleanupHandler);
      this.unloadCleanupHandler = null;
    }

    if (this.livenessTimerId !== null) {
      window.clearInterval(this.livenessTimerId);
      this.livenessTimerId = null;
    }

    if (this.guestRelayJoinTimer !== null) {
      window.clearTimeout(this.guestRelayJoinTimer);
      this.guestRelayJoinTimer = null;
    }

    if (this.guestRelayFlushTimer !== null) {
      window.clearTimeout(this.guestRelayFlushTimer);
      this.guestRelayFlushTimer = null;
    }

    if (this.hostTickId !== null) {
      window.clearInterval(this.hostTickId);
      this.hostTickId = null;
    }

    if (this.hostPeersUnsub) {
      this.hostPeersUnsub();
      this.hostPeersUnsub = null;
    }

    if (this.guestPeerUnsub) {
      this.guestPeerUnsub();
      this.guestPeerUnsub = null;
    }

    if (this.guestToGuestUnsub) {
      this.guestToGuestUnsub();
      this.guestToGuestUnsub = null;
    }

    if (this.role === 'host') {
      if (this.roomManager && this.hostLoopSocket) {
        this.roomManager.handleDisconnect(this.hostLoopSocket);
      }
      for (const peerId of Array.from(this.hostPeers.keys())) {
        this.cleanupHostPeer(peerId);
      }
      for (const peerId of Array.from(this.hostRelayPeers.keys())) {
        this.cleanupHostRelayPeer(peerId);
      }
      if (this.roomCode) {
        void this.closeRoomDoc(this.roomCode);
      }
    } else if (this.role === 'guest') {
      if (this.roomCode && this.guestPeerId) {
        void updateDoc(doc(db, 'rooms', this.roomCode, 'peers', this.guestPeerId), {
          status: 'closed',
          updatedAt: serverTimestamp(),
        }).catch(() => {
          // Ignore cleanup errors
        });
      }
    }

    this.roomManager = null;
    this.hostLoopSocket = null;
    this.guestRelayActive = false;

    if (!manual) {
      this.callbacks.onError('Mất kết nối tới phòng.');
    }
  }
}
