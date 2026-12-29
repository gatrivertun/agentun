import { LocalNotifications } from '@capacitor/local-notifications';
import type { MonitorState, RelaySettings } from './types';

export interface ConversationItem {
  id: string;
  title: string;
  updatedAt: string | null;
  running: boolean;
}

export interface TranscriptItem {
  role: 'user' | 'assistant';
  text: string;
  timestamp?: string;
}

type StateHandler = (state: MonitorState) => void;
type ToastHandler = (msg: string) => void;
type ConnHandler = (status: 'offline' | 'relay_only' | 'online') => void;
type ConversationsHandler = (items: ConversationItem[]) => void;
type TranscriptHandler = (conversationId: string, messages: TranscriptItem[]) => void;

export class RelayClient {
  private ws: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private settings: RelaySettings;
  private onState: StateHandler;
  private onToast: ToastHandler;
  private onConn: ConnHandler;
  private onConversations?: ConversationsHandler;
  private onTranscript?: TranscriptHandler;

  constructor(
    settings: RelaySettings,
    onState: StateHandler,
    onToast: ToastHandler,
    onConn: ConnHandler,
    onConversations?: ConversationsHandler,
    onTranscript?: TranscriptHandler
  ) {
    this.settings = settings;
    this.onState = onState;
    this.onToast = onToast;
    this.onConn = onConn;
    this.onConversations = onConversations;
    this.onTranscript = onTranscript;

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
        } else if (msg.type === 'conversations_list' && Array.isArray(msg.conversations)) {
          this.onConversations?.(msg.conversations as ConversationItem[]);
        } else if (msg.type === 'transcript_result' && Array.isArray(msg.messages)) {
          this.onTranscript?.(String(msg.conversationId ?? ''), msg.messages as TranscriptItem[]);
        } else if (msg.type === 'agent_event') {
          const title = String(msg.title ?? '三姐妹工作室');
          const body = String(msg.body ?? '');
          this.onToast(`${title} ${body}`.trim());
          try {
            void LocalNotifications.schedule({
              notifications: [
                {
                  id: Math.floor(Date.now() % 1000000),
                  title,
                  body: body || '工作室有新动态',
                  channelId: 'agentun_alerts',
                },
              ],
            }).catch(() => {});
          } catch {
            // Web fallback
          }
        } else if (msg.type === 'error') {
          this.onToast(`⚠️ ${msg.message || '请求失败'}`);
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

  public requestConversations(): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ type: 'list_conversations', requestId: String(Date.now()) }));
    return true;
  }

  public requestTranscript(conversationId: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(
      JSON.stringify({ type: 'get_transcript', requestId: String(Date.now()), conversationId })
    );
    return true;
  }

  public sendAntigravityCommand(prompt: string): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(
      JSON.stringify({
        type: 'antigravity_command',
        requestId: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
        prompt,
        title: '手机远程指令',
      })
    );
    return true;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) return;
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 5000);
  }
}
