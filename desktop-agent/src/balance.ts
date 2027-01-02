// DeepSeek 官方余额接口。密钥只留在电脑的 .env 里，不发给中转和手机。

export interface AgentBalance {
  currency: string;
  total: number;
  /** false 表示余额不够继续调用 */
  enough: boolean;
  capturedAt: string;
}

const REFRESH_MS = 5 * 60_000;

export function parseBalance(raw: unknown, capturedAt: string): AgentBalance | null {
  const o = raw as { is_available?: unknown; balance_infos?: unknown } | null;
  if (!o || !Array.isArray(o.balance_infos)) return null;
  const infos = (o.balance_infos as Record<string, unknown>[])
    .map((b) => ({ currency: String(b?.currency ?? ''), total: Number(b?.total_balance ?? NaN) }))
    .filter((b) => b.currency && Number.isFinite(b.total));
  // 人民币和美元账户可能同时返回，显示有钱的那个
  const best = infos.sort((a, b) => b.total - a.total)[0];
  return best ? { ...best, enough: o.is_available !== false, capturedAt } : null;
}

export class BalancePoller {
  balance: AgentBalance | null = null;
  private key: string;
  private url: string;
  private last = 0;

  constructor(key: string, url = 'https://api.deepseek.com/user/balance') {
    this.key = key.trim();
    this.url = url;
  }

  async refresh(force = false, nowMs = Date.now()): Promise<void> {
    if (!this.key || (!force && nowMs - this.last < REFRESH_MS) || nowMs - this.last < 20_000) return;
    this.last = nowMs;
    try {
      const res = await fetch(this.url, {
        headers: { Authorization: `Bearer ${this.key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        console.error(`[desktop-agent] DeepSeek 余额查询失败：HTTP ${res.status}`);
        if (res.status === 401) this.balance = null;
        return;
      }
      this.balance = parseBalance(await res.json(), new Date(nowMs).toISOString()) ?? this.balance;
    } catch (err) {
      console.error('[desktop-agent] DeepSeek 余额查询失败:', err instanceof Error ? err.message : err);
    }
  }
}
