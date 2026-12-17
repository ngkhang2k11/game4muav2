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
  handleFirestoreError,
  OperationType,
} from '../firebase';
import type {
  ClientToServerMessage,
  ServerToClientMessage,
} from './types';

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RTC_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];
const MAX_ICE_CANDIDATES = 24;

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

  // Guest state
  private guestPc: RTCPeerConnection | null = null;
  private guestChannel: RTCDataChannel | null = null;
  private guestPeerUnsub: Unsubscribe | null = null;
  private guestPeerId: string | null = null;
  private guestPendingQueue: ClientToServerMessage[] = [];

  constructor(callbacks: FirebaseRtcCallbacks) {
    this.callbacks = callbacks;
  }

  isOpen(): boolean {
    if (this.closed) return false;
    if (this.role === 'host') {
      return this.roomManager !== null && this.hostLoopSocket !== null;
    }
    if (this.role === 'guest') {
      return (
        this.guestChannel !== null && this.guestChannel.readyState === 'open'
      );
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
      if (this.guestChannel && this.guestChannel.readyState === 'open') {
        this.guestChannel.send(JSON.stringify(msg));
      } else {
        this.guestPendingQueue.push(msg);
      }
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
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = generateRoomCode();
      const checkPath = `rooms/${candidate}`;
      try {
        const snap = await getDoc(doc(db, 'rooms', candidate));
        if (!snap.exists() || snap.data()?.status === 'closed') {
          chosenCode = candidate;
          break;
        }
      } catch (err) {
        // On permission error or missing doc, verify properly
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('permission') || message.includes('Missing or insufficient')) {
          // Existing room belongs to another host or non-readable; try another code
          continue;
        }
        handleFirestoreError(err, OperationType.GET, checkPath);
      }
    }

    if (!chosenCode) {
      chosenCode = generateRoomCode();
    }

    const roomPath = `rooms/${chosenCode}`;
    try {
      await setDoc(doc(db, 'rooms', chosenCode), {
        roomCode: chosenCode,
        hostUid: user.uid,
        hostName,
        worldId,
        status: 'open',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, roomPath);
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
        for (const docSnap of snapshot.docs) {
          const peerId = docSnap.id;
          const data = docSnap.data();
          if (data.status === 'closed') {
            this.cleanupHostPeer(peerId);
            continue;
          }
          if (!this.hostPeers.has(peerId) && data.status === 'offering') {
            void this.acceptIncomingPeer(chosenCode, peerId, data);
          } else {
            const existing = this.hostPeers.get(peerId);
            if (existing && Array.isArray(data.guestIce)) {
              void this.applyExtraGuestIce(existing, data.guestIce);
            }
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
        if (this.closed || !this.roomManager) return;
        this.roomManager.registerConnection(peerSocket);
      };

      channel.onmessage = (msgEvent) => {
        if (this.closed || !this.roomManager) return;
        this.roomManager.handleMessage(peerSocket, String(msgEvent.data));
      };

      channel.onclose = () => {
        if (this.roomManager && entry.socket) {
          this.roomManager.handleDisconnect(entry.socket);
        }
        this.cleanupHostPeer(peerId);
      };
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate || entry.hostIce.length >= MAX_ICE_CANDIDATES) {
        return;
      }
      const serialized = serializeCandidate(event.candidate);
      if (!serialized) return;
      entry.hostIce.push(serialized);
      if (entry.answered && !this.closed) {
        void updateDoc(peerRef, {
          hostIce: entry.hostIce.slice(0, MAX_ICE_CANDIDATES),
          updatedAt: serverTimestamp(),
        }).catch(() => {
          // Best-effort late ICE trickle
        });
      }
    };

    pc.onconnectionstatechange = () => {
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

      // Gather initial ICE candidates briefly so the single answer write usually suffices
      await this.waitForIceBatch(pc, 750);

      if (this.closed) {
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
      if (!this.closed) {
        handleFirestoreError(err, OperationType.UPDATE, peerPath);
      }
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
    try {
      entry.pc.close();
    } catch {
      // Ignore close errors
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
      const snap = await getDoc(doc(db, 'rooms', roomCode));
      if (!snap.exists()) {
        this.callbacks.onMessage({
          type: 'room:error',
          message: `Không tìm thấy phòng "${roomCode}".`,
        });
        return;
      }
      roomData = snap.data();
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, roomPath);
    }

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
    this.guestPendingQueue = [msg];

    const peerId = generatePeerId();
    this.guestPeerId = peerId;
    const peerRef = doc(db, 'rooms', roomCode, 'peers', peerId);
    const peerPath = `rooms/${roomCode}/peers/${peerId}`;

    const pc = new RTCPeerConnection({ iceServers: RTC_ICE_SERVERS });
    this.guestPc = pc;

    const channel = pc.createDataChannel('game', { ordered: true });
    this.guestChannel = channel;

    const guestIce: string[] = [];
    let offerCreatedInFirestore = false;
    let appliedHostIceCount = 0;
    let remoteSet = false;

    const handshakeTimeout = window.setTimeout(() => {
      if (!this.closed && channel.readyState !== 'open') {
        this.callbacks.onMessage({
          type: 'room:error',
          message:
            'Không thể thiết lập kết nối P2P tới chủ phòng. Vui lòng kiểm tra mã phòng và thử lại.',
        });
        this.close(true);
      }
    }, 15_000);

    channel.onopen = () => {
      window.clearTimeout(handshakeTimeout);
      if (this.closed) return;
      while (this.guestPendingQueue.length > 0) {
        const next = this.guestPendingQueue.shift()!;
        channel.send(JSON.stringify(next));
      }
    };

    channel.onmessage = (event) => {
      if (this.closed) return;
      try {
        const parsed = JSON.parse(String(event.data)) as ServerToClientMessage;
        this.callbacks.onMessage(parsed);
      } catch {
        // Ignore malformed payload
      }
    };

    channel.onclose = () => {
      window.clearTimeout(handshakeTimeout);
      if (!this.closed) {
        this.close(false);
        this.callbacks.onClose();
      }
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate || guestIce.length >= MAX_ICE_CANDIDATES) return;
      const serialized = serializeCandidate(event.candidate);
      if (!serialized) return;
      guestIce.push(serialized);
      if (offerCreatedInFirestore && !this.closed) {
        void updateDoc(peerRef, {
          guestIce: guestIce.slice(0, MAX_ICE_CANDIDATES),
          updatedAt: serverTimestamp(),
        }).catch(() => {
          // Best-effort late ICE trickle
        });
      }
    };

    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await this.waitForIceBatch(pc, 750);

      if (this.closed) {
        window.clearTimeout(handshakeTimeout);
        return;
      }

      const offerSdp = (pc.localDescription?.sdp ?? '').slice(0, 12000);
      await setDoc(peerRef, {
        roomCode,
        guestUid: user.uid,
        hostUid,
        status: 'offering',
        offerSdp,
        answerSdp: '',
        guestIce: guestIce.slice(0, MAX_ICE_CANDIDATES),
        hostIce: [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      offerCreatedInFirestore = true;
    } catch (err) {
      window.clearTimeout(handshakeTimeout);
      if (!this.closed) {
        handleFirestoreError(err, OperationType.CREATE, peerPath);
      }
      return;
    }

    this.guestPeerUnsub = onSnapshot(
      peerRef,
      async (snap) => {
        if (this.closed || !snap.exists()) return;
        const data = snap.data();
        if (data.status === 'closed') {
          window.clearTimeout(handshakeTimeout);
          this.close(false);
          this.callbacks.onClose();
          return;
        }
        if (
          !remoteSet &&
          data.status === 'answered' &&
          typeof data.answerSdp === 'string' &&
          data.answerSdp.length >= 10
        ) {
          remoteSet = true;
          try {
            await pc.setRemoteDescription({
              type: 'answer',
              sdp: data.answerSdp,
            });
          } catch {
            return;
          }
        }
        if (remoteSet && Array.isArray(data.hostIce)) {
          for (
            let i = appliedHostIceCount;
            i < data.hostIce.length && i < MAX_ICE_CANDIDATES;
            i++
          ) {
            appliedHostIceCount = i + 1;
            const parsed = parseCandidate(data.hostIce[i]);
            if (parsed) {
              try {
                await pc.addIceCandidate(parsed);
              } catch {
                // Ignore late candidate error
              }
            }
          }
        }
      },
      (error) => {
        window.clearTimeout(handshakeTimeout);
        if (!this.closed) {
          handleFirestoreError(error, OperationType.GET, peerPath);
        }
      }
    );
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

  close(manual: boolean): void {
    if (this.closed) return;
    this.closed = true;
    this.guestPendingQueue.length = 0;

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

    if (this.role === 'host') {
      if (this.roomManager && this.hostLoopSocket) {
        this.roomManager.handleDisconnect(this.hostLoopSocket);
      }
      for (const peerId of Array.from(this.hostPeers.keys())) {
        this.cleanupHostPeer(peerId);
      }
      if (this.roomCode) {
        void this.closeRoomDoc(this.roomCode);
      }
    } else if (this.role === 'guest') {
      try {
        this.guestChannel?.close();
      } catch {
        // Ignore close error
      }
      try {
        this.guestPc?.close();
      } catch {
        // Ignore close error
      }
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
    this.guestChannel = null;
    this.guestPc = null;

    if (!manual) {
      this.callbacks.onError('Mất kết nối tới phòng.');
    }
  }
}
