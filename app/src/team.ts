import { AGENT_IDS, AGENT_PROFILES, type AgentId } from './types';
import { callName } from './callname';
import { lang, t } from './i18n';

export type HostId = 'claude-code' | 'codex' | 'antigravity' | 'dsh' | 'workbuddy' | 'cursor' | 'vscode' | 'custom';
/** chat：手机直接对话；web：打开官方网页版；status：只看状态 */
type HostMode = 'chat' | 'web' | 'status';

export const HOSTS: Record<HostId, { label: string; by?: () => string; mode: HostMode; url?: string }> = {
  'claude-code': { label: 'Claude Code', mode: 'chat' },
  codex: { label: 'Codex', mode: 'chat' },
  antigravity: { label: 'Antigravity', mode: 'web', url: 'https://antigravity.google.com' },
  dsh: { label: 'DSH', by: () => t('DeepSeek 官方', 'by DeepSeek'), mode: 'status' },
  workbuddy: { label: 'WorkBuddy', by: () => t('腾讯', 'by Tencent'), mode: 'status' },
  cursor: { label: 'Cursor', mode: 'web', url: 'https://cursor.com/agents' },
  vscode: { label: 'VS Code', mode: 'web', url: 'https://github.com/copilot/agents' },
  custom: { label: '', mode: 'web' },
};
const HOST_ORDER: HostId[] = ['claude-code', 'codex', 'antigravity', 'dsh', 'workbuddy', 'cursor', 'vscode'];

export const hostLabel = (h: HostId): string => (h === 'custom' ? t('自己的网址', 'My own link') : HOSTS[h].label);

export function hostNote(h: HostId): string {
  if (h === 'custom') return t('打开你填的网址', 'Opens the link you enter');
  if (HOSTS[h].mode === 'chat') return t('手机上聊天、派活', 'Chat and give tasks');
  if (h === 'antigravity') return t('去官方手机版聊天', 'Chat on its own mobile site');
  if (HOSTS[h].mode === 'web') return t('看状态，打开官方网页版', 'Status, opens its website');
  return t('先看状态和提醒', 'Status and alerts for now');
}

/** 每个 AI 常见的软件，第一个是默认 */
export const AGENT_TOOLS: Record<AgentId, HostId[]> = {
  gemini: ['antigravity', 'cursor', 'vscode'],
  claude: ['claude-code', 'cursor', 'vscode', 'workbuddy'],
  gpt: ['codex', 'cursor', 'vscode', 'workbuddy'],
  deepseek: ['dsh', 'claude-code', 'workbuddy', 'cursor'],
};
/** 状态能自动读到，不用在电脑上装提醒插件 */
const AUTOMATIC: HostId[] = ['claude-code', 'codex', 'antigravity', 'dsh'];
export const needsPlugin = (h: HostId): boolean => !AUTOMATIC.includes(h);

export interface Team {
  members: AgentId[];
  tools: Partial<Record<AgentId, HostId>>;
  host: HostId | null;
  customUrl: string;
}

const KEY = 'agentun_team_v1';

function parse(raw: unknown): Team | null {
  const o = raw as Partial<Team> | null;
  if (!o || !Array.isArray(o.members)) return null;
  const members = AGENT_IDS.filter((id) => o.members!.includes(id));
  if (!members.length) return null;
  const tools: Team['tools'] = {};
  for (const id of AGENT_IDS) {
    const h = o.tools?.[id];
    if (h && AGENT_TOOLS[id].includes(h)) tools[id] = h;
  }
  return {
    members,
    tools,
    host: o.host && Object.keys(HOSTS).includes(o.host) ? o.host : null,
    customUrl: typeof o.customUrl === 'string' ? o.customUrl : '',
  };
}

export function loadTeam(): { team: Team; firstRun: boolean } {
  const blank: Team = { members: [...AGENT_IDS], tools: {}, host: null, customUrl: '' };
  try {
    const saved = parse(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
    if (saved) return { team: saved, firstRun: false };
    // 老用户升级：保留原来的三位和主控设置，不让他重新选一遍
    if (localStorage.getItem('tunsagent_relay_settings_v1') || localStorage.getItem('tunsagent_last_state_v1')) {
      const old = JSON.parse(localStorage.getItem('tunsagent_workbench_v1') ?? '{}') as { id?: string; customUrl?: string };
      const host = (['antigravity', 'cursor', 'vscode', 'custom'] as HostId[]).find((h) => h === old.id) ?? 'antigravity';
      const team: Team = { members: ['gemini', 'claude', 'gpt'], tools: {}, host, customUrl: String(old.customUrl ?? '') };
      saveTeam(team);
      return { team, firstRun: false };
    }
  } catch {
    // 存储损坏就当新用户
  }
  return { team: blank, firstRun: true };
}

export function saveTeam(team: Team): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(team));
  } catch {
    // 存储不可用
  }
}

export const toolOf = (team: Team, id: AgentId): HostId => team.tools[id] ?? AGENT_TOOLS[id][0];

/** 没选过主控时：团队里自带的软件，手机能直接聊天的优先 */
export function hostOf(team: Team): HostId {
  if (team.host) return team.host;
  const own = team.members.map((id) => AGENT_TOOLS[id][0]);
  return own.find((h) => HOSTS[h].mode === 'chat') ?? own.find((h) => h === 'antigravity') ?? own[0] ?? 'claude-code';
}

export function hostChoices(team: Team): HostId[] {
  const own = team.members.map((id) => toolOf(team, id));
  return [...HOST_ORDER].sort((a, b) => Number(own.includes(b)) - Number(own.includes(a)));
}

export const teamMessage = (team: Team) => ({
  lang,
  callName,
  members: team.members,
  tools: Object.fromEntries(team.members.map((id) => [id, toolOf(team, id)])),
});

export const agentName = (id: AgentId): string => AGENT_PROFILES[id].displayName;
