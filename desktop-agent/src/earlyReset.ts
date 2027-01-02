import fs from 'node:fs';
import path from 'node:path';
import { t } from './lang.ts';
import type { AgentId } from './logScanner.ts';
import type { QuotaMap, QuotaWindow } from './quota.ts';

/** 官方有时会在到点之前给大家清零额度。识别办法：还没到重置时间，用量却明显掉了下来。 */

const MIN_DROP = 10;
/** 临近重置时各家时钟有误差，不算“提前” */
const NEAR_RESET_MS = 10 * 60_000;
const SHOW_MS = 24 * 3600_000;

interface Reading {
  used: number;
  resetsAt: string | null;
  capturedAt: string;
}

interface Saved {
  last: Record<string, Reading>;
  resetAt: Partial<Record<AgentId, string>>;
}

export interface EarlyReset {
  agentId: AgentId;
  windows: { key: QuotaWindow['key']; from: number; to: number }[];
}

const dropped = (from: number, to: number) => from - to >= MIN_DROP && to <= from / 2;

export class EarlyResetWatcher {
  private file: string | null;
  private saved: Saved = { last: {}, resetAt: {} };
  /** 看到用量掉了，等下一次读数确认，免得把一次读错当成重置 */
  private suspects = new Map<string, number>();
  private announced = new Map<AgentId, number>();

  /** 存到文件里：电脑关着的时候被重置，开机后也能发现 */
  constructor(file: string | null = null) {
    this.file = file;
    if (!file) return;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Saved>;
      if (raw?.last && typeof raw.last === 'object') this.saved = { last: raw.last, resetAt: raw.resetAt ?? {} };
    } catch {
      // 第一次运行，或文件损坏：重新记基线
    }
  }

  get pending(): boolean {
    return this.suspects.size > 0;
  }

  /** 已经（或马上）会发提前重置提醒的，就不再重复发普通的“已恢复” */
  covers(id: AgentId, nowMs = Date.now()): boolean {
    return [...this.suspects.keys()].some((k) => k.startsWith(`${id}:`)) || nowMs - (this.announced.get(id) ?? 0) < 60_000;
  }

  /** 24 小时内提前重置过的时间，用来在额度卡片上说明 */
  recent(id: AgentId, nowMs = Date.now()): string | undefined {
    const at = this.saved.resetAt[id];
    return at && nowMs - Date.parse(at) < SHOW_MS ? at : undefined;
  }

  check(quotas: QuotaMap, nowMs = Date.now()): EarlyReset[] {
    const found: EarlyReset[] = [];
    let changed = false;
    for (const id of Object.keys(quotas) as AgentId[]) {
      const quota = quotas[id]!;
      const at = Date.parse(quota.capturedAt);
      const hit: EarlyReset = { agentId: id, windows: [] };
      for (const w of quota.windows) {
        const key = `${id}:${w.key}`;
        const last = this.saved.last[key];
        if (last && at <= Date.parse(last.capturedAt)) continue; // 还是同一次读数
        changed = true;
        const from = this.suspects.get(key);
        if (from !== undefined) {
          this.suspects.delete(key);
          if (dropped(from, w.usedPercent)) hit.windows.push({ key: w.key, from, to: w.usedPercent });
        } else if (last?.resetsAt && at < Date.parse(last.resetsAt) - NEAR_RESET_MS && dropped(last.used, w.usedPercent)) {
          this.suspects.set(key, last.used);
        }
        this.saved.last[key] = { used: w.usedPercent, resetsAt: w.resetsAt, capturedAt: quota.capturedAt };
      }
      if (hit.windows.length) {
        this.saved.resetAt[id] = new Date(nowMs).toISOString();
        this.announced.set(id, nowMs);
        found.push(hit);
      }
    }
    // 等确认期间先不落盘：这时重启的话，开机后还能重新发现
    if (changed && !this.pending) this.save();
    return found;
  }

  private save(): void {
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.saved));
    } catch (err) {
      console.error('[desktop-agent] 额度记录没能保存:', err);
    }
  }
}

export function earlyResetAlert(r: EarlyReset, name: string): { agentId: AgentId; kind: string; title: string; body: string } {
  const label = (key: QuotaWindow['key']) => (key === 'five_hour' ? t('5 小时', '5-hour') : t('每周', 'weekly'));
  const list = r.windows.map((w) => `${label(w.key)} ${Math.round(w.from)}% → ${Math.round(w.to)}%`).join(t('，', ', '));
  return {
    agentId: r.agentId,
    kind: 'quota_reset',
    title: t(`🎁 ${name} 额度提前重置了！`, `🎁 ${name} quota was reset early!`),
    body: t(`没到时间就清零了，不是 bug。已用：${list}`, `Before the usual time, and not a bug. Used: ${list}`),
  };
}
