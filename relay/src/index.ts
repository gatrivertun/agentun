export interface Env {
  MONITOR_HUB: DurableObjectNamespace;
  MOBILE_TOKEN: string;
  AGENT_TOKEN: string;
  FCM_SERVER_URL?: string;  // Optional: Firebase FCM v1 endpoint
  FCM_BEARER_TOKEN?: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return Response.json({ ok: true, service: 'tunsagent-relay' });
    }

    if (url.pathname === '/ws/mobile' || url.pathname === '/ws/desktop') {
      const role = url.pathname === '/ws/mobile' ? 'mobile' : 'desktop';
      const token = (
        url.searchParams.get('token') ||
        request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
        ''
      ).trim();
      const expected = (role === 'mobile' ? env.MOBILE_TOKEN : env.AGENT_TOKEN || '').trim();

      if (!expected || token !== expected) {
        return new Response('Unauthorized', { status: 401 });
      }

      const id = env.MONITOR_HUB.idFromName('singleton-monitor');
      const stub = env.MONITOR_HUB.get(id);
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('role', role);
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    return new Response('Not Found', { status: 404 });
  },
};

export class MonitorHub {
  private state: DurableObjectState;
  private env: Env;
  private desktopSocket: WebSocket | null = null;
  private mobileSockets = new Set<WebSocket>();
  private cachedState: Record<string, unknown> | null = null;
  private eventSeq = 0;
  private recentEvents: Array<{ seq: number; event: Record<string, unknown> }> = [];

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

    const url = new URL(request.url);
    const role = url.searchParams.get('role');
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();

    if (!this.cachedState) {
      this.cachedState = (await this.state.storage.get('monitor_state')) ?? null;
    }

    if (role === 'desktop') {
      if (this.desktopSocket) {
        try {
          this.desktopSocket.close(1000, 'Replaced by new desktop connection');
        } catch {
          // ignore
        }
      }
      this.desktopSocket = server;
      this.updateDesktopOnline(true);

      server.addEventListener('message', (event) => {
        this.handleDesktopMessage(String(event.data));
      });
      server.addEventListener('close', () => {
        if (this.desktopSocket === server) {
          this.desktopSocket = null;
          this.updateDesktopOnline(false);
        }
      });
      server.addEventListener('error', () => {
        if (this.desktopSocket === server) {
          this.desktopSocket = null;
          this.updateDesktopOnline(false);
        }
      });
    } else {
      this.mobileSockets.add(server);
      if (this.cachedState) {
        this.safeSend(server, {
          type: 'state_update',
          requestId: null,
          state: {
            ...this.cachedState,
            desktopOnline: this.desktopSocket !== null,
          },
        });
      }

      // Replay missed agent_events when mobile reconnects with ?since=<lastSeq>
      const since = Number(url.searchParams.get('since') || '0');
      if (Number.isFinite(since) && since > 0 && this.recentEvents.length > 0) {
        for (const item of this.recentEvents) {
          if (item.seq > since) {
            this.safeSend(server, item.event);
          }
        }
      }

      server.addEventListener('message', (event) => {
        this.handleMobileMessage(server, String(event.data));
      });
      server.addEventListener('close', () => {
        this.mobileSockets.delete(server);
      });
      server.addEventListener('error', () => {
        this.mobileSockets.delete(server);
      });
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  private async handleDesktopMessage(raw: string): Promise<void> {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      if (this.desktopSocket) {
        this.safeSend(this.desktopSocket, { type: 'pong', ts: Date.now() });
      }
      return;
    }

    if (msg.type === 'state_update' && msg.state && typeof msg.state === 'object') {
      this.cachedState = {
        ...(msg.state as Record<string, unknown>),
        desktopOnline: true,
        desktopLastSeen: new Date().toISOString(),
      };
      await this.state.storage.put('monitor_state', this.cachedState);
      this.broadcastToMobiles({
        type: 'state_update',
        requestId: msg.requestId ?? null,
        state: this.cachedState,
      });
      return;
    }

    if (msg.type === 'agent_event') {
      const seq = ++this.eventSeq;
      const enriched = { ...msg, seq };
      this.recentEvents.push({ seq, event: enriched });
      if (this.recentEvents.length > 50) this.recentEvents.shift();
      this.broadcastToMobiles(enriched);
      // Native independent APK push via Firebase FCM (no extra 3rd-party app needed!)
      const fcmToken = (await this.state.storage.get<string>('fcm_token')) ?? '';
      if (fcmToken && this.env.FCM_SERVER_URL && this.env.FCM_BEARER_TOKEN) {
        const title = String(msg.title ?? '三姐妹工作室提醒');
        const body = String(msg.body ?? '状态已更新');
        fetch(this.env.FCM_SERVER_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.env.FCM_BEARER_TOKEN}`,
          },
          body: JSON.stringify({
            message: {
              token: fcmToken,
              notification: { title, body },
            },
          }),
        }).catch(() => {});
      }
      return;
    }

    if (
      msg.type === 'command_result' ||
      msg.type === 'conversations_list' ||
      msg.type === 'transcript_result' ||
      msg.type === 'error'
    ) {
      this.broadcastToMobiles(msg);
    }
  }

  private handleMobileMessage(sender: WebSocket, raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      this.safeSend(sender, { type: 'pong', ts: Date.now() });
      return;
    }

    if (msg.type === 'register_push_token' && typeof msg.token === 'string' && msg.token) {
      this.state.storage.put('fcm_token', msg.token).catch(() => {});
      return;
    }

    if (
      msg.type !== 'patrol_request' &&
      msg.type !== 'antigravity_command' &&
      msg.type !== 'list_conversations' &&
      msg.type !== 'get_transcript'
    ) {
      this.safeSend(sender, {
        type: 'error',
        requestId: msg.requestId ?? null,
        code: 'UNSUPPORTED_COMMAND',
        message: '不支持的指令类型',
      });
      return;
    }

    if (!this.desktopSocket) {
      this.safeSend(sender, {
        type: 'error',
        requestId: msg.requestId ?? null,
        code: 'DESKTOP_OFFLINE',
        message: '电脑当前离线，无法执行巡查或指令',
      });
      return;
    }

    this.safeSend(this.desktopSocket, msg);
  }

  private updateDesktopOnline(online: boolean): void {
    if (this.cachedState) {
      this.cachedState = {
        ...this.cachedState,
        desktopOnline: online,
        desktopLastSeen: new Date().toISOString(),
      };
      this.broadcastToMobiles({
        type: 'state_update',
        requestId: null,
        state: this.cachedState,
      });
    } else {
      this.broadcastToMobiles({
        type: 'desktop_status',
        desktopOnline: online,
        desktopLastSeen: new Date().toISOString(),
      });
    }
  }

  private broadcastToMobiles(payload: unknown): void {
    for (const sock of this.mobileSockets) {
      this.safeSend(sock, payload);
    }
  }

  private safeSend(sock: WebSocket, payload: unknown): void {
    try {
      sock.send(JSON.stringify(payload));
    } catch {
      // ignore broken socket
    }
  }
}
