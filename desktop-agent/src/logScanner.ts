import fs from 'node:fs';
import path from 'node:path';

export type AgentId = 'gemini' | 'claude' | 'gpt';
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
  let latest: { filePath: string; mtimeMs: number } | null = null;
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
        summary: `${project} · 触发额度/限流上限`,
        project,
        updatedAt,
        confidence: 'high',
        evidence: '结构化错误字段命中额度上限',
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
        summary: `${project} · 等待确认批准`,
        project,
        updatedAt,
        confidence: 'medium',
        evidence: '最新事件包含审批请求',
        activeSessions,
      };
    }
    return {
      id,
      name,
      status: 'working',
      summary: `${project} · 刚刚有活跃输出`,
      project,
      updatedAt,
      confidence: 'high',
      evidence: `日志 ${Math.round(ageMs / 1000)} 秒前更新`,
      activeSessions,
    };
  }

  if (ageMs < 15 * 60_000) {
    return {
      id,
      name,
      status: 'done',
      summary: `${project} · 本轮刚告一段落`,
      project,
      updatedAt,
      confidence: 'medium',
      evidence: `日志 ${Math.round(ageMs / 60_000)} 分钟前更新`,
      activeSessions,
    };
  }

  if (ageMs < 60 * 60_000) {
    return {
      id,
      name,
      status: 'slacking',
      summary: `${project} · 暂时空闲摸鱼中`,
      project,
      updatedAt,
      confidence: 'low',
      evidence: `超过 ${Math.round(ageMs / 60_000)} 分钟无新日志`,
      activeSessions,
    };
  }

  return {
    id,
    name,
    status: 'sleeping',
    summary: `${project} · 长时间未活动`,
    project,
    updatedAt,
    confidence: 'low',
    evidence: '超过 1 小时无新日志',
    activeSessions,
  };
}

export function scanAllAgents(opts: {
  claudeDir: string;
  codexDir: string;
  geminiDir: string;
  nowMs?: number;
}): Record<AgentId, AgentSnapshot> {
  const nowMs = opts.nowMs ?? Date.now();

  const claudeFile = findLatestFile(opts.claudeDir, '.jsonl', 3);
  const claude: AgentSnapshot = claudeFile
    ? classifyFromEvents(
        'claude',
        'Claude',
        path.basename(path.dirname(claudeFile.filePath)),
        parseStructuredEvents(readTailLines(claudeFile.filePath)),
        claudeFile.mtimeMs,
        nowMs,
        claudeFile.count
      )
    : {
        id: 'claude',
        name: 'Claude',
        status: 'unknown',
        summary: '未发现近期会话日志',
        project: '-',
        updatedAt: null,
        confidence: 'low',
        evidence: '日志目录无 .jsonl 文件',
      };

  const codexFile = findLatestFile(opts.codexDir, '.jsonl', 5);
  const gpt: AgentSnapshot = codexFile
    ? classifyFromEvents(
        'gpt',
        'GPT (Codex)',
        path.basename(codexFile.filePath, '.jsonl'),
        parseStructuredEvents(readTailLines(codexFile.filePath)),
        codexFile.mtimeMs,
        nowMs,
        codexFile.count
      )
    : {
        id: 'gpt',
        name: 'GPT (Codex)',
        status: 'unknown',
        summary: '未发现近期 Codex 会话',
        project: '-',
        updatedAt: null,
        confidence: 'low',
        evidence: '日志目录无 .jsonl 文件',
      };

  // Scan Antigravity's real brain/<id>/.system_generated/logs/transcript.jsonl (never noisy .db-wal!)
  const brainDir = path.join(opts.geminiDir, 'brain');
  const geminiFile = findLatestFile(brainDir, 'transcript.jsonl', 4);
  let gemini: AgentSnapshot;
  if (geminiFile) {
    const ageMs = Math.max(0, nowMs - geminiFile.mtimeMs);
    const tail = parseStructuredEvents(readTailLines(geminiFile.filePath));
    const last = tail[tail.length - 1];
    const lastType = String(last?.type ?? '').toUpperCase();
    const lastStatus = String(last?.status ?? '').toUpperCase();
    const isFinalReply = lastType === 'PLANNER_RESPONSE' && lastStatus === 'DONE';

    let status: AgentStatus = 'sleeping';
    let summary = 'Antigravity 近期空闲';
    if (!isFinalReply && ageMs < 45_000) {
      status = 'working';
      summary = 'Antigravity 主控正在思考与执行中';
    } else if (ageMs < 20 * 60_000) {
      status = 'done';
      summary = 'Antigravity 本轮回复已完成';
    }

    gemini = {
      id: 'gemini',
      name: 'Gemini',
      status,
      summary,
      project: 'Antigravity',
      updatedAt: new Date(geminiFile.mtimeMs).toISOString(),
      confidence: 'high',
      evidence: `transcript.jsonl 末条 ${lastType || 'UNKNOWN'} (${Math.round(ageMs / 1000)}秒前)`,
    };
  } else {
    gemini = {
      id: 'gemini',
      name: 'Gemini',
      status: 'unknown',
      summary: '未检测到 Antigravity 活跃记录',
      project: 'Antigravity',
      updatedAt: null,
      confidence: 'low',
      evidence: '目录无活跃会话文件',
    };
  }

  return { gemini, claude, gpt };
}
