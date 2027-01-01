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
  agents: Record<AgentId, AgentSnapshot>;
  logs: PatrolLogEntry[];
}

export interface RelaySettings {
  relayUrl: string;
  mobileToken: string;
}

export type WorkbenchId = 'antigravity' | 'cursor' | 'vscode' | 'custom';

export interface WorkbenchPrefs {
  id: WorkbenchId;
  customUrl: string;
}

export const WORKBENCHES: Record<WorkbenchId, { label: string; url: string }> = {
  antigravity: { label: 'Antigravity', url: 'https://antigravity.google.com' },
  cursor: { label: 'Cursor', url: 'https://cursor.com/agents' },
  vscode: { label: 'VS Code Copilot', url: 'https://github.com/copilot/agents' },
  custom: { label: '自定义 URL', url: '' },
};

export const STATUS_META: Record<
  AgentStatus,
  { label: string; badgeClass: string; defaultAction: Exclude<AgentAction, 'auto'> }
> = {
  unknown: { label: '未知', badgeClass: 'st-unknown', defaultAction: 'waiting' },
  working: { label: '干活中', badgeClass: 'st-work', defaultAction: 'typing' },
  waiting_approval: { label: '等批准', badgeClass: 'st-wait', defaultAction: 'waiting' },
  done: { label: '干完了', badgeClass: 'st-done', defaultAction: 'stretching' },
  slacking: { label: '摸鱼中', badgeClass: 'st-slack', defaultAction: 'phone' },
  sleeping: { label: '睡觉中', badgeClass: 'st-sleep', defaultAction: 'sleeping' },
  stuck: { label: '卡住了', badgeClass: 'st-stuck', defaultAction: 'stuck' },
  quota_exhausted: { label: '额度耗尽', badgeClass: 'st-quota', defaultAction: 'fainted' },
};

export const ACTION_LIST: { id: AgentAction; label: string }[] = [
  { id: 'auto', label: '自动' },
  { id: 'typing', label: '敲键盘' },
  { id: 'coffee', label: '喝咖啡' },
  { id: 'phone', label: '玩手机' },
  { id: 'gaming', label: '打游戏' },
  { id: 'sleeping', label: '睡觉' },
  { id: 'stretching', label: '伸展' },
  { id: 'waiting', label: '等批准' },
  { id: 'stuck', label: '卡住' },
  { id: 'fainted', label: '昏倒' },
];

export const AGENT_PROFILES: Record<
  AgentId,
  {
    displayName: string;
    subtitle: string;
    avatar: string;
    accent: string;
  }
> = {
  gemini: {
    displayName: 'Gemini',
    subtitle: '星空猫娘 · 主控',
    avatar: './assets/gemini-q.png',
    accent: '#6c5ce7',
  },
  claude: {
    displayName: 'Claude',
    subtitle: '向日葵 · 评审',
    avatar: './assets/claude-q.png',
    accent: '#e17055',
  },
  gpt: {
    displayName: 'GPT (Codex)',
    subtitle: '银白龙娘 · 后端',
    avatar: './assets/gpt-q.png',
    accent: '#8e7cc3',
  },
};
