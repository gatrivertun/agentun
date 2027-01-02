import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { AGENT_IDS, scanAllAgents, type AgentId, type AgentSnapshot } from './logScanner.ts';
import {
  dispatchToAntigravity,
  listAntigravityConversations,
  readLocalTranscript,
} from './antigravityClient.ts';
import {
  DEFAULT_HOOK_PORT,
  HOOK_EVIDENCE_PREFIX,
  HookEventStore,
  agentIdForEvent,
  setRoleResolver,
  startHookServer,
  toAgentEvent,
  type HookEvent,
} from './hookEvents.ts';
import { TurnWatcher, scanConversations } from './antigravityLog.ts';
import { AGY_BIN, CLAUDE_BIN, CLAUDE_PROJECTS_DIR, CODEX_JS, CODEX_SESSIONS_DIR, DSH_HOME, GEMINI_AGY_DIR } from './paths.ts';
import { BalancePoller } from './balance.ts';
import { CAPTAIN_HOSTS, CaptainHub, type CaptainHost, type ChatView } from './captain.ts';
import { EarlyResetWatcher, earlyResetAlert } from './earlyReset.ts';
import { DshTurnWatcher, dshSnapshot, scanDsh } from './dshLog.ts';
import { t } from './lang.ts';
import { TeamStore } from './team.ts';
import { QuotaPoller, QuotaWatcher, applyQuota } from './quota.ts';

const RELAY_WS_URL = process.env.RELAY_WS_URL ?? '';
const AGENT_TOKEN = process.env.AGENT_TOKEN ?? '';

interface PatrolLogEntry {
  id: string;
  timestamp: string;
  type: 'patrol' | 'command' | 'system';
  message: string;
}

const logs: PatrolLogEntry[] = [];
function pushLog(type: PatrolLogEntry['type'], message: string): void {
  logs.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    type,
    message,
  });
  if (logs.length > 30) logs.length = 30;
}

async function buildState(lastPatrolAt: string | null) {
  const agents: Record<AgentId, AgentSnapshot> = scanAllAgents({
    claudeDir: CLAUDE_PROJECTS_DIR,
    codexDir: CODEX_SESSIONS_DIR,
    geminiDir: GEMINI_AGY_DIR,
  });

  // Enrich Gemini status directly from Antigravity official local ConversationService if available!
  const convs = await listAntigravityConversations({
    lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
    csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
  });
  // 接口的 running 不包含后台任务，只在读不到本地日志时才用它判断状态
  if (convs && convs.length > 0 && agents.gemini.status === 'unknown') {
    const top = convs.find((c) => c.running) ?? convs[0];
    agents.gemini = {
      id: 'gemini',
      name: 'Gemini',
      status: top.running ? 'working' : 'done',
      summary: `${top.title.slice(0, 28)}`,
      project: 'Antigravity',
      updatedAt: top.updatedAt ?? new Date().toISOString(),
      confidence: 'high',
      evidence: '直连 Antigravity ConversationService',
      activeSessions: convs.length,
    };
  }

  // DSH 的日志有明确的开工和结束；和 Claude Code 里的 DeepSeek 比，谁更新就显示谁
  const dsh = dshSnapshot(scanDsh(DSH_HOME));
  if (dsh && (dsh.status === 'working' || Date.parse(dsh.updatedAt!) >= (Date.parse(agents.deepseek.updatedAt ?? '') || 0))) {
    agents.deepseek = dsh;
  }

  hookStore.overlay(agents);
  applyQuota(agents, quotaPoller.quotas);
  for (const id of AGENT_IDS) {
    const at = earlyReset.recent(id);
    if (at && agents[id].quota) agents[id].quota!.earlyResetAt = at;
  }
  if (balancePoller.balance) {
    agents.deepseek.balance = balancePoller.balance;
    if (!balancePoller.balance.enough && agents.deepseek.status !== 'working') {
      agents.deepseek.status = 'quota_exhausted';
      agents.deepseek.summary = t('DeepSeek 余额不足', 'DeepSeek balance is too low');
    }
  }
  overlayCaptains(agents);

  return {
    desktopOnline: true,
    desktopLastSeen: new Date().toISOString(),
    lastPatrolAt,
    agents,
    captains: captains.status(),
    logs: [...logs],
  };
}

const hookStore = new HookEventStore();
const turnWatcher = new TurnWatcher();
const quotaPoller = new QuotaPoller({
  codexSessionsDir: CODEX_SESSIONS_DIR,
  codexJs: CODEX_JS,
  claudeBin: CLAUDE_BIN,
  agyBin: AGY_BIN,
});
const quotaWatcher = new QuotaWatcher();
const AGENT_NAMES: Record<AgentId, string> = { gemini: 'Gemini', claude: 'Claude', gpt: 'GPT (Codex)', deepseek: 'DeepSeek' };
const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.data');
const teamStore = new TeamStore(path.join(DATA_DIR, 'team.json'));
const earlyReset = new EarlyResetWatcher(path.join(DATA_DIR, 'quota-seen.json'));
setRoleResolver((workbenchId, fallback) => teamStore.ownerOf(workbenchId, fallback));
const balancePoller = new BalancePoller(process.env.DEEPSEEK_API_KEY ?? '', process.env.DEEPSEEK_BALANCE_URL || undefined);
const dshWatcher = new DshTurnWatcher();

const CAPTAIN_AGENT: Record<CaptainHost, AgentId> = { 'claude-code': 'claude', codex: 'gpt' };
const CAPTAIN_LABEL: Record<CaptainHost, string> = { 'claude-code': 'Claude Code', codex: 'Codex' };

/** 告诉主控电脑上还有谁能帮忙。每条命令仍然要在手机上批准。 */
function captainHelpers(): string {
  const q = (s: string) => `"${s}"`;
  const lines: string[] = [];
  if (fs.existsSync(CODEX_JS)) lines.push(`- Codex (GPT): node ${q(CODEX_JS)} exec --sandbox workspace-write "<task>"`);
  if (fs.existsSync(CLAUDE_BIN)) lines.push(`- Claude Code: ${q(CLAUDE_BIN)} -p --permission-mode acceptEdits "<task>"`);
  if (fs.existsSync(AGY_BIN)) lines.push(`- Antigravity (Gemini): ${q(AGY_BIN)} -p "<task>"`);
  return [
    'The user is talking to you from a phone app called Agentun. Keep replies short and in the language the user writes in.',
    ...(teamStore.team.callName ? [`The user likes to be called "${teamStore.team.callName}".`] : []),
    'Every file change and command you run is sent to their phone for approval, so group work into few, clear commands.',
    ...(lines.length
      ? [
          'When the user asks you to hand work to another AI, you can run these installed CLIs from the project folder (skip the one that is yourself), wait for the result, check it, then summarise:',
          ...lines,
          'They need network access: if your commands run in a sandbox, request escalated permissions for these calls only.',
        ]
      : []),
  ].join('\n');
}

const captains = new CaptainHub(
  { claudeBin: CLAUDE_BIN, claudeDir: CLAUDE_PROJECTS_DIR, codexJs: CODEX_JS, helpers: captainHelpers },
  onCaptainChange
);

const chatTimers = new Map<string, NodeJS.Timeout>();
const chatLatest = new Map<string, ChatView>();
const knownApprovals = new Set<string>();
const chatRunning = new Map<string, boolean>();

function sendToPhone(payload: unknown): void {
  if (activeWs?.readyState === WebSocket.OPEN) activeWs.send(JSON.stringify(payload));
}

function onCaptainChange(view: ChatView): void {
  const key = `${view.host}:${view.conversationId}`;
  const agentId = CAPTAIN_AGENT[view.host];
  const label = CAPTAIN_LABEL[view.host];
  chatLatest.set(key, view);
  const flush = () => {
    clearTimeout(chatTimers.get(key));
    chatTimers.delete(key);
    const latest = chatLatest.get(key);
    chatLatest.delete(key);
    if (latest) sendToPhone({ type: 'chat_update', chat: latest });
  };
  // 连续输出时合并发送，省流量
  if (!chatTimers.has(key)) {
    chatTimers.set(key, setTimeout(flush, 250));
  }

  // 要批准或已结束时立刻发，并且赶在提醒之前，手机才知道该显示横幅还是提示条
  if (!view.running || view.approvals.some((a) => !knownApprovals.has(a.id))) flush();

  let stateChanged = false;
  for (const a of view.approvals) {
    if (knownApprovals.has(a.id)) continue;
    knownApprovals.add(a.id);
    if (knownApprovals.size > 200) knownApprovals.delete(knownApprovals.values().next().value!);
    stateChanged = true;
    sendToPhone({
      type: 'agent_event',
      agentId,
      kind: 'waiting_approval',
      title: t(`✋ ${label} 正在等你批准`, `✋ ${label} needs your approval`),
      body: `${a.tool} · ${a.detail.split('\n')[0].slice(0, 80)}`,
    });
  }
  if (chatRunning.get(key) !== view.running) {
    chatRunning.set(key, view.running);
    stateChanged = true;
    if (!view.running) {
      const reply = [...view.live].reverse().find((m) => m.role === 'assistant')?.text ?? '';
      pushLog('command', t(`${label} 处理完了手机发来的任务`, `${label} finished a task from the phone`));
      sendToPhone({
        type: 'agent_event',
        agentId,
        kind: view.error ? 'error' : 'done',
        title: view.error ? t(`⚠️ ${label} 出错了`, `⚠️ ${label} ran into an error`) : t(`✨ ${label} 回复你了`, `✨ ${label} replied`),
        body: (view.error ?? reply).replace(/\s+/g, ' ').slice(0, 100),
      });
    }
  }
  if (stateChanged) void pushState();
}

async function pushState(): Promise<void> {
  const state = await buildState(new Date().toISOString());
  for (const host of CAPTAIN_HOSTS) rememberStatus(state.agents[CAPTAIN_AGENT[host]]);
  sendToPhone({ type: 'state_update', requestId: null, state });
}

/** 手机派的活状态最准，直接盖在日志判断上面。 */
function overlayCaptains(agents: Record<AgentId, AgentSnapshot>): void {
  for (const host of CAPTAIN_HOSTS) {
    const active = captains.active(host);
    if (!active) continue;
    const id = CAPTAIN_AGENT[host];
    agents[id] = {
      ...agents[id],
      status: active.waiting ? 'waiting_approval' : 'working',
      summary: `${active.project} · ${active.waiting ? `${active.waiting.tool} ${active.waiting.detail.split('\n')[0].slice(0, 60)}` : t('正在处理手机发来的任务', 'working on a task from your phone')}`,
      project: active.project,
      updatedAt: new Date().toISOString(),
      confidence: 'high',
      evidence: `${HOOK_EVIDENCE_PREFIX} ${t('手机主控', 'phone')}`,
    };
  }
}
let activeWs: WebSocket | null = null;
let lastQuotaKey = '';
const prevStatuses: Partial<Record<AgentId, string>> = {};
// 中转断线期间的 Hook 通知，重连后补发
const pendingHookEvents: Record<string, unknown>[] = [];

function rememberStatus(snap: AgentSnapshot): void {
  prevStatuses[snap.id] = snap.status;
}

async function forwardHookEvent(ev: HookEvent): Promise<void> {
  pushLog('system', `收到 ${ev.workbenchId} Hook：${ev.kind} · ${ev.project}`);
  const message = toAgentEvent(ev);
  const online = activeWs?.readyState === WebSocket.OPEN;
  if (message) {
    if (online) activeWs!.send(JSON.stringify(message));
    else {
      pendingHookEvents.push(message);
      if (pendingHookEvents.length > 20) pendingHookEvents.shift();
    }
  }
  if (!online) return; // 重连时会发送包含最新 Hook 状态的完整 state_update

  const state = await buildState(new Date().toISOString());
  // 同步基线，避免 15 秒巡查对同一次变化重复推送
  rememberStatus(state.agents[agentIdForEvent(ev)]);
  if (activeWs?.readyState === WebSocket.OPEN) {
    activeWs.send(JSON.stringify({ type: 'state_update', requestId: null, state }));
  }
}

function connect(): void {
  if (!RELAY_WS_URL || !AGENT_TOKEN) {
    console.error('[desktop-agent] 请先设置 RELAY_WS_URL 和 AGENT_TOKEN 环境变量');
    process.exit(1);
  }

  const wsUrl = `${RELAY_WS_URL}${RELAY_WS_URL.includes('?') ? '&' : '?'}token=${encodeURIComponent(AGENT_TOKEN)}`;
  console.log('[desktop-agent] 正在连接中转服务...');
  const ws = new WebSocket(wsUrl);
  let heartbeat: NodeJS.Timeout | null = null;
  let statusWatcher: NodeJS.Timeout | null = null;

  ws.on('open', async () => {
    console.log('[desktop-agent] 已上线并连接中转服务');
    pushLog('system', '电脑代理已上线');
    activeWs = ws;
    for (const message of pendingHookEvents.splice(0)) ws.send(JSON.stringify(message));
    const initial = await buildState(null);
    AGENT_IDS.forEach((id) => rememberStatus(initial.agents[id]));
    ws.send(JSON.stringify({ type: 'state_update', requestId: null, state: initial }));

    heartbeat = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      }
    }, 25_000);

    // Silent 15s status watcher: notifies phone when any AI finishes, waits for approval, or hits quota!
    statusWatcher = setInterval(async () => {
      if (ws.readyState !== WebSocket.OPEN) return;
      // 完成提醒只看主会话日志里的整轮结束，不看状态跳变
      for (const turn of turnWatcher.finished(scanConversations(GEMINI_AGY_DIR))) {
        ws.send(
          JSON.stringify({
            type: 'agent_event',
            agentId: 'gemini',
            eventId: `antigravity:${turn.id}:${turn.turnId}`,
            title: t('✨ Antigravity 任务全部完成！', '✨ Antigravity finished everything!'),
            body: t('整轮任务已结束，后台任务也已跑完', 'The whole task is done, background work included'),
          })
        );
      }
      for (const s of dshWatcher.finished(scanDsh(DSH_HOME))) {
        ws.send(
          JSON.stringify({
            type: 'agent_event',
            agentId: 'deepseek',
            kind: s.failed ? 'error' : 'done',
            eventId: `dsh:${s.id}:${s.turn}`,
            title: s.failed ? t('⚠️ DeepSeek 这一轮出错了', '⚠️ DeepSeek ran into an error') : t('✨ DeepSeek 干完活了！', '✨ DeepSeek finished!'),
            body: s.project,
          })
        );
      }
      quotaPoller.readLogs();
      void quotaPoller.refresh();
      void balancePoller.refresh();
      for (const reset of earlyReset.check(quotaPoller.quotas)) {
        ws.send(JSON.stringify({ type: 'agent_event', ...earlyResetAlert(reset, AGENT_NAMES[reset.agentId]) }));
      }
      if (earlyReset.pending) void quotaPoller.refresh(true); // 尽快再读一次来确认
      for (const alert of quotaWatcher.check(quotaPoller.quotas, AGENT_NAMES)) {
        if (alert.kind === 'quota_back' && earlyReset.covers(alert.agentId)) continue;
        ws.send(JSON.stringify({ type: 'agent_event', ...alert }));
      }
      const next = await buildState(new Date().toISOString());
      // 额度数字变了也要同步给手机，即使状态没变
      const quotaKey = JSON.stringify([quotaPoller.quotas, balancePoller.balance]);
      let changed = quotaKey !== lastQuotaKey;
      lastQuotaKey = quotaKey;
      for (const id of AGENT_IDS) {
        const before = prevStatuses[id];
        const after = next.agents[id].status;
        rememberStatus(next.agents[id]);
        if (before && before !== after) {
          changed = true;
          const name = next.agents[id].name;
          if (next.agents[id].evidence.startsWith(HOOK_EVIDENCE_PREFIX)) {
            // 该变化已由 forwardHookEvent 推送过，这里只同步状态
          } else if (after === 'waiting_approval') {
            ws.send(
              JSON.stringify({
                type: 'agent_event',
                agentId: id,
                title: t(`✋ ${name} 正在等你批准`, `✋ ${name} needs your approval`),
                body: `${next.agents[id].summary}`,
              })
            );
          } else if (after === 'quota_exhausted') {
            ws.send(
              JSON.stringify({
                type: 'agent_event',
                agentId: id,
                title: t(`😵 ${name} 额度耗尽昏倒了`, `😵 ${name} ran out of quota and fainted`),
                body: `${next.agents[id].summary}`,
              })
            );
          }
        }
      }
      if (changed) {
        ws.send(JSON.stringify({ type: 'state_update', requestId: null, state: next }));
      }
    }, 15_000);
  });

  ws.on('message', async (raw) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(raw));
    } catch {
      return;
    }

    if (msg.type === 'patrol_request') {
      const nowIso = new Date().toISOString();
      pushLog('patrol', t('收到手机端刷新请求，已更新全部 AI 状态', 'Refreshed every AI for the phone'));
      const state = await buildState(nowIso);
      ws.send(JSON.stringify({ type: 'state_update', requestId: msg.requestId ?? null, state }));
      void quotaPoller.refresh(true); // 结果由下一次巡查同步
      void balancePoller.refresh(true);
      return;
    }

    if (msg.type === 'set_team') {
      teamStore.update(msg.team);
      await pushState();
      return;
    }

    if (typeof msg.type === 'string' && msg.type.startsWith('chat_')) {
      await handleChat(ws, msg);
      return;
    }

    if (msg.type === 'list_conversations') {
      const convs =
        (await listAntigravityConversations(
          {
            lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
            csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
          },
          15
        )) ?? [];
      ws.send(
        JSON.stringify({
          type: 'conversations_list',
          requestId: msg.requestId ?? null,
          conversations: convs,
        })
      );
      return;
    }

    if (msg.type === 'get_transcript') {
      const cid = String(msg.conversationId ?? '');
      const messages = readLocalTranscript(cid, path.join(GEMINI_AGY_DIR, 'brain'));
      ws.send(
        JSON.stringify({
          type: 'transcript_result',
          requestId: msg.requestId ?? null,
          conversationId: cid,
          messages,
        })
      );
      return;
    }

    if (msg.type === 'antigravity_command') {
      const prompt = String(msg.prompt ?? '').trim();
      const title = String(msg.title ?? '手机远程指令');
      if (!prompt) return;

      pushLog('command', `向 Antigravity 下发指令：${prompt.slice(0, 40)}`);
      const res = await dispatchToAntigravity(
        {
          lsAddress: process.env.ANTIGRAVITY_LS_ADDRESS,
          csrfToken: process.env.ANTIGRAVITY_CSRF_TOKEN,
          projectId: process.env.ANTIGRAVITY_PROJECT_ID,
        },
        prompt,
        title
      );
      ws.send(
        JSON.stringify({
          type: 'command_result',
          requestId: msg.requestId ?? null,
          ...res,
        })
      );
      ws.send(JSON.stringify({ type: 'state_update', requestId: null, state: await buildState(new Date().toISOString()) }));
    }
  });

  ws.on('close', () => {
    if (activeWs === ws) activeWs = null;
    if (heartbeat) clearInterval(heartbeat);
    if (statusWatcher) clearInterval(statusWatcher);
    console.log('[desktop-agent] 连接断开，5 秒后自动重连...');
    setTimeout(connect, 5000);
  });

  ws.on('error', (err) => {
    console.error('[desktop-agent] WebSocket 错误:', err.message);
  });
}

/** 主控对话：列表、打开、发送、批准、停止。只接受这几种固定操作，不执行手机传来的任意命令。 */
async function handleChat(ws: WebSocket, msg: Record<string, unknown>): Promise<void> {
  const requestId = typeof msg.requestId === 'string' ? msg.requestId : null;
  const reply = (o: Record<string, unknown>) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ requestId, ...o }));
  const host = CAPTAIN_HOSTS.find((h) => h === msg.host);
  try {
    if (msg.type === 'chat_approve') {
      const ok = captains.answer(String(msg.approvalId ?? ''), msg.allow === true);
      if (!ok) reply({ type: 'chat_error', message: t('这条请求已经处理过或过期了', 'This request was already handled or has expired') });
      return;
    }
    if (!host) throw new Error(t('这个软件还不能在手机上聊天', 'Chat is not available for this app yet'));
    const conversationId = typeof msg.conversationId === 'string' ? msg.conversationId : '';
    if (msg.type === 'chat_list') {
      reply({ type: 'chat_list_result', host, conversations: await captains.list(host), projects: await captains.projects(host) });
    } else if (msg.type === 'chat_open') {
      reply({ type: 'chat_update', chat: await captains.open(host, conversationId) });
    } else if (msg.type === 'chat_send') {
      const text = String(msg.text ?? '').slice(0, 20_000);
      pushLog('command', t(`手机给 ${CAPTAIN_LABEL[host]} 派活：${text.slice(0, 40)}`, `Phone asked ${CAPTAIN_LABEL[host]}: ${text.slice(0, 40)}`));
      const cwd = typeof msg.cwd === 'string' ? msg.cwd : undefined;
      reply({ type: 'chat_update', chat: await captains.send(host, { conversationId, cwd, text, requestId }) });
    } else if (msg.type === 'chat_stop') {
      captains.stop(host, conversationId);
    }
  } catch (err) {
    reply({ type: 'chat_error', host: host ?? null, message: (err instanceof Error ? err.message : String(err)).slice(0, 300) });
  }
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    captains.dispose();
    process.exit(0);
  });
}

turnWatcher.finished(scanConversations(GEMINI_AGY_DIR)); // 记录基线，启动前已结束的不提醒
dshWatcher.finished(scanDsh(DSH_HOME));
quotaPoller.readLogs();
void quotaPoller.refresh();
void balancePoller.refresh();
connect();

// 串行处理，保证“开工 → 完成”按到达顺序发给手机
let hookChain: Promise<void> = Promise.resolve();
startHookServer(
  hookStore,
  (ev) => {
    hookChain = hookChain
      .then(() => forwardHookEvent(ev))
      .catch((err) => console.error('[desktop-agent] Hook 事件转发失败:', err));
  },
  Number(process.env.TUNSAGENT_HOOK_PORT) || DEFAULT_HOOK_PORT
);
