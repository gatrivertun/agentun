import http from 'node:http';
import type { AgentId, AgentSnapshot, AgentStatus } from './logScanner.ts';
import { t } from './lang.ts';

export const DEFAULT_HOOK_PORT = 43120;
export const HOOK_EVIDENCE_PREFIX = 'Hook 事件';

const KIND_STATUS = {
  working: 'working',
  done: 'done',
  waiting_approval: 'waiting_approval',
  error: 'stuck',
  quota_exhausted: 'quota_exhausted',
  stopped: 'slacking', // 用户手动中止：更新状态，但不推送
} as const satisfies Record<string, AgentStatus>;

export type HookKind = keyof typeof KIND_STATUS;

export interface HookEvent {
  eventId: string;
  workbenchId: string;
  sessionId: string;
  kind: HookKind;
  project: string;
  summary: string;
  occurredAt: string;
  source: string;
}

// 各 IDE 都是“主控”位，复用 gemini 角色，App 的完成横幅也只由该角色触发。
// Trae 未列入：尚未核实其是否提供可用的 Hook。
const WORKBENCHES: Record<string, { agentId: AgentId; label: string; sharesRole: boolean }> = {
  antigravity: { agentId: 'gemini', label: 'Antigravity', sharesRole: false },
  cursor: { agentId: 'gemini', label: 'Cursor', sharesRole: true },
  vscode: { agentId: 'gemini', label: 'VS Code Copilot', sharesRole: true },
  windsurf: { agentId: 'gemini', label: 'Windsurf', sharesRole: true },
  kiro: { agentId: 'gemini', label: 'Kiro', sharesRole: true },
  workbuddy: { agentId: 'deepseek', label: 'WorkBuddy', sharesRole: true },
  cline: { agentId: 'gemini', label: 'Cline', sharesRole: true },
  'claude-code': { agentId: 'claude', label: 'Claude Code', sharesRole: false },
  codex: { agentId: 'gpt', label: 'Codex', sharesRole: false },
};

/** 多个角色都可能在用的软件，由手机上选的团队决定让谁动起来 */
let ownerOf = (_workbenchId: string, fallback: AgentId): AgentId => fallback;
export function setRoleResolver(fn: typeof ownerOf): void {
  ownerOf = fn;
}

export function agentIdForEvent(ev: HookEvent): AgentId {
  const wb = WORKBENCHES[ev.workbenchId];
  return wb.sharesRole ? ownerOf(ev.workbenchId, wb.agentId) : wb.agentId;
}

export function parseHookEvent(raw: unknown, nowMs = Date.now()): HookEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const text = (key: string, max: number) => (typeof o[key] === 'string' ? (o[key] as string).trim().slice(0, max) : '');

  const eventId = text('eventId', 300);
  const workbenchId = text('workbenchId', 40);
  const kind = text('kind', 40);
  if (!eventId || !Object.hasOwn(WORKBENCHES, workbenchId) || !Object.hasOwn(KIND_STATUS, kind)) return null;

  // 时间缺失、无效或在未来时按当前时间算，避免状态被“未来事件”锁住
  const parsed = Date.parse(text('occurredAt', 40));
  const occurredMs = Number.isFinite(parsed) ? Math.min(parsed, nowMs) : nowMs;
  return {
    eventId,
    workbenchId,
    sessionId: text('sessionId', 200),
    kind: kind as HookKind,
    project: text('project', 80) || '-',
    summary: text('summary', 200),
    occurredAt: new Date(occurredMs).toISOString(),
    source: text('source', 80) || 'hook',
  };
}

const MAX_SEEN = 1000;
const STATUS_TTL_MS: Partial<Record<HookKind, number>> = { working: 30 * 60_000 };
const DEFAULT_TTL_MS = 15 * 60_000;
const LOG_GRACE_MS = 5_000;
const REPEAT_WINDOW_MS = 3_000;

export class HookEventStore {
  private seen = new Set<string>();
  private latest = new Map<AgentId, HookEvent>();
  private lastBySession = new Map<string, HookEvent>();

  /** 返回 false 表示事件重复，调用方应忽略。 */
  accept(ev: HookEvent): boolean {
    if (this.seen.has(ev.eventId)) return false;
    this.seen.add(ev.eventId);
    if (this.seen.size > MAX_SEEN) this.seen.delete(this.seen.values().next().value!);

    // Kiro 不提供轮次 ID 和时间戳，eventId 每次都不同；同一会话短时间内连续的同类事件也算重复
    const key = JSON.stringify([ev.workbenchId, ev.sessionId, ev.project]);
    const last = this.lastBySession.get(key);
    const gap = last ? Date.parse(ev.occurredAt) - Date.parse(last.occurredAt) : Infinity;
    if (last?.kind === ev.kind && Math.abs(gap) < REPEAT_WINDOW_MS) return false;
    if (gap >= 0) {
      this.lastBySession.delete(key); // 重新插入，让 Map 保持最近使用顺序
      this.lastBySession.set(key, ev);
      if (this.lastBySession.size > MAX_SEEN) this.lastBySession.delete(this.lastBySession.keys().next().value!);
    }

    const id = agentIdForEvent(ev);
    const current = this.latest.get(id);
    if (!current || Date.parse(ev.occurredAt) >= Date.parse(current.occurredAt)) this.latest.set(id, ev);
    return true;
  }

  /** 把仍然有效的 Hook 状态覆盖到日志扫描结果上；更新的日志活动优先。 */
  overlay(agents: Record<AgentId, AgentSnapshot>, nowMs = Date.now()): void {
    for (const [id, ev] of this.latest) {
      const base = agents[id];
      const at = Date.parse(ev.occurredAt);
      if (nowMs - at > (STATUS_TTL_MS[ev.kind] ?? DEFAULT_TTL_MS)) continue;
      if (base.updatedAt && Date.parse(base.updatedAt) > at + LOG_GRACE_MS) continue;
      const wb = WORKBENCHES[ev.workbenchId];
      // 共用角色时，不能因 Cursor 结束就掩盖仍在运行的 Antigravity
      if (wb.sharesRole && base.status === 'working') continue;

      agents[id] = {
        ...base,
        status: KIND_STATUS[ev.kind],
        summary: [wb.label, ev.project, ev.summary].filter((s) => s && s !== '-').join(' · '),
        project: ev.project,
        updatedAt: ev.occurredAt,
        confidence: 'high',
        evidence: `${HOOK_EVIDENCE_PREFIX} ${wb.label}/${ev.kind}`,
      };
    }
  }
}

/** 生成转发给 relay 的 agent_event；relay 会据此发锁屏推送，所以开工/手动中止返回 null。 */
export function toAgentEvent(ev: HookEvent): Record<string, unknown> | null {
  const label = WORKBENCHES[ev.workbenchId].label;
  const titles: Partial<Record<HookKind, string>> = {
    done: t(`✨ ${label} 任务完成！`, `✨ ${label} finished!`),
    waiting_approval: t(`✋ ${label} 正在等你批准`, `✋ ${label} needs your approval`),
    error: t(`⚠️ ${label} 任务出错了`, `⚠️ ${label} ran into an error`),
    quota_exhausted: t(`😵 ${label} 额度耗尽`, `😵 ${label} is out of quota`),
  };
  const title = titles[ev.kind];
  if (!title) return null;
  return {
    type: 'agent_event',
    agentId: agentIdForEvent(ev),
    title,
    body: [ev.project, ev.summary].filter((s) => s && s !== '-').join(' · '),
    ...ev,
  };
}

const MAX_BODY_BYTES = 64 * 1024;

export function startHookServer(
  store: HookEventStore,
  onEvent: (ev: HookEvent) => void,
  port = DEFAULT_HOOK_PORT
): http.Server {
  const server = http.createServer((req, res) => {
    const reply = (code: number, body: object) => {
      res.writeHead(code, { 'content-type': 'application/json', connection: 'close' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || req.url !== '/hook') return reply(404, { ok: false });
    // 仅接受本机脚本：浏览器跨站 POST 会带 Origin，且无法免预检发送 application/json
    if (req.headers.origin || !req.headers['content-type']?.startsWith('application/json')) {
      return reply(403, { ok: false });
    }

    const chunks: Buffer[] = [];
    let size = 0;
    req.on('error', () => {});
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
    });
    req.on('end', () => {
      if (size > MAX_BODY_BYTES) return reply(413, { ok: false });
      let ev: HookEvent | null = null;
      try {
        ev = parseHookEvent(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        // 无效 JSON，下面统一返回 400
      }
      if (!ev) return reply(400, { ok: false });
      const fresh = store.accept(ev);
      reply(200, { ok: true, duplicate: !fresh });
      if (fresh) onEvent(ev);
    });
  });
  server.on('error', (err) => {
    console.error(`[desktop-agent] Hook 接收器不可用 (127.0.0.1:${port}):`, err.message);
  });
  server.listen(port, '127.0.0.1');
  return server;
}
