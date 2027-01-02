import fs from 'node:fs';
import path from 'node:path';
import { AGENT_IDS, type AgentId } from './logScanner.ts';
import { setLang, type Lang } from './lang.ts';

/** 手机上选的团队：谁在哪个软件里。共用的软件（如 WorkBuddy）靠它决定让哪个角色动起来。 */
export interface Team {
  lang: Lang;
  /** 用户希望被怎么称呼；空表示没指定 */
  callName: string;
  members: AgentId[];
  tools: Partial<Record<AgentId, string>>;
}

const TOOLS = ['antigravity', 'claude-code', 'codex', 'dsh', 'workbuddy', 'cursor', 'vscode'];

export function parseTeam(raw: unknown): Team {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const tools = o.tools && typeof o.tools === 'object' ? (o.tools as Record<string, unknown>) : {};
  // 会写进给主控的说明里，所以只留一小段普通文字
  const callName = typeof o.callName === 'string' ? Array.from(o.callName.replace(/[\p{C}"\\<>`]/gu, '').trim()).slice(0, 12).join('') : '';
  const team: Team = { lang: o.lang === 'en' ? 'en' : 'zh', callName, members: [], tools: {} };
  const members = Array.isArray(o.members) ? o.members : AGENT_IDS;
  for (const id of AGENT_IDS) {
    if (members.includes(id)) team.members.push(id);
    if (typeof tools[id] === 'string' && TOOLS.includes(tools[id] as string)) team.tools[id] = tools[id] as string;
  }
  if (!team.members.length) team.members = [...AGENT_IDS];
  return team;
}

export class TeamStore {
  private file: string;
  team: Team;

  constructor(file: string) {
    this.file = file;
    let raw: unknown = null;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // 手机还没选过
    }
    this.team = parseTeam(raw);
    setLang(this.team.lang);
  }

  update(raw: unknown): void {
    this.team = parseTeam(raw);
    setLang(this.team.lang);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.team));
    } catch (err) {
      console.error('[desktop-agent] 团队设置没能保存:', err);
    }
  }

  /** 共用软件里干活的是谁；没选过就用默认角色 */
  ownerOf(workbenchId: string, fallback: AgentId): AgentId {
    return this.team.members.find((id) => this.team.tools[id] === workbenchId) ?? fallback;
  }
}
