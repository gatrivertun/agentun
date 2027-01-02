import fs from 'node:fs';
import path from 'node:path';
import type { AgentQuota } from './quota.ts';
import type { AgentBalance } from './balance.ts';
import { t } from './lang.ts';
import { antigravitySnapshot, scanConversations } from './antigravityLog.ts';

export type AgentId = 'gemini' | 'claude' | 'gpt' | 'deepseek';
export const AGENT_IDS: AgentId[] = ['gemini', 'claude', 'gpt', 'deepseek'];
export type AgentStatus =
  | 'unknown'
  | 'working'
  | 'waiting_approval'
  | 'done'
  | 'slacking'
  | 'sleeping'
  | 'stuck'
  | 'quota_exhausted';

export interface AgentSnapshot {
  id: AgentId;
  name: string;
  status: AgentStatus;
  summary: string;
  project: string;
  updatedAt: string | null;
  confidence: 'high' | 'medium' | 'low';
  evidence: string;
  activeSessions?: number;
  quota?: AgentQuota;
  /** 按量付费的模型显示余额 */
  balance?: AgentBalance;
}

const TAIL_BYTES = 64 * 1024;

export function readTailLines(filePath: string, maxBytes = TAIL_BYTES): string[] {
  try {
    const stat = fs.statSync(filePath);
    const start = Math.max(0, stat.size - maxBytes);
    const length = stat.size - start;
    if (length <= 0) return [];

    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, start);
      const text = buf.toString('utf8');
      const lines = text.split(/\r?\n/);
      // If we started mid-file, drop the first potentially truncated line
      if (start > 0 && lines.length > 0) lines.shift();
      // Drop trailing empty or incomplete JSON line
      return lines.filter((line) => line.trim().length > 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Gracefully fallback to mtime-based status if file is locked or unreadable
    return [];
  }
}

export function findLatestFile(
  rootDir: string,
  ext: string,
  maxDepth = 4
): { filePath: string; mtimeMs: number; count: number } | null {
  if (!fs.existsSync(rootDir)) return null;
  let latest = null as { filePath: string; mtimeMs: number } | null;
  let count = 0;

  function walk(dir: string, depth: number): void {
    if (depth > maxDepth) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(ext)) {
        count++;
        try {
          const st = fs.statSync(full);
          if (!latest || st.mtimeMs > latest.mtimeMs) {
            latest = { filePath: full, mtimeMs: st.mtimeMs };
          }
        } catch {
          // ignore unreadable file
        }
      }
    }
  }

  walk(rootDir, 0);
  if (!latest) return null;
  return { ...latest, count };
}

export function parseStructuredEvents(lines: string[]): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') {
        events.push(parsed as Record<string, unknown>);
      }
    } catch {
      // discard incomplete or malformed line
    }
  }
  return events;
}

export function isStructuredQuotaError(ev: Record<string, unknown>): boolean {
  const type = String(ev.type ?? '').toLowerCase();
  const errObj = ev.error && typeof ev.error === 'object' ? (ev.error as Record<string, unknown>) : null;
  const errCode = String(errObj?.code ?? errObj?.type ?? ev.error_code ?? '').toLowerCase();
  const errMsg = String(errObj?.message ?? '').toLowerCase();

  if (
    errCode.includes('rate_limit') ||
    errCode.includes('quota') ||
    errCode.includes('usage_limit') ||
    errCode.includes('insufficient_quota')
  ) {
    return true;
  }
  if (
    (type.includes('error') || errObj !== null) &&
    (errMsg.includes('usage limit') || errMsg.includes('rate limit') || errMsg.includes('quota exceeded'))
  ) {
    return true;
  }
  return false;
}

export function classifyFromEvents(
  id: AgentId,
  name: string,
  project: string,
  events: Record<string, unknown>[],
  mtimeMs: number,
  nowMs = Date.now(),
  activeSessions = 1
): AgentSnapshot {
  const ageMs = Math.max(0, nowMs - mtimeMs);
  const updatedAt = new Date(mtimeMs).toISOString();

  // Check last 5 structured events for quota errors
  const recent = events.slice(-5);
  for (let i = recent.length - 1; i >= 0; i--) {
    if (isStructuredQuotaError(recent[i])) {
      return {
        id,
        name,
        status: 'quota_exhausted',
        summary: `${project} · ${t('触发额度上限', 'hit the usage limit')}`,
        project,
        updatedAt,
        confidence: 'high',
        evidence: t('日志里有额度错误', 'usage limit error in the log'),
        activeSessions,
      };
    }
  }

  const last = recent[recent.length - 1];
  const lastType = String(last?.type ?? '').toLowerCase();

  if (ageMs < 25_000) {
    if (lastType.includes('approval') || lastType.includes('permission')) {
      return {
        id,
        name,
        status: 'waiting_approval',
        summary: `${project} · ${t('等待确认批准', 'waiting for approval')}`,
        project,
        updatedAt,
        confidence: 'medium',
        evidence: t('最新事件包含审批请求', 'the last event is an approval request'),
        activeSessions,
      };
    }
    return {
      id,
      name,
      status: 'working',
      summary: `${project} · ${t('刚刚有活跃输出', 'active just now')}`,
      project,
      updatedAt,
      confidence: 'high',
      evidence: t(`日志 ${Math.round(ageMs / 1000)} 秒前更新`, `log updated ${Math.round(ageMs / 1000)}s ago`),
      activeSessions,
    };
  }

  if (ageMs < 15 * 60_000) {
    return {
      id,
      name,
      status: 'done',
      summary: `${project} · ${t('本轮刚告一段落', 'finished a moment ago')}`,
      project,
      updatedAt,
      confidence: 'medium',
      evidence: t(`日志 ${Math.round(ageMs / 60_000)} 分钟前更新`, `log updated ${Math.round(ageMs / 60_000)} min ago`),
      activeSessions,
    };
  }

  if (ageMs < 60 * 60_000) {
    return {
      id,
      name,
      status: 'slacking',
      summary: `${project} · ${t('暂时空闲摸鱼中', 'taking a break')}`,
      project,
      updatedAt,
      confidence: 'low',
      evidence: t(`超过 ${Math.round(ageMs / 60_000)} 分钟无新日志`, `no new log for ${Math.round(ageMs / 60_000)} min`),
      activeSessions,
    };
  }

  return {
    id,
    name,
    status: 'sleeping',
    summary: `${project} · ${t('长时间未活动', 'quiet for a long time')}`,
    project,
    updatedAt,
    confidence: 'low',
    evidence: t('超过 1 小时无新日志', 'no new log for over an hour'),
    activeSessions,
  };
}

function emptySnapshot(id: AgentId, name: string): AgentSnapshot {
  return {
    id,
    name,
    status: 'unknown',
    summary: t('还没发现它的会话', 'No sessions found yet'),
    project: '-',
    updatedAt: null,
    confidence: 'low',
    evidence: t('没有找到本地日志', 'no local log found'),
  };
}

/** 日志目录名把中文和符号都换成了横杠，所以用日志里记的真实路径取文件夹名 */
function projectOf(events: Record<string, unknown>[], fallback: string): string {
  for (let i = events.length - 1; i >= 0; i--) {
    const payload = events[i].payload as { cwd?: unknown } | undefined;
    const cwd = events[i].cwd ?? payload?.cwd;
    if (typeof cwd === 'string' && cwd) return cwd.split(/[\\/]/).filter(Boolean).pop() ?? fallback;
  }
  return fallback;
}

/** DeepSeek、GLM 这类常常套在 Claude Code 里用，要看实际模型名才知道是谁在干活。 */
export function modelOwner(events: Record<string, unknown>[]): 'claude' | 'deepseek' | 'other' {
  for (let i = events.length - 1; i >= 0; i--) {
    const message = events[i].message as { model?: unknown } | undefined;
    const model = typeof message?.model === 'string' ? message.model.toLowerCase() : '';
    if (!model || model === '<synthetic>') continue;
    if (model.includes('deepseek')) return 'deepseek';
    return model.includes('claude') ? 'claude' : 'other';
  }
  return 'claude';
}

function recentClaudeFiles(root: string, max: number): { filePath: string; mtimeMs: number }[] {
  const files: { filePath: string; mtimeMs: number }[] = [];
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 3) walk(full, depth + 1);
      } else if (e.name.endsWith('.jsonl')) {
        try {
          files.push({ filePath: full, mtimeMs: fs.statSync(full).mtimeMs });
        } catch {
          // 刚被移走
        }
      }
    }
  };
  walk(root, 0);
  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, max);
}

export function scanAllAgents(opts: {
  claudeDir: string;
  codexDir: string;
  geminiDir: string;
  nowMs?: number;
}): Record<AgentId, AgentSnapshot> {
  const nowMs = opts.nowMs ?? Date.now();

  const claudeLike = { claude: null as AgentSnapshot | null, deepseek: null as AgentSnapshot | null };
  const claudeFiles = recentClaudeFiles(opts.claudeDir, 12);
  for (const file of claudeFiles) {
    const events = parseStructuredEvents(readTailLines(file.filePath));
    const id = modelOwner(events);
    if (id === 'other' || claudeLike[id]) continue;
    const name = id === 'claude' ? 'Claude' : 'DeepSeek';
    claudeLike[id] = classifyFromEvents(id, name, projectOf(events, path.basename(path.dirname(file.filePath))), events, file.mtimeMs, nowMs, claudeFiles.length);
    if (claudeLike.claude && claudeLike.deepseek) break;
  }

  const codexFile = findLatestFile(opts.codexDir, '.jsonl', 5);
  const codexEvents = codexFile ? parseStructuredEvents(readTailLines(codexFile.filePath)) : [];
  const gpt: AgentSnapshot = codexFile
    ? classifyFromEvents(
        'gpt',
        'GPT (Codex)',
        projectOf(codexEvents, 'Codex'),
        codexEvents,
        codexFile.mtimeMs,
        nowMs,
        codexFile.count
      )
    : emptySnapshot('gpt', 'GPT (Codex)');

  const gemini = antigravitySnapshot(scanConversations(opts.geminiDir, nowMs), nowMs);

  return {
    gemini,
    claude: claudeLike.claude ?? emptySnapshot('claude', 'Claude'),
    gpt,
    deepseek: claudeLike.deepseek ?? emptySnapshot('deepseek', 'DeepSeek'),
  };
}
