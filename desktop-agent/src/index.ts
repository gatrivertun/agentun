import path from 'node:path';
import WebSocket from 'ws';
import { scanAllAgents, type AgentId, type AgentSnapshot } from './logScanner.ts';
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
  startHookServer,
  toAgentEvent,
  type HookEvent,
} from './hookEvents.ts';
import { TurnWatcher, scanConversations } from './antigravityLog.ts';
import { AGY_BIN, CLAUDE_BIN, CLAUDE_PROJECTS_DIR, CODEX_JS, CODEX_SESSIONS_DIR, GEMINI_AGY_DIR } from './paths.ts';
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

  hookStore.overlay(agents);
  applyQuota(agents, quotaPoller.quotas);

  return {
    desktopOnline: true,
    desktopLastSeen: new Date().toISOString(),
    lastPatrolAt,
    agents,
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
const AGENT_NAMES: Record<AgentId, string> = { gemini: 'Gemini', claude: 'Claude', gpt: 'GPT (Codex)' };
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
    (['gemini', 'claude', 'gpt'] as AgentId[]).forEach((id) => rememberStatus(initial.agents[id]));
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
            title: '✨ Antigravity 任务全部完成！',
            body: '整轮任务已结束，后台任务也已跑完',
          })
        );
      }
      quotaPoller.readLogs();
      void quotaPoller.refresh();
      for (const alert of quotaWatcher.check(quotaPoller.quotas, AGENT_NAMES)) {
        ws.send(JSON.stringify({ type: 'agent_event', ...alert }));
      }
      const next = await buildState(new Date().toISOString());
      // 额度数字变了也要同步给手机，即使状态没变
      const quotaKey = JSON.stringify(quotaPoller.quotas);
      let changed = quotaKey !== lastQuotaKey;
      lastQuotaKey = quotaKey;
      for (const id of ['gemini', 'claude', 'gpt'] as AgentId[]) {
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
                title: `🌻 ${name} 正在等你批准`,
                body: `${next.agents[id].summary}`,
              })
            );
          } else if (after === 'quota_exhausted') {
            ws.send(
              JSON.stringify({
                type: 'agent_event',
                agentId: id,
                title: `😵 ${name} 额度耗尽昏倒了`,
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
      pushLog('patrol', '收到手机端刷新请求，已更新全部 AI 状态');
      const state = await buildState(nowIso);
      ws.send(JSON.stringify({ type: 'state_update', requestId: msg.requestId ?? null, state }));
      void quotaPoller.refresh(true); // 结果由下一次巡查同步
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

turnWatcher.finished(scanConversations(GEMINI_AGY_DIR)); // 记录基线，启动前已结束的不提醒
quotaPoller.readLogs();
void quotaPoller.refresh();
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
