import './styles.css';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { LocalNotifications } from '@capacitor/local-notifications';
import { PushNotifications } from '@capacitor/push-notifications';
import { OfficeScene, type SisterAnimState } from './officeScene';
import { blockedUntil, quotaView } from './quota';
import { RelayClient, type ConversationItem, type TranscriptItem } from './relayClient';
import {
  AGENT_PROFILES,
  STATUS_META,
  WORKBENCHES,
  type AgentId,
  type MonitorState,
  type RelaySettings,
  type WorkbenchId,
  type WorkbenchPrefs,
} from './types';

const STORAGE_KEY = 'tunsagent_relay_settings_v1';
const STATE_CACHE_KEY = 'tunsagent_last_state_v1';

function parsePairingCode(raw: string): RelaySettings | null {
  const s = raw.trim();
  if (!s) return null;
  try {
    let b64 = s;
    if (s.includes('c=')) {
      const m = s.match(/[?&]c=([A-Za-z0-9\-_]+)/);
      if (m) b64 = m[1];
    }
    const padded = b64.replace(/-/g, '+').replace(/_/g, '/');
    const jsonStr = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
    const obj = JSON.parse(jsonStr) as { u?: string; t?: string };
    if (obj.u && obj.t) return { relayUrl: obj.u.trim(), mobileToken: obj.t.trim() };
  } catch {
    // ignore invalid code
  }
  return null;
}

function loadSettings(): RelaySettings {
  try {
    const fromUrl = parsePairingCode(window.location.search);
    if (fromUrl) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(fromUrl));
      return fromUrl;
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw) as RelaySettings;
  } catch {
    // ignore
  }
  return { relayUrl: '', mobileToken: '' };
}

function saveSettings(s: RelaySettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    (window as unknown as { AndroidKeepAlive?: { configure: (u: string, t: string) => void } })
      .AndroidKeepAlive?.configure(s.relayUrl, s.mobileToken);
  } catch {
    // ignore
  }
}

function mapStatusToAnim(status: string): SisterAnimState {
  switch (status) {
    case 'working':
      return 'typing';
    case 'waiting_approval':
      return 'waiting';
    case 'done':
      return 'coffee';
    case 'slacking':
      return 'slack';
    case 'sleeping':
      return 'sleep';
    case 'stuck':
      return 'stuck';
    case 'quota_exhausted':
      return 'fainted';
    default:
      return 'coffee';
  }
}

const appEl = document.getElementById('app')!;
let drawerOpen = false;
let drawerView: 'list' | 'chat' | 'settings' = 'list';
let activeConvTitle = '新对话';
let activeMessages: TranscriptItem[] = [];
let selectedModel = 'Gemini Neon (Low)';
let showModelPicker = false;
let isAiWorking = false;

const MODEL_OPTIONS = [
  { id: 'Gemini Neon (Low)', label: 'Gemini Neon', tier: 'Low', icon: '✦' },
  { id: 'Gemini Carbon (Medium)', label: 'Gemini Carbon', tier: 'Medium', icon: '✦' },
  { id: 'Gemini Helium (Medium)', label: 'Gemini Helium', tier: 'Medium', icon: '✦' },
  { id: 'Gemini Hydrogen (Medium)', label: 'Gemini Hydrogen', tier: 'Medium', icon: '✦' },
  { id: 'Orchestrator (Neon)', label: 'Orchestrator (Neon)', tier: 'New', icon: '◉' },
  { id: 'Orchestrator (Carbon)', label: 'Orchestrator (Carbon)', tier: 'New', icon: '◉' },
  { id: 'Claude Opus 5.5', label: 'Claude Opus 5.5', tier: 'Medium', icon: '✳' },
  { id: 'Claude Sonnet 5.5', label: 'Claude Sonnet 5.5', tier: 'Medium', icon: '✳' },
];

let lastRenderedMsgSig = '';

function renderChatMessagesOnly(): void {
  const scroll = document.getElementById('chat-scroll');
  if (!scroll) return;
  const sig = `${activeMessages.length}:${activeMessages[activeMessages.length - 1]?.text.slice(-30) ?? ''}:${isAiWorking ? 1 : 0}`;
  if (sig === lastRenderedMsgSig) return;
  lastRenderedMsgSig = sig;

  scroll.innerHTML = `
    ${
      activeMessages.length === 0
        ? '<div style="margin:auto;text-align:center;color:#70757a;font-size:13.5px;padding:24px;">Ask anything, @ to mention, / for actions ✨</div>'
        : activeMessages
            .map((m, idx) =>
              m.role === 'user'
                ? `<div class="ag-msg-user">${esc(m.text)}</div>`
                : `<div class="ag-msg-ai">
                    <div>${renderMarkdown(m.text)}</div>
                    <div class="ag-msg-actions">
                      <button class="ag-copy-btn" data-copy-idx="${idx}" title="复制">📋 复制</button>
                    </div>
                  </div>`
            )
            .join('')
    }
    ${isAiWorking ? '<div class="ag-working">Working…</div>' : ''}
  `;
  scroll.querySelectorAll<HTMLButtonElement>('[data-copy-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const msg = activeMessages[Number(btn.dataset.copyIdx)];
      if (msg) {
        void navigator.clipboard?.writeText(msg.text);
        showToast('已复制回复内容');
      }
    });
  });
  scroll.scrollTop = scroll.scrollHeight;
}
function renderMarkdown(raw: string): string {
  const escaped = esc(raw);
  // Fenced code blocks
  const withBlocks = escaped.replace(/```[\w-]*\n?([\s\S]*?)```/g, (_m, code) => `<pre><code>${code.trim()}</code></pre>`);
  return withBlocks
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/^### (.+)$/gm, '<div style="font-weight:800;font-size:14.5px;margin:8px 0 4px;">$1</div>')
    .replace(/^- (.+)$/gm, '<div style="padding-left:10px;">• $1</div>')
    .replace(/\n/g, '<br/>');
}
let scene: OfficeScene;
let relay: RelayClient;
let settings = loadSettings();
let latestState: MonitorState | null = null;
let isRelayOnline = false;
let isConnecting = false;
let isAuthExpired = false;
let connectTimeoutTimer: number | null = null;
let chatPollTimer: number | null = null;
let pendingAttachmentName = '';
let conversations: ConversationItem[] = [];
let activeConvId = '';
let toastTimer: number | null = null;

function esc(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
let modalOpenedAt = 0;
let megaTimer: number | null = null;
let doneBannerTimer: number | null = null;

interface NotifyPrefs {
  onDone: boolean;
  onApproval: boolean;
  onQuota: boolean;
  onQuotaRecovery: boolean;
}

const PREFS_KEY = 'tunsagent_notify_prefs_v1';
function loadPrefs(): NotifyPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NotifyPrefs>;
      return {
        onDone: parsed.onDone ?? true,
        onApproval: parsed.onApproval ?? true,
        onQuota: parsed.onQuota ?? true,
        onQuotaRecovery: parsed.onQuotaRecovery ?? true,
      };
    }
  } catch {
    // ignore
  }
  return { onDone: true, onApproval: true, onQuota: true, onQuotaRecovery: true };
}
let notifyPrefs = loadPrefs();

function savePrefs(p: NotifyPrefs): void {
  notifyPrefs = p;
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    // ignore
  }
}

const WORKBENCH_KEY = 'tunsagent_workbench_v1';
function loadWorkbench(): WorkbenchPrefs {
  try {
    const parsed = JSON.parse(localStorage.getItem(WORKBENCH_KEY) ?? '{}') as Partial<WorkbenchPrefs>;
    return {
      id: parsed.id && Object.keys(WORKBENCHES).includes(parsed.id) ? parsed.id : 'antigravity',
      customUrl: typeof parsed.customUrl === 'string' ? parsed.customUrl : '',
    };
  } catch {
    return { id: 'antigravity', customUrl: '' };
  }
}
let workbench = loadWorkbench();

function saveWorkbench(next: WorkbenchPrefs): void {
  workbench = next;
  try {
    localStorage.setItem(WORKBENCH_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  const btn = document.getElementById('btn-remote');
  if (btn) btn.title = WORKBENCHES[next.id].label;
}

/** Returns null when a custom URL is missing or is not http(s). */
function resolveWorkbenchUrl(): string | null {
  if (workbench.id !== 'custom') return WORKBENCHES[workbench.id].url;
  const raw = workbench.customUrl.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

async function openWorkbench(): Promise<void> {
  const url = resolveWorkbenchUrl();
  if (!url) {
    showToast('⚠️ 请先填写有效的主控网址（http/https）');
    openSettingsModal();
    return;
  }
  try {
    await Browser.open({ url, toolbarColor: '#144a39', presentationStyle: 'popover' });
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

let notifSeq = 100;
const ALERT_CHANNEL_ID = 'agentun_alerts';

async function initNotificationChannel(): Promise<void> {
  try {
    await LocalNotifications.requestPermissions();
    await LocalNotifications.createChannel({
      id: ALERT_CHANNEL_ID,
      name: '工作室提醒',
      description: 'AI 干活完成、等待审批与额度变化提醒',
      importance: 4, // IMPORTANCE_HIGH: pops heads-up banner + sound on Honor/Android!
      visibility: 1,
      vibration: true,
    });
  } catch {
    // Web browser environment
  }
}

function sendSystemNotification(title: string, body: string): void {
  try {
    // Omit `schedule.at` so Android fires the notification IMMEDIATELY (zero 100ms race drop!)
    void LocalNotifications.schedule({
      notifications: [
        {
          id: ++notifSeq,
          title,
          body,
          channelId: ALERT_CHANNEL_ID,
        },
      ],
    }).catch((err) => {
      console.warn('LocalNotifications failed:', err);
    });
  } catch {
    // Web browser fallback
  }
}

function showDoneBanner(id: AgentId, summary?: string): void {
  if (!notifyPrefs.onDone) return;
  const profile = AGENT_PROFILES[id];
  const banner = document.getElementById('done-banner');
  const title = document.getElementById('done-title');
  const desc = document.getElementById('done-desc');
  if (!banner || !title || !desc) return;
  const badge = AGENT_BADGE[id];
  title.textContent = `${badge.icon} ${profile.displayName} 干完活啦！`;
  desc.textContent = summary || '任务已完成并提交，点击查看最新对话结果 ✨';
  banner.classList.add('show');
  try {
    navigator.vibrate?.(45);
  } catch {
    // ignore
  }
  if (doneBannerTimer) window.clearTimeout(doneBannerTimer);
  doneBannerTimer = window.setTimeout(() => {
    banner.classList.remove('show');
  }, 5500);
}

function renderQuotaCards(): string {
  return (['gemini', 'claude', 'gpt'] as AgentId[])
    .map((id) => {
      const snap = latestState?.agents?.[id];
      const title = `<span>${AGENT_BADGE[id].icon} ${AGENT_PROFILES[id].displayName}</span>`;
      if (!snap?.quota?.windows?.length) {
        const exhausted = snap?.status === 'quota_exhausted';
        return `
          <div class="quota-card${exhausted ? ' out' : ''}">
            <div class="quota-head">${title}<small>${exhausted ? '已触限，等待重置' : '额度未接入'}</small></div>
          </div>`;
      }
      const view = quotaView(snap.quota);
      const rows = view.windows
        .map(
          (w) => `
            <div class="quota-row">
              <span>${w.label}</span>
              <div class="quota-bar-bg" role="img" aria-label="${w.label}已用 ${w.used}%${w.elapsed === null ? '' : `，时间已过 ${Math.round(w.elapsed)}%`}">
                <div class="quota-bar-fill ${w.level}" style="width:${w.used}%;"></div>
                ${w.elapsed === null ? '' : `<i class="quota-now" style="left:${w.elapsed.toFixed(1)}%;"></i>`}
              </div>
              <b>${w.used}%</b>
              <div class="quota-foot"><span>${w.left}</span><span>${w.right}</span></div>
            </div>`
        )
        .join('');
      return `
        <div class="quota-card ${view.level}">
          <div class="quota-head">${title}<small>${view.updated}</small></div>
          <div class="quota-verdict">${view.verdict}</div>
          ${rows}
        </div>`;
    })
    .join('');
}

function openSettingsModal(): void {
  const modal = document.getElementById('settings-modal')!;
  const body = document.getElementById('settings-body')!;
  const isOnline = isRelayOnline;

  body.innerHTML = `
    <div class="settings-scroll">
      <div style="font-size:12px;font-weight:900;color:#144a39;">📊 三姐妹额度（已用）</div>
      <div id="quota-list" class="quota-list">${renderQuotaCards()}</div>
      <div class="quota-legend"><i></i>竖线是时间进度，色条没超过它就够用</div>

      <div class="vpn-card">
        <button id="btn-set-save" class="vpn-orb ${isOnline ? 'online' : isConnecting ? 'connecting' : isAuthExpired ? 'error' : ''}" title="${isOnline ? '已连接家里电脑' : '点击连接家里电脑'}">
          ${isOnline ? '✓' : isConnecting ? '◌' : '⏻'}
        </button>
        <div class="vpn-status-title">${
          isOnline
            ? '🟢 已连接家里电脑'
            : isConnecting
              ? '正在握手连接家里电脑…'
              : isAuthExpired
                ? '⚠️ 登录已过期，请重新连接'
                : '点击上方按钮连接家里电脑'
        }</div>
        <div class="vpn-status-sub">${
          isOnline
            ? '保持在线中 · 只有点击下方注销才会退出'
            : isConnecting
              ? '正在验证中转密钥，请稍候…'
              : isAuthExpired
                ? '连接凭证已失效或长时间断线，请重新登录'
                : '填好中转地址与密钥后点电源键一键连接'
        }</div>
        ${
          isOnline
            ? `<button id="btn-vpn-logout" style="margin-top:4px;border:1px solid rgba(255,140,140,0.55);background:rgba(255,90,90,0.16);color:#ffd4d4;border-radius:999px;padding:7px 18px;font-size:12px;font-weight:800;cursor:pointer;">注销并断开连接</button>`
            : `<div class="vpn-fields">
                <input id="set-pair" class="vpn-input" type="text" placeholder="一键配对码（粘贴 agentun://pair?... 自动填写）" />
                <input id="set-url" class="vpn-input" type="text" placeholder="wss://xxx.workers.dev/ws/mobile" value="${esc(settings.relayUrl)}" />
                <input id="set-token" class="vpn-input" type="password" placeholder="安全密钥 (Mobile Token)" value="${esc(settings.mobileToken)}" />
              </div>`
        }
      </div>

      <div style="font-size:12px;font-weight:900;color:#144a39;margin-top:4px;">⚡ 主控工作台</div>
      <label class="toggle-row"><span>点主控时打开</span>
        <select id="set-workbench" style="border:1.5px solid #e5d2ba;border-radius:10px;padding:6px 8px;font-size:12.5px;font-weight:700;color:#3b2a1e;background:#fffaf2;">
          ${(Object.keys(WORKBENCHES) as WorkbenchId[])
            .map((id) => `<option value="${id}" ${workbench.id === id ? 'selected' : ''}>${WORKBENCHES[id].label}</option>`)
            .join('')}
        </select>
      </label>
      <input id="set-workbench-url" type="url" inputmode="url" aria-label="自定义主控网址" placeholder="https://example.com" value="${esc(workbench.customUrl)}" style="display:${workbench.id === 'custom' ? 'block' : 'none'};width:100%;box-sizing:border-box;border:1.5px solid #e5d2ba;border-radius:12px;padding:9px 11px;font-size:12.5px;color:#3b2a1e;background:#fff;" />

      <div style="font-size:12px;font-weight:900;color:#144a39;margin-top:4px;">🔔 提醒通知开关</div>
      <label class="toggle-row"><span>✅ 干活完成提醒</span><input id="tog-done" type="checkbox" ${notifyPrefs.onDone ? 'checked' : ''} /></label>
      <label class="toggle-row"><span>✋ 等待审批提醒</span><input id="tog-app" type="checkbox" ${notifyPrefs.onApproval ? 'checked' : ''} /></label>
      <label class="toggle-row"><span>🔴 额度耗尽提醒</span><input id="tog-quota" type="checkbox" ${notifyPrefs.onQuota ? 'checked' : ''} /></label>
      <label class="toggle-row"><span>⚡ 额度恢复提醒</span><input id="tog-quota-rec" type="checkbox" ${notifyPrefs.onQuotaRecovery ? 'checked' : ''} /></label>

      <div style="display:flex;gap:8px;margin-top:2px;">
        <button id="btn-clear-cache" class="act-chip" style="flex:1;">🧹 清理本地缓存</button>
      </div>
    </div>
  `;

  document.getElementById('btn-vpn-logout')?.addEventListener('click', () => {
    if (connectTimeoutTimer) {
      window.clearTimeout(connectTimeoutTimer);
      connectTimeoutTimer = null;
    }
    isRelayOnline = false;
    isConnecting = false;
    isAuthExpired = false;
    latestState = null;
    localStorage.removeItem(STATE_CACHE_KEY);
    settings = { ...settings, mobileToken: '' };
    saveSettings(settings);
    relay.updateSettings(settings);
    showToast('已注销并断开家里电脑连接');
    openSettingsModal();
  });

  document.getElementById('set-pair')?.addEventListener('input', (e) => {
    const parsed = parsePairingCode((e.target as HTMLInputElement).value);
    if (parsed) {
      (document.getElementById('set-url') as HTMLInputElement).value = parsed.relayUrl;
      (document.getElementById('set-token') as HTMLInputElement).value = parsed.mobileToken;
      showToast('✨ 已自动识别一键配对码，点电源键即可连接！');
    }
  });

  document.getElementById('btn-set-save')!.addEventListener('click', () => {
    if (isRelayOnline) return;
    const urlInput = document.getElementById('set-url') as HTMLInputElement | null;
    const tokenInput = document.getElementById('set-token') as HTMLInputElement | null;
    if (urlInput && tokenInput) {
      settings = {
        relayUrl: urlInput.value.trim(),
        mobileToken: tokenInput.value.trim(),
      };
      saveSettings(settings);
    }
    isAuthExpired = false;
    isConnecting = true;
    openSettingsModal();
    relay.updateSettings(settings);
    if (connectTimeoutTimer) window.clearTimeout(connectTimeoutTimer);
    connectTimeoutTimer = window.setTimeout(() => {
      if (!isRelayOnline) {
        isConnecting = false;
        isAuthExpired = true;
        showToast('⚠️ 登录已过期或密钥无效，请重新连接');
        if (modal.classList.contains('open')) openSettingsModal();
      }
    }, 8000);
  });

  const workbenchUrlInput = document.getElementById('set-workbench-url') as HTMLInputElement;
  document.getElementById('set-workbench')!.addEventListener('change', (e) => {
    const id = (e.target as HTMLSelectElement).value as WorkbenchId;
    saveWorkbench({ ...workbench, id });
    workbenchUrlInput.style.display = id === 'custom' ? 'block' : 'none';
  });
  // Save on every keystroke: a connection change re-renders this panel and would drop unsaved text
  workbenchUrlInput.addEventListener('input', () => {
    saveWorkbench({ ...workbench, customUrl: workbenchUrlInput.value });
  });

  const bindToggle = (elId: string, key: keyof NotifyPrefs) => {
    document.getElementById(elId)!.addEventListener('change', (e) => {
      savePrefs({ ...notifyPrefs, [key]: (e.target as HTMLInputElement).checked });
    });
  };
  bindToggle('tog-done', 'onDone');
  bindToggle('tog-app', 'onApproval');
  bindToggle('tog-quota', 'onQuota');
  bindToggle('tog-quota-rec', 'onQuotaRecovery');

  document.getElementById('btn-clear-cache')!.addEventListener('click', () => {
    localStorage.removeItem(STATE_CACHE_KEY);
    showToast('🧹 已清理本地状态缓存');
  });

  modalOpenedAt = performance.now();
  modal.classList.add('open');
}

function showMegaphoneBroadcast(text: string): void {
  const banner = document.getElementById('megaphone-banner');
  const txt = document.getElementById('mega-text');
  if (!banner || !txt) return;
  txt.textContent = `“${text}”`;
  banner.classList.add('show');
  if (megaTimer) window.clearTimeout(megaTimer);
  megaTimer = window.setTimeout(() => {
    banner.classList.remove('show');
  }, 3600);
}

function showToast(msg: string): void {
  let el = document.querySelector('.toast') as HTMLDivElement | null;
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.style.cssText =
      'position:fixed;top:64px;left:50%;transform:translateX(-50%);background:rgba(48,34,24,0.92);color:#fff8ee;padding:8px 14px;border-radius:999px;font-size:12px;font-weight:700;z-index:60;pointer-events:none;transition:opacity 0.2s;';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.opacity = '1';
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    if (el) el.style.opacity = '0';
  }, 2400);
}

const AGENT_BADGE: Record<AgentId, { icon: string; color: string }> = {
  gemini: { icon: '🐱', color: '#5c5ce0' },
  claude: { icon: '🌻', color: '#e07a38' },
  gpt: { icon: '🐉', color: '#8a6be0' },
};

interface DialogueItem {
  id: AgentId;
  text: string;
  priority: 'high' | 'normal';
}

const dialogueQueue: DialogueItem[] = [];
let activeDialogue: DialogueItem | null = null;
let dialogueTimer: number | null = null;

function renderDialogueBar(): void {
  const bar = document.getElementById('dlg-bar');
  if (!bar) return;
  if (!activeDialogue) {
    bar.classList.remove('visible');
    return;
  }
  const profile = AGENT_PROFILES[activeDialogue.id];
  const badge = AGENT_BADGE[activeDialogue.id];
  const avatar = document.getElementById('dlg-avatar')!;
  const name = document.getElementById('dlg-name')!;
  const text = document.getElementById('dlg-text')!;
  const queueEl = document.getElementById('dlg-queue')!;

  avatar.textContent = badge.icon;
  avatar.style.background = badge.color;
  name.textContent = profile.displayName;
  text.textContent = activeDialogue.text;
  queueEl.innerHTML = dialogueQueue
    .slice(0, 3)
    .map((q) => `<span class="dlg-dot" style="background:${AGENT_BADGE[q.id].color};">${AGENT_BADGE[q.id].icon}</span>`)
    .join('');
  bar.classList.add('visible');
}

function advanceDialogue(): void {
  if (dialogueTimer) {
    window.clearTimeout(dialogueTimer);
    dialogueTimer = null;
  }
  activeDialogue = dialogueQueue.shift() ?? null;
  renderDialogueBar();
  if (activeDialogue) {
    dialogueTimer = window.setTimeout(() => advanceDialogue(), 3800);
  }
}

function enqueueDialogue(id: AgentId, text: string, priority: 'high' | 'normal' = 'normal'): void {
  if (activeDialogue && activeDialogue.id === id && activeDialogue.text === text) return;
  if (dialogueQueue.some((q) => q.id === id && q.text === text)) return;

  if (priority === 'high') {
    dialogueQueue.unshift({ id, text, priority });
    if (dialogueQueue.length > 4) dialogueQueue.pop();
    advanceDialogue();
  } else {
    if (dialogueQueue.length >= 4) return;
    dialogueQueue.push({ id, text, priority });
    if (!activeDialogue) advanceDialogue();
    else renderDialogueBar();
  }
}

function openPeekModal(id: AgentId): void {
  const modal = document.getElementById('peek-modal')!;
  const body = document.getElementById('peek-body')!;
  const title = document.getElementById('peek-title')!;
  const profile = AGENT_PROFILES[id];
  const snap = latestState?.agents?.[id];
  const isLive = isRelayOnline && Boolean(latestState?.desktopOnline);
  const statusLabel = snap ? STATUS_META[snap.status]?.label ?? snap.status : '待机中';
  const updatedText = snap?.updatedAt ? new Date(snap.updatedAt).toLocaleTimeString() : '本地缓存';

  // Refresh latest state on demand when opening peek monitor!
  relay?.requestPatrol();

  title.textContent = `🖥️ 偷看 ${profile.displayName} 的电脑屏幕`;
  body.innerHTML = `
    <div class="monitor-frame">
      <div class="mon-top">
        <div class="mon-dots">
          <span style="background:#ff5f56;"></span>
          <span style="background:#ffbd2e;"></span>
          <span style="background:#27c93f;"></span>
        </div>
        <span style="color:${isLive ? '#7ee0a8' : '#f5b971'};font-weight:800;">
          ${isLive ? '● LIVE' : '○ 离线演示 / 缓存'} · ${esc(snap?.project ?? 'tunsagent')}
        </span>
      </div>
      <div style="color:#7ee0a8;font-weight:700;margin-bottom:4px;">[${esc(statusLabel)}] ${esc(updatedText)}</div>
      <div style="color:#f5f0e6;white-space:pre-wrap;">${esc(snap?.summary ?? '当前未连接家里电脑，正在本地演示模式待机 ✨')}</div>
      <div style="color:#8da095;font-size:11px;margin-top:8px;">依据：${esc(snap?.evidence ?? '本地演示状态')}</div>
    </div>
  `;
  modalOpenedAt = performance.now();
  modal.classList.add('open');
}

function openInteractModal(id: AgentId): void {
  const modal = document.getElementById('peek-modal')!;
  const body = document.getElementById('peek-body')!;
  const title = document.getElementById('peek-title')!;
  const profile = AGENT_PROFILES[id];
  const badge = AGENT_BADGE[id];
  const isManual = scene.isManualOverride(id);
  const { state, routine } = scene.getAgentVisualState(id);

  // Determine which single chip is currently active for orange highlight
  let activeKey = state as string;
  if (routine === 'to_coffee' || routine === 'at_coffee' || routine === 'return_coffee') activeKey = 'to_coffee';
  else if (routine === 'to_bookshelf' || routine === 'at_bookshelf' || routine === 'return_book') activeKey = 'to_bookshelf';
  else if (routine === 'to_sofa' || routine === 'on_sofa') activeKey = 'to_sofa';
  else if (routine === 'to_treadmill' || routine === 'on_treadmill') activeKey = 'to_treadmill';
  else if (state === 'slack') activeKey = 'gaming';

  const cls = (key: string) => `act-chip${activeKey === key ? ' active' : ''}`;

  title.innerHTML = `${badge.icon} ${profile.displayName} <span class="mode-badge ${isManual ? 'manual' : 'auto'}">${isManual ? '手动演示中' : '自动同步中'}</span>`;
  body.innerHTML = `
    <div style="font-size:11px;font-weight:800;color:#7a6656;margin-bottom:6px;">工位状态</div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px;">
      <button class="${cls('typing')}" data-act="typing">⌨️ 干活</button>
      <button class="${cls('gaming')}" data-act="gaming">🎮 打游戏</button>
      <button class="${cls('reading')}" data-act="reading">📖 看书</button>
      <button class="${cls('sleep')}" data-act="sleep">💤 睡觉</button>
    </div>

    <div style="font-size:11px;font-weight:800;color:#7a6656;margin-bottom:6px;">起身去玩</div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;">
      <button class="${cls('to_coffee')}" data-routine="to_coffee">☕ 接咖啡</button>
      <button class="${cls('to_bookshelf')}" data-routine="to_bookshelf">📚 拿书</button>
      <button class="${cls('to_sofa')}" data-routine="to_sofa">🛋️ 躺沙发</button>
      <button class="${cls('to_treadmill')}" data-routine="to_treadmill">🏃 跑步机</button>
    </div>

    <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
      <button class="act-chip primary" data-act="peek">🖥️ 偷看屏幕</button>
      <button class="act-chip primary" data-act="auto">🔄 恢复自动同步</button>
    </div>
  `;

  body.querySelectorAll<HTMLButtonElement>('.act-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const act = btn.dataset.act;
      const routineVal = btn.dataset.routine as
        | 'to_coffee'
        | 'to_bookshelf'
        | 'to_sofa'
        | 'to_treadmill'
        | undefined;
      if (act === 'peek') {
        openPeekModal(id);
        return;
      }
      body.querySelectorAll('.act-chip').forEach((el) => el.classList.remove('active'));
      if (act !== 'auto') btn.classList.add('active');
      if (act === 'auto') {
        scene.clearManualOverride(id);
        const snap = latestState?.agents?.[id];
        if (snap) scene.setAgentState(id, mapStatusToAnim(snap.status), true);
        enqueueDialogue(id, '已恢复跟随真实状态自动同步 ✨', 'high');
      } else if (act) {
        scene.setAgentState(id, act as SisterAnimState, false);
      } else if (routineVal) {
        scene.triggerRoutine(id, routineVal);
      }
      modal.classList.remove('open');
    });
  });

  modalOpenedAt = performance.now();
  modal.classList.add('open');
}

function renderDrawerBody(): void {
  const body = document.getElementById('drawer-body');
  const title = document.getElementById('drawer-title');
  const backBtn = document.getElementById('btn-drawer-back') as HTMLButtonElement | null;
  if (!body || !title || !backBtn) return;

  backBtn.style.display = drawerView === 'list' ? 'none' : 'inline-flex';

  if (drawerView === 'settings') {
    title.textContent = '⚙️ 连接设置';
    body.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:8px;">
        <label style="font-size:11px;font-weight:700;color:#7a6656;">Cloudflare 中转地址</label>
        <input id="cfg-url" type="text" placeholder="wss://xxx.workers.dev/ws/mobile" value="${settings.relayUrl}" style="border:1.5px solid #e5d2ba;border-radius:12px;padding:9px 11px;font-size:12.5px;background:#fff;" />
        <label style="font-size:11px;font-weight:700;color:#7a6656;">安全密钥 (Mobile Token)</label>
        <input id="cfg-token" type="password" placeholder="输入连接密钥" value="${settings.mobileToken}" style="border:1.5px solid #e5d2ba;border-radius:12px;padding:9px 11px;font-size:12.5px;background:#fff;" />
        <button id="btn-save-cfg" style="margin-top:4px;border:none;border-radius:12px;background:linear-gradient(135deg,#ffbe76,#f08a38);color:#fff;padding:10px;font-size:13px;font-weight:800;cursor:pointer;">保存并自动连接</button>
      </div>
    `;
    document.getElementById('btn-save-cfg')!.addEventListener('click', () => {
      settings = {
        relayUrl: (document.getElementById('cfg-url') as HTMLInputElement).value.trim(),
        mobileToken: (document.getElementById('cfg-token') as HTMLInputElement).value.trim(),
      };
      saveSettings(settings);
      relay.updateSettings(settings);
      showToast('✅ 配置已保存，正在自动连接...');
      drawerView = 'list';
      renderDrawerBody();
    });
    return;
  }

  if (drawerView === 'chat') {
    title.textContent = activeConvTitle.slice(0, 22);
    body.style.cssText = 'flex:1;display:flex;flex-direction:column;min-height:0;';
    const activeMod = MODEL_OPTIONS.find((m) => m.id === selectedModel) ?? MODEL_OPTIONS[0];
    body.innerHTML = `
      <div class="ag-chat-wrap">
        <div class="ag-messages" id="chat-scroll">
          ${
            activeMessages.length === 0
              ? '<div style="margin:auto;text-align:center;color:#70757a;font-size:13.5px;padding:24px;">Ask anything, @ to mention, / for actions ✨</div>'
              : activeMessages
                  .map((m, idx) =>
                    m.role === 'user'
                      ? `<div class="ag-msg-user">${esc(m.text)}</div>`
                      : `<div class="ag-msg-ai">
                          <div>${renderMarkdown(m.text)}</div>
                          <div class="ag-msg-actions">
                            <button class="ag-copy-btn" data-copy-idx="${idx}" title="复制">📋 复制</button>
                          </div>
                        </div>`
                  )
                  .join('')
          }
          ${isAiWorking ? '<div class="ag-working">Working…</div>' : ''}
        </div>

        ${
          showModelPicker
            ? `<div style="border-top:1px solid #e8eaed;background:#fff;max-height:46vh;overflow-y:auto;">
                <div style="padding:10px 14px;font-size:12px;font-weight:700;color:#5f6368;display:flex;justify-content:space-between;align-items:center;">
                  <span>Model</span>
                  <button id="btn-close-models" style="border:none;background:transparent;font-size:15px;cursor:pointer;">✕</button>
                </div>
                ${MODEL_OPTIONS.map(
                  (m) => `
                  <button class="ag-model-item" data-model-id="${esc(m.id)}">
                    <span>${m.icon} <strong>${esc(m.label)}</strong> <span style="color:#70757a;font-size:12.5px;margin-left:4px;">${esc(m.tier)}</span></span>
                    <span style="color:#144a39;font-weight:900;">${m.id === selectedModel ? '✓' : '›'}</span>
                  </button>`
                ).join('')}
              </div>`
            : ''
        }

        <div class="ag-composer">
          ${
            pendingAttachmentName
              ? `<div style="font-size:11.5px;color:#144a39;background:#eaf5ef;padding:4px 10px;border-radius:10px;margin-bottom:6px;display:flex;justify-content:space-between;align-items:center;"><span>📎 ${esc(pendingAttachmentName)}</span><button id="btn-clear-att" style="border:none;background:transparent;color:#144a39;font-weight:900;cursor:pointer;">✕</button></div>`
              : ''
          }
          <textarea id="chat-input" class="ag-textarea" rows="1" placeholder="Ask anything, @ to mention, / for actions"></textarea>
          <div class="ag-composer-bar">
            <div style="display:flex;align-items:center;gap:6px;">
              <label for="chat-file" class="ag-icon-btn" style="width:30px;height:30px;font-size:18px;" title="添加附件或图片">＋</label>
              <input id="chat-file" type="file" accept="image/*,*/*" style="display:none;" />
              <button id="btn-pick-model" class="ag-model-pill" type="button">${activeMod.icon} ${esc(activeMod.label)} <span style="color:#70757a;">${esc(activeMod.tier)}</span> ▾</button>
            </div>
            <button id="btn-chat-send" class="ag-send-btn" title="发送">↑</button>
          </div>
        </div>
      </div>
    `;
    const scroll = document.getElementById('chat-scroll');
    if (scroll) scroll.scrollTop = scroll.scrollHeight;

    body.querySelectorAll<HTMLButtonElement>('[data-copy-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const msg = activeMessages[Number(btn.dataset.copyIdx)];
        if (msg) {
          void navigator.clipboard?.writeText(msg.text);
          showToast('已复制回复内容');
        }
      });
    });

    document.getElementById('btn-pick-model')?.addEventListener('click', () => {
      showModelPicker = !showModelPicker;
      renderDrawerBody();
    });
    document.getElementById('btn-close-models')?.addEventListener('click', () => {
      showModelPicker = false;
      renderDrawerBody();
    });
    body.querySelectorAll<HTMLButtonElement>('[data-model-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedModel = btn.dataset.modelId || selectedModel;
        showModelPicker = false;
        renderDrawerBody();
      });
    });

    document.getElementById('btn-clear-att')?.addEventListener('click', () => {
      pendingAttachmentName = '';
      renderDrawerBody();
    });
    document.getElementById('chat-file')?.addEventListener('change', (e) => {
      const f = (e.target as HTMLInputElement).files?.[0];
      if (f) {
        pendingAttachmentName = f.name;
        renderDrawerBody();
      }
    });

    document.getElementById('btn-chat-send')!.addEventListener('click', () => {
      const input = document.getElementById('chat-input') as HTMLTextAreaElement;
      const rawText = input.value.trim();
      if (!rawText && !pendingAttachmentName) return;
      const text = pendingAttachmentName ? `${rawText}\n[附件: ${pendingAttachmentName}]`.trim() : rawText;
      pendingAttachmentName = '';
      const ok = relay.sendAntigravityCommand(text);
      activeMessages.push({ role: 'user', text });
      if (!ok) {
        activeMessages.push({ role: 'assistant', text: '⚠️ 当前未连接到家里电脑，请点左上角 ⚙️ 连接后再发送。' });
        renderDrawerBody();
        return;
      }
      isAiWorking = true;
      showModelPicker = false;
      input.value = '';
      renderChatMessagesOnly();
      showMegaphoneBroadcast(text);

      const lower = text.toLowerCase();
      const targets: AgentId[] = [];
      if (/全员|全部|大家|三姐妹|三兄弟|一起/.test(text)) {
        targets.push('gemini', 'claude', 'gpt');
      } else {
        if (/gemini|前端|ui|界面|主控|antigravity/i.test(lower)) targets.push('gemini');
        if (/claude|克劳德|审查|评审|文案/i.test(lower)) targets.push('claude');
        if (/gpt|codex|后端|数据库|单测|接口/i.test(lower)) targets.push('gpt');
        if (targets.length === 0) targets.push('gemini');
      }
      scene.broadcastBossCommand(targets);
    });
    return;
  }

  // Default: Official-mobile-app-style Conversation List (auto-loaded on open!)
  body.style.cssText = 'flex:1;overflow-y:auto;padding:12px 14px;';
  title.textContent = 'Antigravity';
  body.innerHTML = `
    <div style="display:flex;flex-direction:column;gap:8px;max-height:360px;overflow-y:auto;">
      ${
        conversations.length === 0
          ? '<div style="padding:18px 8px;text-align:center;font-size:12px;color:#8c7765;">连接家里电脑后，你的历史对话会自动显示在这里。<br/>点右上角「＋」可直接发新指令，或点「⚙️」配置连接。</div>'
          : conversations
              .map(
                (c) => `
        <button data-cid="${esc(c.id)}" data-title="${esc(c.title)}" style="text-align:left;border:1.5px solid #ede0cf;background:#fff;border-radius:14px;padding:10px 12px;cursor:pointer;display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div style="min-width:0;">
            <div style="font-size:12.5px;font-weight:800;color:#3b2a1e;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(c.title)}</div>
            <div style="font-size:10.5px;color:#8c7765;margin-top:2px;">${esc(c.id.slice(0, 8))} · 点击查看聊天记录</div>
          </div>
          <span style="font-size:10.5px;font-weight:800;color:${c.running ? '#2b9760' : '#8c7765'};flex-shrink:0;">${c.running ? '运行中' : '›'}</span>
        </button>
      `
              )
              .join('')
      }
    </div>
  `;

  body.querySelectorAll<HTMLButtonElement>('[data-cid]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeConvId = btn.dataset.cid || '';
      activeConvTitle = btn.dataset.title || '对话详情';
      activeMessages = [];
      drawerView = 'chat';
      renderDrawerBody();
      relay.requestTranscript(btn.dataset.cid!);
    });
  });
}

function render(): void {
  appEl.innerHTML = `
    <div class="game-viewport">
      <div class="splash-screen" id="splash">
        <img class="splash-logo" src="./assets/agentun-logo.jpg" alt="agentun" />
        <div class="splash-title">agentun</div>
        <div class="splash-sub" id="splash-sub">正在推开工作室的门…</div>
        <div class="splash-bar-wrap"><div class="splash-bar" id="splash-bar"></div></div>
      </div>

      <div id="scene-host" class="scene-canvas-host"></div>

      <!-- Top-Left Settings & Quota Gear Button -->
      <button class="settings-fab" id="btn-settings" title="设置与额度">⚙️</button>

      <!-- Surveillance Camera REC Badge -->
      <div class="rec-badge">
        <span class="rec-dot"></span>
        <span>REC</span>
      </div>

      <!-- Golden Task-Done Delivery Card -->
      <div class="done-banner" id="done-banner">
        <div style="font-size:22px;flex-shrink:0;">🎉</div>
        <div style="flex:1;min-width:0;">
          <div id="done-title" style="font-size:12.5px;font-weight:900;color:#144a39;"></div>
          <div id="done-desc" style="font-size:11.5px;color:#5c4330;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"></div>
        </div>
        <button class="done-btn" type="button">查看结果 ›</button>
      </div>

      <!-- Boss Megaphone Broadcast Overlay -->
      <div class="megaphone-banner" id="megaphone-banner">
        <div class="mega-ico">📢</div>
        <div class="mega-content">
          <div class="mega-label">老大语音广播 · STUDIO INTERCOM</div>
          <div class="mega-text" id="mega-text"></div>
        </div>
      </div>

      <!-- Top Non-Overlapping Dialogue Bar -->
      <div class="dialogue-bar" id="dlg-bar">
        <div class="dlg-avatar" id="dlg-avatar">🐱</div>
        <div class="dlg-body">
          <div class="dlg-meta">
            <span class="dlg-name" id="dlg-name">Gemini</span>
          </div>
          <div class="dlg-text" id="dlg-text"></div>
        </div>
        <div class="dlg-queue" id="dlg-queue"></div>
      </div>

      <div class="hud-bottom" style="justify-content: flex-end;">
        <button class="fab-btn" id="btn-remote" title="${WORKBENCHES[workbench.id].label}">
          <span class="ico">⚡</span>
          <span class="lbl">主控</span>
        </button>
      </div>

      <!-- Settings & Quota Modal -->
      <div class="drawer-backdrop" id="settings-modal">
        <div class="drawer-sheet">
          <div class="drawer-header">
            <h3>⚙️ 工作室设置与额度</h3>
            <button class="close-btn" id="btn-close-settings">✕</button>
          </div>
          <div id="settings-body"></div>
        </div>
      </div>

      <!-- Peek Screen Modal -->
      <div class="drawer-backdrop" id="peek-modal">
        <div class="drawer-sheet">
          <div class="drawer-header">
            <h3 id="peek-title">🖥️ 偷看屏幕</h3>
            <button class="close-btn" id="btn-close-peek">✕</button>
          </div>
          <div id="peek-body"></div>
        </div>
      </div>

      <!-- Fullscreen Mobile Antigravity Chat Drawer -->
      <div class="drawer-backdrop fullscreen" id="drawer">
        <div class="drawer-sheet">
          <div class="ag-topbar">
            <div style="display:flex;align-items:center;gap:6px;min-width:0;">
              <button class="ag-icon-btn" id="btn-drawer-back" style="display:none;">←</button>
              <span class="ag-title" id="drawer-title">Antigravity</span>
            </div>
            <div style="display:flex;align-items:center;gap:2px;">
              <button class="ag-icon-btn" id="btn-new-chat" title="新对话">＋</button>
              <button class="ag-icon-btn" id="btn-open-cfg" title="连接设置">⚙️</button>
              <button class="ag-icon-btn" id="btn-close-drawer" title="返回工作室">✕</button>
            </div>
          </div>
          <div id="drawer-body"></div>
        </div>
      </div>
    </div>
  `;

  const drawer = document.getElementById('drawer')!;
  const peekModal = document.getElementById('peek-modal')!;
  const toggleDrawer = (open: boolean) => {
    drawerOpen = open;
    drawer.classList.toggle('open', drawerOpen);
    if (chatPollTimer) {
      window.clearInterval(chatPollTimer);
      chatPollTimer = null;
    }
    if (open) {
      drawerView = 'list';
      renderDrawerBody();
      // Auto-sync conversations & agent states silently when opened!
      relay.requestConversations();
      relay.requestPatrol();
      // Poll active chat transcript every 3s while user stays in chat view!
      chatPollTimer = window.setInterval(() => {
        if (drawerOpen && drawerView === 'chat' && activeConvId) {
          relay.requestTranscript(activeConvId);
        }
      }, 3000);
    }
  };

  document.getElementById('btn-remote')!.addEventListener('click', () => {
    void openWorkbench();
  });
  document.getElementById('btn-settings')!.addEventListener('click', () => openSettingsModal());
  const settingsModal = document.getElementById('settings-modal')!;
  document.getElementById('btn-close-settings')!.addEventListener('click', () => settingsModal.classList.remove('open'));
  settingsModal.addEventListener('click', (e) => {
    if (performance.now() - modalOpenedAt < 350) return;
    if (e.target === settingsModal) settingsModal.classList.remove('open');
  });
  document.getElementById('done-banner')!.addEventListener('click', () => {
    document.getElementById('done-banner')!.classList.remove('show');
    void openWorkbench();
  });
  document.getElementById('btn-close-drawer')!.addEventListener('click', () => toggleDrawer(false));
  drawer.addEventListener('click', (e) => {
    if (e.target === drawer) toggleDrawer(false);
  });
  document.getElementById('btn-drawer-back')!.addEventListener('click', () => {
    drawerView = 'list';
    renderDrawerBody();
  });
  document.getElementById('btn-new-chat')!.addEventListener('click', () => {
    activeConvTitle = '新对话';
    activeMessages = [];
    drawerView = 'chat';
    renderDrawerBody();
  });
  document.getElementById('btn-open-cfg')!.addEventListener('click', () => {
    drawerView = 'settings';
    renderDrawerBody();
  });
  document.getElementById('btn-close-peek')!.addEventListener('click', () => peekModal.classList.remove('open'));
  peekModal.addEventListener('click', (e) => {
    if (performance.now() - modalOpenedAt < 350) return;
    if (e.target === peekModal) peekModal.classList.remove('open');
  });
}

async function bootstrap(): Promise<void> {
  render();
  const bar = document.getElementById('splash-bar');
  const sub = document.getElementById('splash-sub');
  const splash = document.getElementById('splash');
  const startedAt = performance.now();

  if (bar) bar.style.width = '20%';
  if (sub) sub.textContent = '正在布置阳光工作室…';
  try {
    scene = new OfficeScene(document.getElementById('scene-host')!, {
      onPeekMonitor: (id) => openPeekModal(id),
      onInteractSister: (id) => openInteractModal(id),
      onDialogue: (id, text, priority) => enqueueDialogue(id, text, priority),
    });
    if (bar) bar.style.width = '55%';
    await scene.init();
    if (bar) bar.style.width = '92%';
    if (sub) sub.textContent = '正在唤醒三姐妹与橘猫…';
    // Wait 2 animation frames so PixiJS finishes first GPU paint before fading splash out!
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    if (bar) bar.style.width = '100%';
    if (sub) sub.textContent = '欢迎回来，老大 ✨';
  } catch (err) {
    if (sub) sub.textContent = '部分画面加载异常，正在进入工作室…';
    showToast('⚠️ 场景初始化遇到小问题，已自动降级进入');
    console.error('Scene init error:', err);
  }

  // Hold full bar briefly (320ms) then smoothly cross-fade & zoom into the live studio!
  const elapsed = performance.now() - startedAt;
  const remain = Math.max(320, 1250 - elapsed);
  window.setTimeout(() => {
    splash?.classList.add('done');
  }, remain);

  relay = new RelayClient(
    settings,
    (state: MonitorState) => {
      const prev = latestState;
      latestState = state;
      try {
        localStorage.setItem(STATE_CACHE_KEY, JSON.stringify(state));
      } catch {
        // ignore
      }
      // 设置页开着时只刷新额度区，不动正在输入的内容
      const quotaList = document.getElementById('quota-list');
      if (quotaList) quotaList.innerHTML = renderQuotaCards();
      const newlyWorking: AgentId[] = [];
      (['gemini', 'claude', 'gpt'] as AgentId[]).forEach((id) => {
        const nextSnap = state.agents[id];
        if (!nextSnap) return;
        const prevStatus = prev?.agents?.[id]?.status;
        const pName = AGENT_PROFILES[id].displayName;
        if (prevStatus === 'quota_exhausted' && nextSnap.status !== 'quota_exhausted') {
          if (notifyPrefs.onQuotaRecovery) {
            showToast(`⚡ ${pName} 额度已恢复，可以继续干活啦 ✨`);
            sendSystemNotification(`⚡ ${pName} 额度已恢复`, '额度已重置，可以继续干活啦 ✨');
            enqueueDialogue(id, `老大！我的额度恢复啦，随时可以开工 ✨`, 'high');
            try {
              navigator.vibrate?.(45);
            } catch {
              // ignore
            }
          }
        } else if (prevStatus && prevStatus !== 'quota_exhausted' && nextSnap.status === 'quota_exhausted') {
          if (notifyPrefs.onQuota) {
            showToast(`🔴 ${pName} 额度已用完`);
            sendSystemNotification(
              `🔴 ${pName} 额度已达上限`,
              blockedUntil(nextSnap.quota) ? `预计 ${blockedUntil(nextSnap.quota)} 恢复` : '等待下一周期重置'
            );
          }
        } else if (prevStatus && prevStatus !== 'waiting_approval' && nextSnap.status === 'waiting_approval') {
          if (notifyPrefs.onApproval) {
            showToast(`✋ ${pName} 正在等你审批确认`);
            sendSystemNotification(`✋ ${pName} 正在等你审批`, nextSnap.summary || '请打开主控确认操作');
          }
        }
        if (prevStatus && prevStatus !== 'working' && nextSnap.status === 'working') {
          newlyWorking.push(id);
        } else if (prevStatus === 'working' && nextSnap.status === 'done') {
          scene.celebrateTaskDone(id);
          if (id === 'gemini') {
            showDoneBanner(id, nextSnap.summary);
          }
        } else {
          scene.setAgentState(id, mapStatusToAnim(nextSnap.status), true);
        }
      });
      if (newlyWorking.length > 0) {
        scene.broadcastBossCommand(newlyWorking);
      }
    },
    (msg) => showToast(msg),
    (connState) => {
      const wasOnline = isRelayOnline;
      isRelayOnline = connState === 'online';
      if (isRelayOnline) {
        isConnecting = false;
        isAuthExpired = false;
        if (connectTimeoutTimer) {
          window.clearTimeout(connectTimeoutTimer);
          connectTimeoutTimer = null;
        }
        if (!wasOnline) showToast('🟢 已成功连接家里电脑！');
        const sm = document.getElementById('settings-modal');
        if (sm?.classList.contains('open')) openSettingsModal();
      } else if (wasOnline && settings.mobileToken) {
        // Temporary network hiccup: silently auto-reconnect in background without forcing manual re-login!
        isConnecting = true;
        isAuthExpired = false;
        const sm = document.getElementById('settings-modal');
        if (sm?.classList.contains('open')) openSettingsModal();
      }
    },
    (items) => {
      conversations = items;
      if (drawerOpen && drawerView === 'list') renderDrawerBody();
    },
    (cid, messages) => {
      if (activeConvId && cid && cid !== activeConvId) return;
      activeMessages = messages;
      if (messages.length > 0 && messages[messages.length - 1].role === 'assistant') {
        isAiWorking = false;
      }
      // ONLY update the message list DOM — NEVER destroy #chat-input / Android IME!
      if (drawerOpen && drawerView === 'chat') renderChatMessagesOnly();
    }
  );

  try {
    const cached = localStorage.getItem(STATE_CACHE_KEY);
    if (cached) {
      latestState = JSON.parse(cached) as MonitorState;
      (['gemini', 'claude', 'gpt'] as AgentId[]).forEach((id) => {
        if (latestState?.agents?.[id]) {
          scene.setAgentState(id, mapStatusToAnim(latestState.agents[id].status), true);
        }
      });
    }
  } catch {
    // ignore
  }

  try {
    void CapApp.addListener('backButton', () => {
      const settingsM = document.getElementById('settings-modal');
      const peek = document.getElementById('peek-modal');
      const drawer = document.getElementById('drawer');
      if (settingsM?.classList.contains('open')) {
        settingsM.classList.remove('open');
      } else if (peek?.classList.contains('open')) {
        peek.classList.remove('open');
      } else if (drawer?.classList.contains('open')) {
        if (drawerView !== 'list') {
          drawerView = 'list';
          renderDrawerBody();
        } else {
          drawer.classList.remove('open');
          drawerOpen = false;
        }
      } else {
        void CapApp.exitApp().catch(() => {});
      }
    }).catch(() => {});
  } catch {
    // Web browser environment
  }

  relay.connect();
  try {
    (window as unknown as { AndroidKeepAlive?: { configure: (u: string, t: string) => void } })
      .AndroidKeepAlive?.configure(settings.relayUrl, settings.mobileToken);
  } catch {
    // Web browser environment
  }

  // Create HIGH-importance Android NotificationChannel & register native Firebase FCM push token!
  void initNotificationChannel();
  try {
    void PushNotifications.requestPermissions()
      .then((perm) => {
        if (perm.receive === 'granted') {
          void PushNotifications.register();
        }
      })
      .catch(() => {});
    void PushNotifications.addListener('registration', (token) => {
      relay.registerPushToken(token.value);
    }).catch(() => {});
    void PushNotifications.addListener('pushNotificationReceived', (notif) => {
      showToast(`${notif.title ?? '工作室提醒'} ${notif.body ?? ''}`.trim());
    }).catch(() => {});
  } catch {
    // Web browser environment
  }
}

bootstrap();
