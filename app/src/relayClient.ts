import type { ChatHost, ChatView, Conversation, Project } from './chat';
import { t } from './i18n';
import type { AgentId, MonitorState, RelaySettings } from './types';

/** 主控对话的回包 */
export interface ChatHandlers {
  onList: (host: ChatHost, items: Conversation[], projects: Project[]) => void;
  onUpdate: (view: ChatView) => void;
  onError: (requestId: string | null, message: string) => void;
}

type StateHandler = (state: MonitorState) => void;
type ToastHandler = (msg: string, agentId?: AgentId, kind?: string) => void;
type ConnHandler = (status: 'offline' | 'relay_only' | 'online') => void;

export class RelayClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private settings: RelaySettings;
  private onState: StateHandler;
  private onToast: ToastHandler;
  private onConn: ConnHandler;
  private chat: ChatHandlers;

  constructor(
    settings: RelaySettings,
    onState: StateHandler,
    onToast: ToastHandler,
    onConn: ConnHandler,
    chat: ChatHandlers
  ) {
    this.settings = settings;
    this.onState = onState;
    this.onToast = onToast;
    this.onConn = onConn;
    this.chat = chat;

    // Auto-reconnect immediately whenever phone wakes up or switches Wi-Fi / 4G / 5G!
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => this.ensureConnected());
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') this.ensureConnected();
      });
    }
  }

  public ensureConnected(): void {
    if (!this.settings.relayUrl || !this.settings.mobileToken) return;
    if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
      this.connect();
    }
  }

  public updateSettings(settings: RelaySettings): void {
    this.settings = settings;
    this.disconnect();
    this.connect();
  }

  public connect(): void {
    if (!this.settings.relayUrl || !this.settings.mobileToken) {
      this.onConn('offline');
      return;
    }

    const base = this.settings.relayUrl.trim();
    const url = `${base}${base.includes('?') ? '&' : '?'}token=${encodeURIComponent(
      this.settings.mobileToken.trim()
    )}`;

    try {
      this.ws = new WebSocket(url);
    } catch {
      this.onConn('offline');
      return;
    }

    this.ws.onopen = () => {
      this.onConn('relay_only');
      if (this.heartbeatTimer !== null) window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = window.setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        }
      }, 20_000);
    };

    this.ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg.type === 'state_update' && msg.state) {
          this.onState(msg.state as MonitorState);
          this.onConn(msg.state.desktopOnline ? 'online' : 'relay_only');
        } else if (msg.type === 'desktop_status') {
          this.onConn(msg.desktopOnline ? 'online' : 'relay_only');
        } else if (msg.type === 'command_result') {
          this.onToast(msg.ok ? `✅ ${msg.message}` : `⚠️ ${msg.message}`);
        } else if (msg.type === 'chat_list_result' && Array.isArray(msg.conversations)) {
          this.chat.onList(msg.host as ChatHost, msg.conversations as Conversation[], (msg.projects ?? []) as Project[]);
        } else if (msg.type === 'chat_update' && msg.chat) {
          this.chat.onUpdate(msg.chat as ChatView);
        } else if (msg.type === 'chat_error') {
          this.chat.onError(msg.requestId ?? null, String(msg.message ?? ''));
        } else if (msg.type === 'agent_event') {
          const title = String(msg.title ?? t('工作室', 'Studio'));
          const body = String(msg.body ?? '');
          this.onToast(`${title} ${body}`.trim(), msg.agentId as AgentId | undefined, msg.kind);
        } else if (msg.type === 'error') {
          const text = this.errorText(msg);
          if (msg.requestId) this.chat.onError(msg.requestId, text);
          else this.onToast(`⚠️ ${text}`);
        }
      } catch {
        // ignore invalid payload
      }
    };

    this.ws.onclose = () => {
      if (this.heartbeatTimer !== null) {
        window.clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null;
      }
      this.onConn('offline');
      this.scheduleReconnect();
    };

    this.ws.onerror = () => {
      this.onConn('offline');
    };
  }

  public disconnect(): void {
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }

  public requestPatrol(): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(
      JSON.stringify({
        type: 'patrol_request',
        requestId: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
        expiresAt: Date.now() + 30_000,
      })
    );
    return true;
  }

  public registerPushToken(token: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type: 'register_push_token', token }));
    return true;
  }

  public send(msg: Record<string, unknown>): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  private errorText(msg: { code?: string; message?: string }): string {
    if (msg.code === 'DESKTOP_OFFLINE') return t('电脑当前离线', 'Your computer is offline');
    if (msg.code === 'UNSUPPORTED_COMMAND') return t('中转服务是旧版本，更新后才能聊天', 'The relay is out of date. Update it to chat');
    return msg.message || t('请求失败', 'Request failed');
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 5000);
  }
}
