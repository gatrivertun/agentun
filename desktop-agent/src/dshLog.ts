import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import type { AgentSnapshot } from './logScanner.ts';
import { t } from './lang.ts';

// DeepSeek Harness 把每个会话记成一份 zstd 压缩的事件日志，里面有明确的 turn/start 和 turn/end。

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const MAX_LOG_BYTES = 8 * 1024 * 1024;
/** 很久没有新事件的“进行中”多半是程序被直接关掉了 */
const STALE_TURN_MS = 30 * 60_000;
const DONE_MS = 15 * 60_000;
const IDLE_MS = 60 * 60_000;

/** 日志是多个 zstd 帧依次追加的；正在写入的最后一帧可能不完整，跳过即可。 */
export function readFrames(buf: Buffer): string {
  const decompress = (zlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
  if (!decompress) return ''; // Node 22.15 以下没有 zstd
  const starts: number[] = [];
  for (let i = buf.indexOf(ZSTD_MAGIC); i >= 0; i = buf.indexOf(ZSTD_MAGIC, i + 4)) starts.push(i);
  let out = '';
  let from = 0;
  while (from < starts.length) {
    // 压缩数据里也可能碰巧出现同样的四个字节，解不开就并入下一段再试
    let to = from + 1;
    let ok = false;
    for (; to <= Math.min(starts.length, from + 4); to++) {
      try {
        out += decompress(buf.subarray(starts[from], starts[to] ?? buf.length)).toString('utf8');
        ok = true;
        break;
      } catch {
        // 继续往后拼
      }
    }
    from = ok ? to : from + 1;
  }
  return out;
}

export interface DshSession {
  id: string;
  project: string;
  open: boolean;
  failed: boolean;
  waiting: boolean;
  turn: number;
  lastEventMs: number;
}

export function parseDshSession(text: string): DshSession | null {
  const s: DshSession = { id: '', project: '-', open: false, failed: false, waiting: false, turn: 0, lastEventMs: 0 };
  let child = false;
  for (const line of text.split('\n')) {
    let ev: { type?: string; id?: string; cwd?: string; time?: number; delegationDepth?: number; data?: Record<string, unknown> };
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.type === 'session') {
      s.id = String(ev.id ?? '');
      s.project = String(ev.cwd ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '-';
      child = Number(ev.delegationDepth ?? 0) > 0;
    } else if (ev.type === 'turn/start') {
      s.open = true;
      s.failed = false;
      s.turn = Number(ev.data?.turn ?? s.turn + 1);
    } else if (ev.type === 'approval/asked') {
      s.waiting = true;
    } else if (ev.type === 'approval/decided') {
      s.waiting = false;
    } else if (ev.type === 'turn/end') {
      s.open = false;
      s.waiting = false;
      const kind = (ev.data?.reason as { kind?: string } | undefined)?.kind;
      s.failed = kind === 'error' || kind === 'failed';
    }
    if (typeof ev.time === 'number') s.lastEventMs = Math.max(s.lastEventMs, ev.time);
  }
  // 子任务的结束不算整轮结束
  return s.id && !child ? s : null;
}

const cache = new Map<string, { mtimeMs: number; size: number; session: DshSession | null }>();

export function scanDsh(home: string, nowMs = Date.now()): DshSession[] {
  const root = path.join(home, 'sessions');
  const files: { file: string; mtimeMs: number; size: number }[] = [];
  const list = (dir: string): fs.Dirent[] => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
  };
  for (const ws of list(root)) {
    if (!ws.isDirectory()) continue;
    for (const ses of list(path.join(root, ws.name))) {
      if (!ses.isDirectory()) continue;
      const dir = path.join(root, ws.name, ses.name);
      for (const f of list(dir)) {
        if (!/^session\..*\.jsonl\.zstd$/.test(f.name)) continue;
        try {
          const st = fs.statSync(path.join(dir, f.name));
          if (nowMs - st.mtimeMs < 24 * 3600_000) files.push({ file: path.join(dir, f.name), mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // 刚被删掉
        }
      }
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const out: DshSession[] = [];
  for (const { file, mtimeMs, size } of files.slice(0, 8)) {
    let hit = cache.get(file);
    if (!hit || hit.mtimeMs !== mtimeMs || hit.size !== size) {
      let session: DshSession | null = null;
      try {
        if (size <= MAX_LOG_BYTES) session = parseDshSession(readFrames(fs.readFileSync(file)));
      } catch {
        // 被占用，下次再读
      }
      hit = { mtimeMs, size, session };
      cache.set(file, hit);
      if (cache.size > 50) cache.delete(cache.keys().next().value!);
    }
    if (hit.session) out.push(hit.session);
  }
  return out;
}

export function dshSnapshot(sessions: DshSession[], nowMs = Date.now()): AgentSnapshot | null {
  const running = sessions.find((s) => s.open && nowMs - s.lastEventMs < STALE_TURN_MS);
  const top = running ?? [...sessions].sort((a, b) => b.lastEventMs - a.lastEventMs)[0];
  if (!top) return null;
  const age = nowMs - top.lastEventMs;
  const [status, text] = running?.waiting
    ? (['waiting_approval', t('等你批准操作', 'waiting for your approval')] as const)
    : running
    ? (['working', t('正在处理任务', 'working on a task')] as const)
    : top.failed && age < DONE_MS
      ? (['stuck', t('这一轮出错了', 'the last turn failed')] as const)
      : age < DONE_MS
        ? (['done', t('本轮已完成', 'finished this turn')] as const)
        : age < IDLE_MS
          ? (['slacking', t('暂时空闲', 'idle for now')] as const)
          : (['sleeping', t('很久没动静了', 'quiet for a while')] as const);
  return {
    id: 'deepseek',
    name: 'DeepSeek',
    status,
    summary: `${top.project} · ${text}`,
    project: top.project,
    updatedAt: new Date(top.lastEventMs).toISOString(),
    confidence: 'high',
    evidence: t('DSH 会话日志', 'DSH session log'),
    activeSessions: sessions.length,
  };
}

/** 只报告启动之后新结束的整轮 */
export class DshTurnWatcher {
  private seen: Map<string, string> | null = null;

  finished(sessions: DshSession[]): DshSession[] {
    const next = new Map(sessions.map((s) => [s.id, `${s.turn}:${s.open ? 1 : 0}`]));
    const before = this.seen;
    this.seen = new Map([...(before ?? []), ...next]);
    if (!before) return [];
    return sessions.filter((s) => !s.open && s.turn > 0 && before.get(s.id) !== next.get(s.id));
  }
}
