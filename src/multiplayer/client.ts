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
  private handlers: MultiplayerClientHandlers;
  private pendingQueue: ClientToServerMessage[] = [];
  private manualClose = false;
  private connectPromise: Promise<void> | null = null;

  constructor(handlers: MultiplayerClientHandlers) {
    this.handlers = handlers;
  }

  setHandlers(handlers: MultiplayerClientHandlers): void {
    this.handlers = handlers;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  private async checkServerHealth(): Promise<{ ok: boolean; status?: number }> {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch('/api/health', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) {
        return { ok: false, status: res.status };
      }
      const data = (await res.json().catch(() => null)) as { ok?: boolean } | null;
      return { ok: Boolean(data?.ok), status: res.status };
    } catch {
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

  connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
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
          const retryHealth = health.ok ? health : await this.checkServerHealth();
          if (!retryHealth.ok) {
            throw new Error(
              retryHealth.status
                ? `Máy chủ phòng chưa sẵn sàng (HTTP ${retryHealth.status}).`
                : 'Không thể kết nối tới máy chủ phòng.'
            );
          }
          throw new Error(
            'Không thể mở kết nối WebSocket tới máy chủ phòng. Vui lòng tải lại trang và thử lại.'
          );
        }
      }
    };

    this.connectPromise = run().finally(() => {
      this.connectPromise = null;
    });

    return this.connectPromise;
  }

  send(msg: ClientToServerMessage): void {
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
  }
}
