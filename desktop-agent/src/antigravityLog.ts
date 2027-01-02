import { t } from './lang.ts';
import fs from 'node:fs';
import path from 'node:path';
import { parseStructuredEvents, readTailLines, type AgentSnapshot } from './logScanner.ts';

// Antigravity 常常先回一句话，等后台命令 / 子代理 / 定时器结束后再自动继续。
// 所以“最后一条是普通回复”不等于整轮结束，还要确认没有未完成的后台任务。
const TAIL_BYTES = 4 * 1024 * 1024; // 要能覆盖整轮，64KB 不够
const ACTIVE_WINDOW_MS = 24 * 3600_000;
const SETTLE_MS = 15_000; // 最终回复后再静默这么久才算结束
const IDLE_MS = 15 * 60_000; // 未写出最终回复却长时间无新日志：视为中断，不算完成
const PENDING_TTL_MS = 3600_000; // 防止常驻的 dev server 让本轮永远不结束
const OLD_PENDING_TTL_MS = 15 * 60_000; // 更早轮次遗留的任务
const DONE_VISIBLE_MS = 20 * 60_000;

const UUID = '[0-9a-f]{8}-[0-9a-f-]{27}';
const TASK = `${UUID}/task-\\d+`;
const RE_STARTED = new RegExp(`running as a background task with task id: (${TASK})`);
const RE_TIMER = /Task Description: Timer: (?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/;
const RE_SUBAGENT = new RegExp(`"conversationId":\\s*"(${UUID})"`, 'g');
const RE_CANCELLED = new RegExp(`Task "(${TASK})" cancell?ed`);
const RE_TASK_STATUS = new RegExp(`Task: (${TASK})[\\s\\S]*?Status: (\\w+)`);
const RE_SENDER = new RegExp(`sender=(${UUID}(?:/task-\\d+)?)`);

export type TurnState = 'working' | 'done' | 'idle';

interface Pending {
  at: number;
  ttl: number;
  turn: number;
}

/** 与当前时间无关的解析结果，可按文件缓存。 */
export interface TurnInfo {
  /** 最终回复的标识；null 表示本轮还没写出最终回复 */
  turnId: string | null;
  cancelled: boolean;
  /** 所有后台任务最迟失效的时间，0 表示没有 */
  pendingUntil: number;
}

export function analyzeTurn(events: Record<string, unknown>[]): TurnInfo {
  const pending = new Map<string, Pending>();
  let turn = 0;

  for (const ev of events) {
    const type = String(ev.type ?? '');
    const text = typeof ev.content === 'string' ? ev.content : '';
    const at = Date.parse(String(ev.created_at ?? '')) || 0;

    if (type === 'USER_INPUT') {
      turn++;
    } else if (type === 'GENERIC') {
      const started = ev.status === 'RUNNING' ? RE_STARTED.exec(text) : null;
      if (started) {
        const t = RE_TIMER.exec(text);
        const timerMs = t ? (Number(t[1] ?? 0) * 3600 + Number(t[2] ?? 0) * 60 + Number(t[3] ?? 0) + 60) * 1000 : 0;
        pending.set(started[1], { at, ttl: timerMs || PENDING_TTL_MS, turn });
      }
      if (text.includes('Created the following subagent')) {
        for (const m of text.matchAll(RE_SUBAGENT)) pending.set(m[1], { at, ttl: PENDING_TTL_MS, turn });
      }
      const cancelled = RE_CANCELLED.exec(text);
      if (cancelled) pending.delete(cancelled[1]);
      const status = RE_TASK_STATUS.exec(text);
      if (status && status[2] !== 'RUNNING') pending.delete(status[1]);
    } else if (type === 'SYSTEM_MESSAGE') {
      const sender = RE_SENDER.exec(text)?.[1];
      if (!sender) continue;
      // “仍在运行”只是心跳，任务并没有结束
      if (text.slice(0, 600).includes('command is still running')) pending.set(sender, { at, ttl: PENDING_TTL_MS, turn });
      else pending.delete(sender);
    }
  }

  const last = events[events.length - 1];
  const isReply = last?.type === 'PLANNER_RESPONSE';
  const hasTools = Array.isArray(last?.tool_calls) && last.tool_calls.length > 0;
  let pendingUntil = 0;
  for (const p of pending.values()) {
    const ttl = p.turn === turn ? p.ttl : Math.min(p.ttl, OLD_PENDING_TTL_MS);
    pendingUntil = Math.max(pendingUntil, p.at + ttl);
  }
  return {
    turnId: isReply && last.status === 'DONE' && !hasTools ? `${last.step_index}@${last.created_at}` : null,
    cancelled: isReply && last.status === 'CANCELED',
    pendingUntil,
  };
}

export function turnState(info: TurnInfo, mtimeMs: number, nowMs: number): TurnState {
  const age = nowMs - mtimeMs;
  if (info.cancelled) return 'idle';
  if (info.turnId) return nowMs < info.pendingUntil || age < SETTLE_MS ? 'working' : 'done';
  return age < IDLE_MS ? 'working' : 'idle';
}

export interface ConversationTurn {
  id: string;
  state: TurnState;
  turnId: string | null;
  waitingBackground: boolean;
  mtimeMs: number;
}

const mainCache = new Map<string, boolean>();
const infoCache = new Map<string, { mtimeMs: number; size: number; info: TurnInfo }>();

/** 子代理的首条记录来自 SYSTEM；只有用户发起的主会话才算一轮任务。 */
function isMainConversation(file: string): boolean {
  const known = mainCache.get(file);
  if (known !== undefined) return known;
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(512);
    const head = buf.toString('utf8', 0, fs.readSync(fd, buf, 0, buf.length, 0));
    const source = /"source"\s*:\s*"(\w+)"/.exec(head)?.[1];
    if (!source) return false; // 刚创建、首行还没写完，下次再判断
    mainCache.set(file, source !== 'SYSTEM');
    return source !== 'SYSTEM';
  } finally {
    fs.closeSync(fd);
  }
}

export function scanConversations(geminiDir: string, nowMs = Date.now()): ConversationTurn[] {
  const brain = path.join(geminiDir, 'brain');
  let ids: string[];
  try {
    ids = fs.readdirSync(brain);
  } catch {
    return [];
  }
  const found: ConversationTurn[] = [];
  for (const id of ids) {
    const file = path.join(brain, id, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      const st = fs.statSync(file);
      if (nowMs - st.mtimeMs > ACTIVE_WINDOW_MS || !isMainConversation(file)) continue;
      let cached = infoCache.get(file);
      if (!cached || cached.mtimeMs !== st.mtimeMs || cached.size !== st.size) {
        const events = parseStructuredEvents(readTailLines(file, TAIL_BYTES));
        if (!events.length) continue;
        cached = { mtimeMs: st.mtimeMs, size: st.size, info: analyzeTurn(events) };
        infoCache.set(file, cached);
      }
      found.push({
        id,
        state: turnState(cached.info, st.mtimeMs, nowMs),
        turnId: cached.info.turnId,
        waitingBackground: cached.info.turnId !== null && nowMs < cached.info.pendingUntil,
        mtimeMs: st.mtimeMs,
      });
    } catch {
      // 文件不存在或暂时被占用
    }
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** 汇总成 Gemini 的状态：任一主会话在干活就算工作中。 */
export function antigravitySnapshot(convs: ConversationTurn[], nowMs = Date.now()): AgentSnapshot {
  const base = { id: 'gemini', name: 'Gemini', project: 'Antigravity' } as const;
  const top = convs.find((c) => c.state === 'working') ?? convs[0];
  if (!top) {
    return {
      ...base,
      status: 'unknown',
      summary: t('未检测到 Antigravity 近期活动', 'No recent Antigravity activity'),
      updatedAt: null,
      confidence: 'low',
      evidence: t('24 小时内无主会话日志', 'no session log in the last 24 hours'),
    };
  }
  const ageMs = Math.max(0, nowMs - top.mtimeMs);
  const view =
    top.state === 'working'
      ? { status: 'working', summary: top.waitingBackground ? t('Antigravity 正在等待后台任务', 'Antigravity is waiting for background tasks') : t('Antigravity 主控正在思考与执行中', 'Antigravity is thinking and working') }
      : top.state === 'done' && (ageMs < DONE_VISIBLE_MS)
        ? { status: 'done', summary: t('Antigravity 整轮任务已完成', 'Antigravity finished the whole task') }
        : { status: 'sleeping', summary: t('Antigravity 近期空闲', 'Antigravity is idle') };
  return {
    ...base,
    ...(view as Pick<AgentSnapshot, 'status' | 'summary'>),
    updatedAt: new Date(top.mtimeMs).toISOString(),
    confidence: 'high',
    evidence: t(`主会话日志：${top.state} (${Math.round(ageMs / 1000)} 秒前)`, `session log: ${top.state} (${Math.round(ageMs / 1000)}s ago)`),
    activeSessions: convs.length,
  };
}

/** 每个主会话的每一轮只报告一次完成；启动时已经结束的不补报。 */
export class TurnWatcher {
  private reported: Map<string, string> | null = null;

  finished(convs: ConversationTurn[]): ConversationTurn[] {
    const first = this.reported === null;
    const reported = (this.reported ??= new Map());
    const fresh: ConversationTurn[] = [];
    for (const c of convs) {
      if (c.state !== 'done' || !c.turnId || reported.get(c.id) === c.turnId) continue;
      reported.set(c.id, c.turnId);
      if (!first) fresh.push(c);
    }
    return fresh;
  }
}
