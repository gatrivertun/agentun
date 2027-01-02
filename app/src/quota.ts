import { t } from './i18n';
import type { AgentBalance, AgentQuota, QuotaWindow } from './types';

export type QuotaLevel = 'ok' | 'fast' | 'low' | 'out';

export interface QuotaWindowView {
  label: string;
  used: number;
  /** 时间走到窗口的百分之几；null 表示窗口已重置 */
  elapsed: number | null;
  level: QuotaLevel;
  left: string;
  right: string;
}

export interface QuotaView {
  level: QuotaLevel;
  verdict: string;
  windows: QuotaWindowView[];
  updated: string;
}

const MIN = 60_000;
const WARN_PERCENT = 80;
/** 窗口刚开始时用一点就会显得“偏快”，这段时间不下判断 */
const SETTLE_PERCENT = 5;
/** 色条超过竖线这么多才算偏快，避免来回跳 */
const FAST_MARGIN = 5;
const RANK: QuotaLevel[] = ['ok', 'fast', 'low', 'out'];
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const two = (n: number) => String(n).padStart(2, '0');

function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / MIN));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (!h) return t(`${m} 分钟`, `${m} min`);
  return m ? t(`${h} 小时 ${m} 分`, `${h} h ${m} min`) : t(`${h} 小时`, `${h} h`);
}

/** 今天只写时间，一周内写周几，更远写日期。 */
export function resetLabel(iso: string, nowMs = Date.now()): string {
  const d = new Date(iso);
  const now = new Date(nowMs);
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return time;
  if (d.getTime() - nowMs < 6 * 24 * 60 * MIN) return `${t(WEEKDAYS[d.getDay()], WEEKDAYS_EN[d.getDay()])} ${time}`;
  return t(`${d.getMonth() + 1} 月 ${d.getDate()} 日 ${time}`, `${d.getDate()} ${MONTHS_EN[d.getMonth()]} ${time}`);
}

function windowView(w: QuotaWindow, nowMs: number): QuotaWindowView {
  const label = w.key === 'five_hour' ? t('5 小时', '5 hours') : t('每周', 'Weekly');
  const resetMs = w.resetsAt ? Date.parse(w.resetsAt) : NaN;
  // 缓存的数据可能已经过了重置时间
  if (!Number.isFinite(resetMs) || resetMs <= nowMs) {
    return { label, used: 0, elapsed: null, level: 'ok', left: t('已重置，可以开工', 'Reset, ready to go'), right: '' };
  }
  const total = w.windowMinutes * MIN;
  const passed = Math.min(total, Math.max(0, total - (resetMs - nowMs)));
  const elapsed = (passed / total) * 100;
  const used = Math.round(w.usedPercent);
  let level: QuotaLevel = 'ok';
  if (w.usedPercent >= 100) level = 'out';
  else if (w.usedPercent >= WARN_PERCENT) level = 'low';
  else if (elapsed >= SETTLE_PERCENT && w.usedPercent > elapsed + FAST_MARGIN) level = 'fast';
  const days = Math.round(w.windowMinutes / 1440);
  const left =
    w.key === 'five_hour'
      ? t(`已过 ${duration(passed)}`, `${duration(passed)} in`)
      : t(`第 ${Math.min(days, Math.floor(passed / (1440 * MIN)) + 1)} 天，共 ${days} 天`, `Day ${Math.min(days, Math.floor(passed / (1440 * MIN)) + 1)} of ${days}`);
  return { label, used, elapsed, level, left, right: t(`${resetLabel(w.resetsAt!, nowMs)} 重置`, `resets ${resetLabel(w.resetsAt!, nowMs)}`) };
}

/** 额度用完时，要等最晚重置的那个窗口。 */
export function blockedUntil(quota: AgentQuota | undefined, nowMs = Date.now()): string | null {
  const resets = (quota?.windows ?? [])
    .filter((w) => w.usedPercent >= 100 && w.resetsAt && Date.parse(w.resetsAt) > nowMs)
    .map((w) => w.resetsAt!)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return resets.length ? resetLabel(resets[resets.length - 1], nowMs) : null;
}

export function quotaView(quota: AgentQuota, nowMs = Date.now()): QuotaView {
  const windows = quota.windows.map((w) => windowView(w, nowMs));
  const worst = windows.reduce((a, b) => (RANK.indexOf(b.level) > RANK.indexOf(a.level) ? b : a));
  const weekly = windows.indexOf(worst) === quota.windows.findIndex((w) => w.key === 'weekly');
  const scope = weekly ? t('本周', 'This week') : t('这 5 小时', 'This window');
  const verdict = {
    // 刚越过竖线一点点：不算偏快，但也不能说很稳
    ok: windows.some((w) => w.elapsed !== null && w.elapsed >= SETTLE_PERCENT && w.used > w.elapsed)
      ? t('刚好踩着线，省着点用', 'Right on the line, go easy')
      : t('节奏很稳，重置前够用', 'Steady pace, enough until reset'),
    fast: t(`${scope}用得偏快，悠着点`, `${scope} is going fast, slow down a little`),
    low: t(`${scope}快用完了，重要的活先安排`, `${scope} is almost used up, do the important work first`),
    out: t(`已用完，${blockedUntil(quota, nowMs)} 恢复`, `Used up, back ${blockedUntil(quota, nowMs)}`),
  }[worst.level];
  return { level: worst.level, verdict, windows, updated: updatedLabel(quota.capturedAt, nowMs) };
}

function updatedLabel(capturedAt: string, nowMs: number): string {
  const age = nowMs - Date.parse(capturedAt);
  if (age < 2 * MIN) return t('刚刚更新', 'Updated just now');
  if (age < 60 * MIN) return t(`${Math.floor(age / MIN)} 分钟前更新`, `Updated ${Math.floor(age / MIN)} min ago`);
  return t(`${resetLabel(capturedAt, nowMs)} 的数据`, `Data from ${resetLabel(capturedAt, nowMs)}`);
}

export function balanceView(b: AgentBalance, nowMs = Date.now()): { amount: string; updated: string } {
  const sign = b.currency === 'CNY' ? '¥' : b.currency === 'USD' ? '$' : `${b.currency} `;
  return { amount: `${sign}${b.total.toFixed(2)}`, updated: updatedLabel(b.capturedAt, nowMs) };
}
