import { formatWebViewHint } from '../firebase';
import { FirebaseRtcSession } from './firebaseTransport';
import type {
  ClientToServerMessage,
  ServerToClientMessage,
} from './types';

export interface MultiplayerClientHandlers {
  onOpen?: () => void;
  onClose?: () => void;
  onError?: (message: string) => void;
  onMessage: (msg: ServerToClientMessage) => void;
}

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private firebaseSession: FirebaseRtcSession | null = null;
  private transport: 'none' | 'ws' | 'firebase' = 'none';
  private handlers: MultiplayerClientHandlers;
  private pendingQueue: ClientToServerMessage[] = [];
  private manualClose = false;
  private connectPromise: Promise<void> | null = null;
  private serverHealthAvailable: boolean | null = null;

  constructor(handlers: MultiplayerClientHandlers) {
    this.handlers = handlers;
  }

  setHandlers(handlers: MultiplayerClientHandlers): void {
    this.handlers = handlers;
  }

  isConnected(): boolean {
    if (this.transport === 'firebase') {
      return this.firebaseSession !== null && this.firebaseSession.isOpen();
    }
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private async checkServerHealth(): Promise<{ ok: boolean; status?: number }> {
    if (this.serverHealthAvailable === false) {
      return { ok: false };
    }
    if (
      typeof window !== 'undefined' &&
      window.location.hostname.endsWith('.vercel.app')
    ) {
      this.serverHealthAvailable = false;
      return { ok: false };
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 1500);
    try {
      const res = await fetch('/api/health', {
        method: 'GET',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        this.serverHealthAvailable = false;
        return { ok: false, status: res.status };
      }
      const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      const ok = Boolean(data?.ok);
      if (!ok) {
        this.serverHealthAvailable = false;
      }
      return { ok, status: res.status };
    } catch {
      this.serverHealthAvailable = false;
      return { ok: false };
    } finally {
      window.clearTimeout(timer);
    }
  }

  private openSocketOnce(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let opened = false;
      const ws = new WebSocket(url);
      this.ws = ws;

      const timeoutId = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            ws.close();
          } catch {
            // Ignore close errors
          }
          if (this.ws === ws) {
            this.ws = null;
          }
          reject(new Error('Quá thời gian kết nối tới máy chủ phòng.'));
        }
      }, 9000);

      ws.addEventListener('open', () => {
        window.clearTimeout(timeoutId);
        if (this.manualClose) {
          try {
            ws.close();
          } catch {
            // Ignore close errors
          }
          if (!settled) {
            settled = true;
            reject(new Error('Kết nối đã bị hủy.'));
          }
          return;
        }
        opened = true;
        settled = true;
        this.transport = 'ws';
        while (this.pendingQueue.length > 0) {
          const next = this.pendingQueue.shift()!;
          ws.send(JSON.stringify(next));
        }
        this.handlers.onOpen?.();
        resolve();
      });

      ws.addEventListener('message', (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as ServerToClientMessage;
          this.handlers.onMessage(msg);
        } catch {
          // Ignore malformed server payload
        }
      });

      ws.addEventListener('close', () => {
        window.clearTimeout(timeoutId);
        if (this.ws === ws) {
          this.ws = null;
        }
        if (opened) {
          this.transport = 'none';
          this.pendingQueue.length = 0;
          if (!this.manualClose) {
            this.handlers.onClose?.();
          }
        }
        if (!settled) {
          settled = true;
          reject(new Error('Không thể kết nối tới máy chủ phòng.'));
        }
      });

      ws.addEventListener('error', () => {
        window.clearTimeout(timeoutId);
        if (opened) {
          this.handlers.onError?.('Lỗi kết nối WebSocket.');
        }
        if (!settled) {
          settled = true;
          reject(new Error('Không thể kết nối tới máy chủ phòng.'));
        }
      });
    });
  }

  private async connectViaFirebase(): Promise<void> {
    const session = new FirebaseRtcSession({
      onMessage: (msg) => this.handlers.onMessage(msg),
      onClose: () => {
        if (this.firebaseSession === session) {
          this.firebaseSession = null;
          this.transport = 'none';
          if (!this.manualClose) {
            this.handlers.onClose?.();
          }
        }
      },
      onError: (message) => {
        this.handlers.onError?.(message);
      },
    });
    this.firebaseSession = session;
    let prepareTimer: number | null = null;
    try {
      await Promise.race([
        session.prepare(),
        new Promise<never>((_, reject) => {
          prepareTimer = window.setTimeout(() => {
            reject(
              new Error(
                formatWebViewHint(
                  'Quá thời gian kết nối tới máy chủ phòng trực tuyến.'
                )
              )
            );
          }, 8500);
        }),
      ]);
      if (this.manualClose) {
        session.close(true);
        if (this.firebaseSession === session) {
          this.firebaseSession = null;
        }
        throw new Error('Kết nối đã bị hủy.');
      }
      this.transport = 'firebase';
      while (this.pendingQueue.length > 0) {
        const next = this.pendingQueue.shift()!;
        void this.dispatchFirebaseMessage(session, next);
      }
      this.handlers.onOpen?.();
    } catch (err) {
      session.close(true);
      if (this.firebaseSession === session) {
        this.firebaseSession = null;
      }
      this.transport = 'none';
      throw err;
    } finally {
      if (prepareTimer !== null) {
        window.clearTimeout(prepareTimer);
      }
    }
  }

  private async dispatchFirebaseMessage(
    session: FirebaseRtcSession,
    msg: ClientToServerMessage
  ): Promise<void> {
    try {
      await session.send(msg);
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : '';
      const friendlyMessage =
        rawMsg && !rawMsg.trim().startsWith('{')
          ? formatWebViewHint(rawMsg)
          : formatWebViewHint(
              'Không thể kết nối phòng trực tuyến. Hãy kiểm tra lại mã phòng hoặc thử lại.'
            );
      this.handlers.onMessage({
        type: 'room:error',
        message: friendlyMessage,
      });
    }
  }

  connect(): Promise<void> {
    if (this.transport === 'ws' && this.ws?.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    if (this.transport === 'firebase' && this.firebaseSession) {
      if (!this.firebaseSession.isClosed()) {
        return Promise.resolve();
      }
      this.firebaseSession = null;
      this.transport = 'none';
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.manualClose = false;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;

    const run = async (): Promise<void> => {
      const health = await this.checkServerHealth();
      if (this.manualClose) {
        throw new Error('Kết nối đã bị hủy.');
      }

      if (health.ok) {
        try {
          await this.openSocketOnce(url);
          return;
        } catch (firstErr) {
          if (this.manualClose) {
            throw firstErr;
          }
          await new Promise((r) => window.setTimeout(r, 350));
          if (this.manualClose) {
            throw firstErr;
          }
          try {
            await this.openSocketOnce(url);
            return;
          } catch {
            // Fall through to Firebase P2P transport if WebSocket upgrade was blocked
          }
        }
      }

      // Static/shared hosting without backend server (e.g. HTTP 404 on /api/health)
      // or blocked WS upgrade: seamlessly use Firebase Firestore + WebRTC P2P rooms.
      await this.connectViaFirebase();
    };

    this.connectPromise = run().finally(() => {
      this.connectPromise = null;
    });

    return this.connectPromise;
  }

  send(msg: ClientToServerMessage): void {
    if (this.transport === 'firebase' && this.firebaseSession) {
      if (!this.firebaseSession.isClosed()) {
        void this.dispatchFirebaseMessage(this.firebaseSession, msg);
        return;
      }
      this.firebaseSession = null;
      this.transport = 'none';
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else if (
      (this.ws && this.ws.readyState === WebSocket.CONNECTING) ||
      this.connectPromise !== null
    ) {
      this.pendingQueue.push(msg);
    }
  }

  disconnect(): void {
    this.manualClose = true;
    this.pendingQueue.length = 0;

    if (this.firebaseSession) {
      this.firebaseSession.close(true);
      this.firebaseSession = null;
    }

    if (this.ws) {
      try {
        if (this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'room:leave' }));
        }
        this.ws.close();
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }

    this.transport = 'none';
  }
}
