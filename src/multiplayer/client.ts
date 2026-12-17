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

  constructor(handlers: MultiplayerClientHandlers) {
    this.handlers = handlers;
  }

  setHandlers(handlers: MultiplayerClientHandlers): void {
    this.handlers = handlers;
  }

  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(): Promise<void> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }
    if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
      return new Promise((resolve, reject) => {
        const ws = this.ws!;
        const onOpen = () => {
          ws.removeEventListener('open', onOpen);
          ws.removeEventListener('error', onErr);
          resolve();
        };
        const onErr = () => {
          ws.removeEventListener('open', onOpen);
          ws.removeEventListener('error', onErr);
          reject(new Error('Không thể kết nối máy chủ.'));
        };
        ws.addEventListener('open', onOpen);
        ws.addEventListener('error', onErr);
      });
    }

    this.manualClose = false;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.addEventListener('open', () => {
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
        if (this.ws === ws) {
          this.ws = null;
        }
        this.pendingQueue.length = 0;
        if (!this.manualClose) {
          this.handlers.onClose?.();
        }
        if (!settled) {
          settled = true;
          reject(new Error('Kết nối máy chủ bị đóng.'));
        }
      });

      ws.addEventListener('error', () => {
        this.handlers.onError?.('Lỗi kết nối WebSocket.');
        if (!settled) {
          settled = true;
          reject(new Error('Không thể kết nối tới máy chủ phòng.'));
        }
      });
    });
  }

  send(msg: ClientToServerMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else if (this.ws && this.ws.readyState === WebSocket.CONNECTING) {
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
