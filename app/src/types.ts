import { t } from './i18n';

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

export type AgentAction =
  | 'auto'
  | 'typing'
  | 'coffee'
  | 'phone'
  | 'gaming'
  | 'sleeping'
  | 'stretching'
  | 'fainted'
  | 'waiting'
  | 'stuck';

export interface QuotaWindow {
  key: 'five_hour' | 'weekly';
  usedPercent: number;
  /** null 表示窗口已重置 */
  resetsAt: string | null;
  windowMinutes: number;
}

export interface AgentQuota {
  windows: QuotaWindow[];
  capturedAt: string;
  earlyResetAt?: string;
}

/** 按量付费的模型没有额度窗口，只有余额 */
export interface AgentBalance {
  currency: string;
  total: number;
  enough: boolean;
  capturedAt: string;
}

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
  balance?: AgentBalance;
}

export interface PatrolLogEntry {
  id: string;
  timestamp: string;
  type: 'patrol' | 'command' | 'system';
  message: string;
}

export interface MonitorState {
  desktopOnline: boolean;
  desktopLastSeen: string | null;
  lastPatrolAt: string | null;
  /** 旧版电脑端不会带 deepseek */
  agents: Partial<Record<AgentId, AgentSnapshot>>;
  /** 电脑上有没有装能在手机上对话的软件；旧版电脑端没有这一项 */
  captains?: Record<'claude-code' | 'codex', { available: boolean }>;
  logs: PatrolLogEntry[];
}

export interface RelaySettings {
  relayUrl: string;
  mobileToken: string;
}

export const statusLabel = (s: AgentStatus): string =>
  ({
    unknown: t('未知', 'Unknown'),
    working: t('干活中', 'Working'),
    waiting_approval: t('等批准', 'Needs approval'),
    done: t('干完了', 'Done'),
    slacking: t('摸鱼中', 'On a break'),
    sleeping: t('睡觉中', 'Asleep'),
    stuck: t('卡住了', 'Stuck'),
    quota_exhausted: t('额度耗尽', 'Out of quota'),
  })[s] ?? s;

export const AGENT_PROFILES: Record<AgentId, { displayName: string; icon: string; color: string }> = {
  gemini: { displayName: 'Gemini', icon: '🐱', color: '#5c5ce0' },
  claude: { displayName: 'Claude', icon: '🌻', color: '#e07a38' },
  gpt: { displayName: 'GPT', icon: '🐉', color: '#8a6be0' },
  deepseek: { displayName: 'DeepSeek', icon: '🐳', color: '#3b66d6' },
};
