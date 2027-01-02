import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { t } from './lang.ts';
import { parseStructuredEvents, readTailLines, type AgentId, type AgentSnapshot } from './logScanner.ts';

// 只通过官方命令和本地日志读额度，不读取、不转发任何登录凭据。

export interface QuotaWindow {
  key: 'five_hour' | 'weekly';
  usedPercent: number;
  /** null 表示窗口已重置，还没有开始新的计时 */
  resetsAt: string | null;
  windowMinutes: number;
}

export interface AgentQuota {
  windows: QuotaWindow[];
  capturedAt: string;
  /** 官方提前清零的时间，24 小时内有效 */
  earlyResetAt?: string;
}

export type QuotaMap = Partial<Record<AgentId, AgentQuota>>;

const FIVE_HOURS = 300;
const ONE_WEEK = 7 * 24 * 60;
const WARN_PERCENT = 80;
const label = (key: QuotaWindow['key']) => (key === 'five_hour' ? t('5 小时', '5-hour') : t('每周', 'weekly'));

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const clampPercent = (n: number) => Math.round(Math.min(100, Math.max(0, n)) * 10) / 10;

/** Codex：日志用下划线命名，app-server 用驼峰命名，字段含义相同。 */
export function parseCodexLimits(raw: unknown, capturedAt: string): AgentQuota | null {
  if (!isObj(raw)) return null;
  const windows: QuotaWindow[] = [];
  for (const w of [raw.primary, raw.secondary]) {
    if (!isObj(w)) continue;
    const used = Number(w.used_percent ?? w.usedPercent ?? NaN);
    const minutes = Number(w.window_minutes ?? w.windowDurationMins ?? NaN);
    const reset = Number(w.resets_at ?? w.resetsAt ?? NaN);
    if (!Number.isFinite(used) || !Number.isFinite(minutes)) continue;
    const key = minutes === FIVE_HOURS ? 'five_hour' : minutes === ONE_WEEK ? 'weekly' : null;
    if (!key) continue;
    windows.push({
      key,
      usedPercent: clampPercent(used),
      resetsAt: Number.isFinite(reset) && reset > 0 ? new Date(reset * 1000).toISOString() : null,
      windowMinutes: minutes,
    });
  }
  return windows.length ? { windows, capturedAt } : null;
}

function recentFiles(root: string, ext: string, max: number): string[] {
  const found: { file: string; mtimeMs: number }[] = [];
  // Codex 按 年/月/日 分目录，只进最近的几个，避免每次遍历全部历史
  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort().reverse();
    for (const name of dirs.slice(0, depth === 2 ? 7 : 2)) walk(path.join(dir, name), depth + 1);
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith(ext)) continue;
      const file = path.join(dir, e.name);
      try {
        found.push({ file, mtimeMs: fs.statSync(file).mtimeMs });
      } catch {
        // 文件刚被移走
      }
    }
  };
  walk(root, 0);
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, max).map((f) => f.file);
}

export function readCodexQuotaFromLogs(sessionsDir: string): AgentQuota | null {
  let best: AgentQuota | null = null;
  for (const file of recentFiles(sessionsDir, '.jsonl', 3)) {
    const events = parseStructuredEvents(readTailLines(file, 1024 * 1024));
    for (let i = events.length - 1; i >= 0; i--) {
      const payload = events[i].payload;
      const limits = isObj(payload) ? payload.rate_limits : null;
      // 触限时还会追加一条 limit_id=premium 的空记录，不能当成额度
      if (!isObj(limits) || (limits.limit_id && limits.limit_id !== 'codex')) continue;
      const quota = parseCodexLimits(limits, String(events[i].timestamp ?? ''));
      if (!quota || !Number.isFinite(Date.parse(quota.capturedAt))) continue;
      if (!best || Date.parse(quota.capturedAt) > Date.parse(best.capturedAt)) best = quota;
      break;
    }
  }
  return best;
}

/** 闲置时主动问 Codex 自带的 app-server；它用自己的登录，不消耗额度。 */
export function queryCodexAppServer(codexJs: string, timeoutMs = 20_000): Promise<AgentQuota | null> {
  return new Promise((resolve) => {
    if (!fs.existsSync(codexJs)) return resolve(null);
    const child = spawn(process.execPath, [codexJs, 'app-server'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      cwd: os.tmpdir(),
    });
    let done = false;
    let buffer = '';
    const finish = (quota: AgentQuota | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.end(); // stdin 关闭后 app-server 会自行退出
      setTimeout(() => child.exitCode === null && child.kill(), 3000).unref();
      resolve(quota);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    const send = (msg: Obj) => child.stdin.write(`${JSON.stringify(msg)}\n`);

    child.on('error', () => finish(null));
    child.on('exit', () => finish(null));
    child.stdin.on('error', () => finish(null));
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        let msg: Obj;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id === 1) {
          if (msg.error) return finish(null);
          send({ method: 'initialized' });
          send({ id: 2, method: 'account/rateLimits/read' });
        } else if (msg.id === 2) {
          const result = isObj(msg.result) ? msg.result.rateLimits : null;
          return finish(parseCodexLimits(result, new Date().toISOString()));
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agentun', title: 'agentun', version: '1.0.0' } } });
  });
}

/** 解析 `claude -p "/usage" --output-format stream-json`。格式被官方标为实验性，字段缺失时一律返回 null。 */
export function parseClaudeUsage(stdout: string): { quota: AgentQuota | null; spentTokens: boolean } {
  let quota: AgentQuota | null = null;
  let spentTokens = false;
  for (const ev of parseStructuredEvents(stdout.split(/\r?\n/))) {
    if (ev.type === 'result' && (Number(ev.num_turns ?? 0) > 0 || Number(ev.total_cost_usd ?? 0) > 0)) spentTokens = true;
    const limits = isObj(ev.usage_report) && isObj(ev.usage_report.rate_limits) ? ev.usage_report.rate_limits.limits : null;
    if (!Array.isArray(limits)) continue;
    const windows: QuotaWindow[] = [];
    for (const row of limits) {
      if (!isObj(row) || typeof row.percent !== 'number') continue;
      const key = row.kind === 'session' ? 'five_hour' : row.kind === 'weekly_all' ? 'weekly' : null;
      if (!key) continue; // 单个模型的子限额暂不显示
      const reset = Date.parse(String(row.resets_at ?? ''));
      windows.push({
        key,
        usedPercent: clampPercent(row.percent),
        resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
        windowMinutes: key === 'five_hour' ? FIVE_HOURS : ONE_WEEK,
      });
    }
    const at = Date.parse(String(ev.timestamp ?? ''));
    if (windows.length) quota = { windows, capturedAt: new Date(Number.isFinite(at) ? at : Date.now()).toISOString() };
  }
  return { quota, spentTokens };
}

interface RunResult {
  ok: boolean;
  stdout: string;
}

function run(bin: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve) => {
    if (!bin || !fs.existsSync(bin)) return resolve({ ok: false, stdout: '' });
    const child = execFile(
      bin,
      args,
      { cwd: os.tmpdir(), env, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => resolve({ ok: !err, stdout: String(stdout) })
    );
    child.stdin?.end();
  });
}

export async function queryClaude(bin: string, timeoutMs = 60_000): Promise<ReturnType<typeof parseClaudeUsage>> {
  // 去掉继承来的 Claude / API 变量，确保用的是本机自己的订阅登录
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => k === 'CLAUDE_CONFIG_DIR' || !/^(CLAUDE|ANTHROPIC)/i.test(k))
  );
  const args = ['-p', '/usage', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'];
  return parseClaudeUsage((await run(bin, args, env, timeoutMs)).stdout);
}

/** 解析 `agy usage --json`。官方给的是“剩余”比例，这里统一换成“已用”。 */
export function parseAgyUsage(stdout: string, capturedAt = new Date().toISOString()): AgentQuota | null {
  let root: unknown;
  try {
    root = JSON.parse(stdout);
  } catch {
    return null;
  }
  const data = isObj(root) && isObj(root.command) ? root.command.data : null;
  const groups = isObj(data) && Array.isArray(data.groups) ? data.groups : [];
  const windows: QuotaWindow[] = [];
  for (const group of groups) {
    for (const b of isObj(group) && Array.isArray(group.buckets) ? group.buckets : []) {
      // Antigravity 里的 Claude / GPT 模型是另一份额度（3p-*），不算在 Gemini 头上
      if (!isObj(b) || !String(b.id).startsWith('gemini-') || typeof b.remaining_fraction !== 'number') continue;
      const key = b.window === '5h' ? 'five_hour' : b.window === 'weekly' ? 'weekly' : null;
      if (!key) continue;
      const reset = Date.parse(String(b.reset_time ?? ''));
      windows.push({
        key,
        usedPercent: clampPercent((1 - b.remaining_fraction) * 100),
        resetsAt: Number.isFinite(reset) && reset > 0 ? new Date(reset).toISOString() : null,
        windowMinutes: key === 'five_hour' ? FIVE_HOURS : ONE_WEEK,
      });
    }
  }
  windows.sort((a, b) => a.windowMinutes - b.windowMinutes);
  return windows.length ? { windows, capturedAt } : null;
}

export async function queryAgy(bin: string, timeoutMs = 60_000): Promise<AgentQuota | null> {
  const env = { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
  // 没登录时直接查询可能会弹出浏览器，所以先确认登录状态
  if (!(await run(bin, ['login', '--status'], env, timeoutMs)).ok) return null;
  return parseAgyUsage((await run(bin, ['usage', '--json'], env, timeoutMs)).stdout);
}

/** 过了重置时间的窗口按 0% 处理，这样不用重新查询也能准点恢复。 */
export function currentQuota(quota: AgentQuota, nowMs = Date.now()): AgentQuota {
  return {
    ...quota,
    windows: quota.windows.map((w) =>
      w.resetsAt && Date.parse(w.resetsAt) <= nowMs ? { ...w, usedPercent: 0, resetsAt: null } : w
    ),
  };
}

const isBlocked = (q: AgentQuota) => q.windows.some((w) => w.usedPercent >= 100);

/** 把额度写进快照，并用它校正“额度耗尽”状态。 */
export function applyQuota(agents: Record<AgentId, AgentSnapshot>, quotas: QuotaMap, nowMs = Date.now()): void {
  for (const id of Object.keys(quotas) as AgentId[]) {
    const quota = currentQuota(quotas[id]!, nowMs);
    const snap = agents[id];
    snap.quota = quota;
    if (isBlocked(quota) && snap.status !== 'working') {
      snap.status = 'quota_exhausted';
      snap.summary = t(`${snap.name} 额度已用完`, `${snap.name} is out of quota`);
    } else if (!isBlocked(quota) && snap.status === 'quota_exhausted') {
      // 日志最后一条仍是限额错误，但额度其实已经恢复
      const captured = Date.parse(quota.capturedAt);
      const errorAt = Date.parse(snap.updatedAt ?? '') || 0;
      const resetSince = quotas[id]!.windows.some((w) => w.resetsAt && Date.parse(w.resetsAt) <= nowMs);
      if (resetSince || captured > errorAt) {
        snap.status = 'slacking';
        snap.summary = t(`${snap.name} 额度已恢复，可以开工`, `${snap.name} has quota again`);
      }
    }
  }
}

export interface QuotaAlert {
  agentId: AgentId;
  kind: 'quota_high' | 'quota_back';
  title: string;
  body: string;
}

/** 80% 预警和恢复提醒；每个窗口各提醒一次。“用完”由状态变化那条推送负责。 */
export class QuotaWatcher {
  private seen = new Map<string, { warnedFor: string | null; wasBlocked: boolean }>();

  check(quotas: QuotaMap, names: Record<AgentId, string>, nowMs = Date.now()): QuotaAlert[] {
    const alerts: QuotaAlert[] = [];
    for (const id of Object.keys(quotas) as AgentId[]) {
      for (const w of currentQuota(quotas[id]!, nowMs).windows) {
        const key = `${id}:${w.key}`;
        const prev = this.seen.get(key);
        // 重置时间可能有几秒抖动，按小时取整来识别同一个窗口
        const windowId = w.resetsAt ? String(Math.round(Date.parse(w.resetsAt) / 3_600_000)) : null;
        const blocked = w.usedPercent >= 100;
        const high = w.usedPercent >= WARN_PERCENT;
        // 首次读到时只记录基线，避免每次重启守护进程都重复提醒
        if (prev && high && !blocked && prev.warnedFor !== windowId) {
          alerts.push({ agentId: id, kind: 'quota_high', title: t(`🟠 ${names[id]} ${label(w.key)}额度已用 ${Math.round(w.usedPercent)}%`, `🟠 ${names[id]} used ${Math.round(w.usedPercent)}% of its ${label(w.key)} quota`), body: t('快用完了，重要的活先安排', 'Almost out. Do the important work first') });
        }
        if (prev?.wasBlocked && !blocked) {
          alerts.push({ agentId: id, kind: 'quota_back', title: t(`⚡ ${names[id]} ${label(w.key)}额度已恢复`, `⚡ ${names[id]} ${label(w.key)} quota is back`), body: t('可以继续干活啦 ✨', 'Ready to work again ✨') });
        }
        this.seen.set(key, { warnedFor: high ? windowId : prev?.warnedFor ?? null, wasBlocked: blocked });
      }
    }
    return alerts;
  }
}

const POLL_MS = 15 * 60_000;
const MANUAL_MIN_GAP_MS = 3 * 60_000;

export interface QuotaSources {
  codexSessionsDir: string;
  codexJs: string;
  claudeBin: string;
  agyBin: string;
}

/** 后台定时刷新；查询期间界面继续使用上一次的结果。 */
export class QuotaPoller {
  readonly quotas: QuotaMap = {};
  private running: Promise<void> | null = null;
  private lastRun = 0;
  private claudeDisabled = false;
  private opts: QuotaSources;

  constructor(opts: QuotaSources) {
    this.opts = opts;
  }

  /** Codex 干活时日志会持续更新，读取很便宜，可以每次巡查都调用。 */
  readLogs(): void {
    this.accept('gpt', readCodexQuotaFromLogs(this.opts.codexSessionsDir));
  }

  refresh(manual = false, nowMs = Date.now()): Promise<void> {
    if (this.running) return this.running;
    if (nowMs - this.lastRun < (manual ? MANUAL_MIN_GAP_MS : POLL_MS)) return Promise.resolve();
    this.lastRun = nowMs;
    this.running = Promise.all([this.refreshCodex(nowMs, manual), this.refreshClaude(), this.refreshGemini()])
      .then(() => undefined)
      .finally(() => {
        this.running = null;
      });
    return this.running;
  }

  private async refreshCodex(nowMs: number, manual: boolean): Promise<void> {
    this.readLogs();
    const captured = Date.parse(this.quotas.gpt?.capturedAt ?? '') || 0;
    if (nowMs - captured < (manual ? MANUAL_MIN_GAP_MS : POLL_MS)) return;
    this.accept('gpt', await queryCodexAppServer(this.opts.codexJs));
  }

  private async refreshClaude(): Promise<void> {
    if (this.claudeDisabled) return;
    const { quota, spentTokens } = await queryClaude(this.opts.claudeBin);
    if (spentTokens) {
      this.claudeDisabled = true;
      console.error('[desktop-agent] /usage 被当成普通提问执行，已停止自动查询 Claude 额度');
    }
    this.accept('claude', quota);
  }

  private async refreshGemini(): Promise<void> {
    this.accept('gemini', await queryAgy(this.opts.agyBin));
  }

  private accept(id: AgentId, quota: AgentQuota | null): void {
    const old = this.quotas[id];
    if (quota && (!old || Date.parse(quota.capturedAt) >= Date.parse(old.capturedAt))) this.quotas[id] = quota;
  }
}
