export interface Env {
  MONITOR_HUB: DurableObjectNamespace;
  MOBILE_TOKEN: string;
  AGENT_TOKEN: string;
  FCM_PROJECT_ID?: string;
  FCM_CLIENT_EMAIL?: string;
  FCM_PRIVATE_KEY?: string;
}

function base64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function getFcmAccessToken(env: Env): Promise<{ token: string | null; err?: string }> {
  if (!env.FCM_CLIENT_EMAIL || !env.FCM_PRIVATE_KEY || !env.FCM_PROJECT_ID) {
    return { token: null, err: 'missing_env' };
  }
  try {
    const pem = env.FCM_PRIVATE_KEY.replace(/\\n/g, '\n')
      .replace(/-----BEGIN PRIVATE KEY-----/g, '')
      .replace(/-----END PRIVATE KEY-----/g, '')
      .replace(/\s+/g, '');
    const keyBytes = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
    const cryptoKey = await crypto.subtle.importKey(
      'pkcs8',
      keyBytes,
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const now = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claim = base64UrlEncode(
      JSON.stringify({
        iss: env.FCM_CLIENT_EMAIL.trim(),
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
      })
    );
    const unsigned = `${header}.${claim}`;
    const sig = new Uint8Array(
      await crypto.subtle.sign('RSASSA-PKCS1-v1_5', cryptoKey, new TextEncoder().encode(unsigned))
    );
    const jwt = `${unsigned}.${base64UrlEncode(sig)}`;
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
    });
    if (!res.ok) return { token: null, err: `oauth_${res.status}_${(await res.text()).slice(0, 120)}` };
    const data = (await res.json()) as { access_token?: string };
    return { token: data.access_token ?? null, err: data.access_token ? undefined : 'no_access_token' };
  } catch (e) {
    return { token: null, err: String(e) };
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return Response.json({ ok: true, service: 'tunsagent-relay' });
    }

    // Direct Antigravity task-complete notification endpoint: POST /notify
    if (url.pathname === '/notify' && request.method === 'POST') {
      const token = (
        url.searchParams.get('token') ||
        request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
        ''
      ).trim();
      const expected = (env.AGENT_TOKEN || '').trim();
      if (!expected || token !== expected) {
        return new Response('Unauthorized', { status: 401 });
      }
      const id = env.MONITOR_HUB.idFromName('singleton-monitor');
      const stub = env.MONITOR_HUB.get(id);
      return stub.fetch(request);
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

/** 手机能发给电脑的全部指令，其余一律拒绝 */
const MOBILE_COMMANDS = new Set([
  'patrol_request',
  'antigravity_command',
  'list_conversations',
  'get_transcript',
  'set_team',
  'chat_list',
  'chat_open',
  'chat_send',
  'chat_approve',
  'chat_stop',
]);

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
    // 重启后恢复最近事件，断线的手机仍能按 since 补收
    void state.blockConcurrencyWhile(async () => {
      this.recentEvents = (await state.storage.get<typeof this.recentEvents>('recent_events')) ?? [];
      this.eventSeq = this.recentEvents.at(-1)?.seq ?? 0;
    });
  }

  /** 分配序号、落盘并广播。序号以秒级时间戳起步，重启或清空存储后也不会变小，否则手机会当旧消息丢弃。 */
  private async publishEvent(event: Record<string, unknown>): Promise<number> {
    const seq = Math.max(this.eventSeq + 1, Math.floor(Date.now() / 1000));
    this.eventSeq = seq;
    const enriched = { ...event, seq };
    this.recentEvents.push({ seq, event: enriched });
    if (this.recentEvents.length > 50) this.recentEvents.shift();
    this.broadcastToMobiles(enriched);
    await this.state.storage.put('recent_events', this.recentEvents);
    return seq;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/notify' && request.method === 'POST') {
      try {
        const body = (await request.json()) as { title?: string; body?: string };
        const title = String(body.title ?? '✅ Antigravity 任务已完成');
        const text = String(body.body ?? '你的任务已全部处理完毕，点击查看结果 ✨');
        const seq = await this.publishEvent({ type: 'agent_event', title, body: text });
        const fcmResult = await this.sendFcmPush(title, text, seq);
        return Response.json({ ok: true, fcm: fcmResult, seq });
      } catch (err) {
        return Response.json({ ok: false, error: String(err) }, { status: 400 });
      }
    }

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected WebSocket', { status: 426 });
    }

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
      const seq = await this.publishEvent(msg);
      const title = String(msg.title ?? 'AI 工作室提醒');
      const body = String(msg.body ?? '状态已更新');
      await this.sendFcmPush(title, body, seq).catch((err) => console.error('FCM push failed:', err));
      return;
    }

    if (
      msg.type === 'command_result' ||
      msg.type === 'conversations_list' ||
      msg.type === 'transcript_result' ||
      msg.type === 'chat_list_result' ||
      msg.type === 'chat_update' ||
      msg.type === 'chat_error' ||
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

    if (!MOBILE_COMMANDS.has(String(msg.type))) {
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

  private async sendFcmPush(title: string, body: string, seq: number): Promise<{ sent: boolean; reason?: string }> {
    const fcmToken = (await this.state.storage.get<string>('fcm_token')) ?? '';
    if (!fcmToken) return { sent: false, reason: 'no_fcm_token' };
    const auth = await getFcmAccessToken(this.env);
    if (!auth.token || !this.env.FCM_PROJECT_ID) return { sent: false, reason: auth.err || 'fcm_not_configured' };
    const endpoint = `https://fcm.googleapis.com/v1/projects/${this.env.FCM_PROJECT_ID.trim()}/messages:send`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${auth.token}`,
      },
      body: JSON.stringify({
        message: {
          token: fcmToken,
          notification: { title, body },
          android: {
            priority: 'HIGH',
            notification: {
              channel_id: 'agentun_alerts',
              tag: `agentun-${seq}`, // 与手机原生长连接的通知同名，后到的覆盖先到的
              sound: 'default',
              default_vibrate_timings: true,
              notification_priority: 'PRIORITY_MAX',
              visibility: 'PUBLIC',
            },
          },
        },
      }),
    });
    return { sent: res.ok, reason: res.ok ? 'ok' : `http_${res.status}_${(await res.text()).slice(0, 120)}` };
  }

  private safeSend(sock: WebSocket, payload: unknown): void {
    try {
      sock.send(JSON.stringify(payload));
    } catch {
      // ignore broken socket
    }
  }
}
