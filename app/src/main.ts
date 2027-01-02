import './styles.css';
import { version } from '../package.json';
import { App as CapApp } from '@capacitor/app';
import { Browser } from '@capacitor/browser';
import { LocalNotifications } from '@capacitor/local-notifications';
import { PushNotifications } from '@capacitor/push-notifications';
import { OfficeScene, type SisterAnimState } from './officeScene';
import { addressed, callName, saveCallName, CALLNAME_MAX } from './callname';
import { ChatPanel, isChatHost } from './chat';
import { lang, saveLang, t, type Lang } from './i18n';
import { balanceView, blockedUntil, quotaView, resetLabel } from './quota';
import { RelayClient } from './relayClient';
import { scanCode } from './scan';
import { runSetup } from './setup';
import { AGENT_TOOLS, HOSTS, hostLabel, hostNote, hostOf, loadTeam, needsPlugin, saveTeam, teamMessage, toolOf, type HostId } from './team';
import { AGENT_IDS, AGENT_PROFILES, statusLabel, type AgentId, type MonitorState, type RelaySettings } from './types';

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
let scene: OfficeScene;
let relay: RelayClient;
let chat: ChatPanel;
const loaded = loadTeam();
let team = loaded.team;
let settings = loadSettings();
let latestState: MonitorState | null = null;
let isRelayOnline = false;
let isConnecting = false;
let isAuthExpired = false;
let connectTimeoutTimer: number | null = null;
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

function updateTeam(next: Partial<typeof team>): void {
  team = { ...team, ...next };
  saveTeam(team);
  syncTeam();
  refreshHud();
}

/** 告诉电脑端选了谁、在哪个软件里、用什么语言 */
function syncTeam(): void {
  relay?.send({ type: 'set_team', team: teamMessage(team) });
}

/** Returns null when a custom URL is missing or is not http(s). */
function customUrl(): string | null {
  const raw = team.customUrl.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** 右下角的主控按钮：能聊天的直接聊，其他的打开官方网页版 */
async function openHost(conversationId = ''): Promise<void> {
  const host = hostOf(team);
  if (isChatHost(host)) {
    chat.open(host, conversationId);
    return;
  }
  if (HOSTS[host].mode === 'status') {
    showToast(t(`${hostLabel(host)} 暂时只能看状态，手机聊天还没开放`, `${hostLabel(host)} shows status only for now. Chat is coming`));
    return;
  }
  const url = host === 'custom' ? customUrl() : HOSTS[host].url!;
  if (!url) {
    showToast(t('先填一个有效的网址（http/https）', 'Enter a valid link first (http/https)'));
    openSettingsModal();
    return;
  }
  try {
    await Browser.open({ url, toolbarColor: '#144a39', presentationStyle: 'popover' });
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

/** 主控按钮、演示横幅和等批准提醒 */
function refreshHud(): void {
  const main = document.getElementById('btn-remote-label');
  if (main) main.textContent = `${t('主控', 'Control')} · ${hostLabel(hostOf(team))}`;
  const demo = document.getElementById('demo-bar');
  if (demo) demo.hidden = isRelayOnline || Boolean(settings.mobileToken);
  const waiting = chat?.firstWaiting() ?? null;
  const ask = document.getElementById('ask-bar');
  if (ask) {
    ask.hidden = !waiting || chat.isOpen();
    if (waiting) document.getElementById('ask-text')!.textContent = `${hostLabel(waiting.host)} · ${waiting.approvals[0].detail.split('\n')[0]}`;
  }
}

/** 重新打开选人或选主控的界面 */
async function editTeam(step: 0 | 1): Promise<void> {
  document.getElementById('settings-modal')!.classList.remove('open');
  const result = await runSetup(appEl.querySelector<HTMLElement>('.game-viewport')!, team, { step, firstRun: false });
  if (!result) return;
  updateTeam({ members: result.members, host: result.host });
  await scene.setTeam(team.members);
  applySnapshots();
}

/** 把电脑发来的状态套到角色身上；没有数据的角色保持原样 */
function applySnapshots(): void {
  for (const id of team.members) {
    const snap = latestState?.agents?.[id];
    if (snap && snap.status !== 'unknown') scene.setAgentState(id, mapStatusToAnim(snap.status), true);
  }
}

let notifSeq = 100;
const ALERT_CHANNEL_ID = 'agentun_alerts';

async function initNotificationChannel(): Promise<void> {
  try {
    await LocalNotifications.requestPermissions();
    await LocalNotifications.createChannel({
      id: ALERT_CHANNEL_ID,
      name: t('工作室提醒', 'Studio alerts'),
      description: t('AI 干活完成、等待审批与额度变化提醒', 'Finished work, approvals and quota changes'),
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
  title.textContent = t(`${profile.icon} ${profile.displayName} 干完活啦！`, `${profile.icon} ${profile.displayName} is done!`);
  desc.textContent = summary || t('任务已完成，点开看看结果 ✨', 'Tap to see the result ✨');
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
  return team.members
    .map((id) => {
      const snap = latestState?.agents?.[id];
      const title = `<span>${AGENT_PROFILES[id].icon} ${AGENT_PROFILES[id].displayName}</span>`;
      if (id === 'deepseek') {
        const view = snap?.balance && balanceView(snap.balance);
        return `
          <div class="quota-card${snap?.balance && !snap.balance.enough ? ' out' : ''}">
            <div class="quota-head">${title}<small>${view ? view.updated : t('余额还没接上', 'Balance not connected')}</small></div>
            ${
              view
                ? `<div class="quota-balance"><small>${t('余额', 'Balance')}</small> ${esc(view.amount)}</div>`
                : `<div class="quota-hint">${t('在电脑端的 .env 里填上 DEEPSEEK_API_KEY 就会显示。密钥只留在你电脑上。', 'Add DEEPSEEK_API_KEY to .env on your computer. The key never leaves it.')}</div>`
            }
          </div>`;
      }
      if (!snap?.quota?.windows?.length) {
        const exhausted = snap?.status === 'quota_exhausted';
        return `
          <div class="quota-card${exhausted ? ' out' : ''}">
            <div class="quota-head">${title}<small>${exhausted ? t('已触限，等待重置', 'Limit reached, waiting for reset') : t('额度还没接上', 'Quota not connected')}</small></div>
          </div>`;
      }
      const view = quotaView(snap.quota);
      const rows = view.windows
        .map(
          (w) => `
            <div class="quota-row">
              <span>${w.label}</span>
              <div class="quota-bar-bg" role="img" aria-label="${w.label} ${w.used}%">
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
          ${snap.quota.earlyResetAt ? `<div class="quota-gift">${t(`🎁 ${resetLabel(snap.quota.earlyResetAt)} 官方提前重置过`, `🎁 Reset early at ${resetLabel(snap.quota.earlyResetAt)}`)}</div>` : ''}
          <div class="quota-verdict">${view.verdict}</div>
          ${rows}
        </div>`;
    })
    .join('');
}

/** 每个 AI 在哪个软件里。自动读得到的不用管，其余要在电脑上装一次提醒插件 */
function renderTools(): string {
  return team.members
    .map((id) => {
      const now = toolOf(team, id);
      return `<div class="set-tool"><div><b>${AGENT_PROFILES[id].displayName}</b>${id === 'deepseek' ? `<em>${t('测试版', 'Beta')}</em>` : ''}
        ${needsPlugin(now) ? `<small>${t('需要在电脑上装一次提醒插件', 'Needs the alert plugin on your computer')}</small>` : ''}</div>
        <select data-tool="${id}" aria-label="${AGENT_PROFILES[id].displayName}">${AGENT_TOOLS[id].map((h) => `<option value="${h}" ${h === now ? 'selected' : ''}>${hostLabel(h)}</option>`).join('')}</select></div>`;
    })
    .join('');
}

function bindTools(): void {
  document.querySelectorAll<HTMLSelectElement>('#set-tools [data-tool]').forEach((sel) =>
    sel.addEventListener('change', () => {
      updateTeam({ tools: { ...team.tools, [sel.dataset.tool as AgentId]: sel.value as HostId } });
      document.getElementById('set-tools')!.innerHTML = renderTools();
      bindTools();
    })
  );
}

function openSettingsModal(): void {
  const modal = document.getElementById('settings-modal')!;
  const body = document.getElementById('settings-body')!;
  const isOnline = isRelayOnline;

  body.innerHTML = `
    <div class="settings-scroll">
      <div class="set-head">${t('我的团队', 'My team')}</div>
      <div class="set-team">
        ${team.members.map((id) => `<img src="./assets/setup/${id}.webp" alt="${AGENT_PROFILES[id].displayName}">`).join('')}
        <button id="btn-edit-team" class="set-edit">${t('调整', 'Change')}</button>
      </div>
      <div id="set-tools">${renderTools()}</div>

      <div class="set-head">${t('主控', 'Control')}</div>
      <div class="set-row"><span><b>${hostLabel(hostOf(team))}</b><small>${hostNote(hostOf(team))}</small></span>
        <button id="btn-edit-host" class="set-edit">${t('换一个', 'Change')}</button></div>
      <label class="toggle-row"><span>${t('改用自己的网址', 'Use my own link')}</span><input id="set-own-url" type="checkbox" ${hostOf(team) === 'custom' ? 'checked' : ''} /></label>
      <input id="set-workbench-url" class="set-url" type="url" inputmode="url" aria-label="${t('自己的网址', 'My own link')}" placeholder="https://example.com" value="${esc(team.customUrl)}" ${hostOf(team) === 'custom' ? '' : 'hidden'} />

      <div style="font-size:12px;font-weight:900;color:#144a39;">${t('📊 额度和余额', '📊 Quota and balance')}</div>
      <div id="quota-list" class="quota-list">${renderQuotaCards()}</div>
      <div class="quota-legend"><i></i>${t('竖线是时间进度，色条没超过它就够用', 'The line is time passed. Stay left of it and you are fine')}</div>

      <div class="vpn-card">
        <button id="btn-set-save" class="vpn-orb ${isOnline ? 'online' : isConnecting ? 'connecting' : isAuthExpired ? 'error' : ''}" title="${isOnline ? t('已连接电脑', 'Connected') : t('点击连接电脑', 'Connect')}">
          ${isOnline ? '✓' : isConnecting ? '◌' : '⏻'}
        </button>
        <div class="vpn-status-title">${
          isOnline
            ? t('🟢 已连接电脑', '🟢 Connected to your computer')
            : isConnecting
              ? t('正在连接电脑…', 'Connecting…')
              : isAuthExpired
                ? t('⚠️ 连不上，请检查后重试', '⚠️ Could not connect, please check and retry')
                : t('还没连接电脑', 'Not connected yet')
        }</div>
        <div class="vpn-status-sub">${
          isOnline
            ? t('一直保持在线，点下面的按钮才会退出', 'Stays online until you sign out below')
            : isConnecting
              ? t('正在验证密钥，请稍候…', 'Checking the key…')
              : isAuthExpired
                ? t('地址或密钥不对，或者电脑端没开', 'Wrong address or key, or the desktop app is not running')
                : t('扫电脑上的二维码，或粘贴配对码再点电源键', 'Scan the code on your computer, or paste it and tap the power button')
        }</div>
        ${
          isOnline
            ? `<button id="btn-vpn-logout" style="margin-top:4px;border:1px solid rgba(255,140,140,0.55);background:rgba(255,90,90,0.16);color:#ffd4d4;border-radius:999px;padding:7px 18px;font-size:12px;font-weight:800;cursor:pointer;">${t('注销并断开', 'Sign out')}</button>`
            : `<button id="btn-scan" class="vpn-scan">${t('扫码连接', 'Scan to connect')}</button>
              <div class="vpn-fields">
                <input id="set-pair" class="vpn-input" type="text" placeholder="${t('配对码（粘贴 agentun://pair?… 自动填好）', 'Pairing code (paste agentun://pair?…)')}" />
                <input id="set-url" class="vpn-input" type="text" placeholder="wss://xxx.workers.dev/ws/mobile" value="${esc(settings.relayUrl)}" />
                <input id="set-token" class="vpn-input" type="password" placeholder="${t('安全密钥', 'Key')} (Mobile Token)" value="${esc(settings.mobileToken)}" />
              </div>`
        }
      </div>

      <div style="font-size:12px;font-weight:900;color:#144a39;margin-top:4px;">${t('🔔 提醒', '🔔 Alerts')}</div>
      <label class="toggle-row"><span>${t('✅ 干完活', '✅ Finished work')}</span><input id="tog-done" type="checkbox" ${notifyPrefs.onDone ? 'checked' : ''} /></label>
      <label class="toggle-row"><span>${t('✋ 等你批准', '✋ Needs approval')}</span><input id="tog-app" type="checkbox" ${notifyPrefs.onApproval ? 'checked' : ''} /></label>
      <label class="toggle-row"><span>${t('🔴 额度用完', '🔴 Out of quota')}</span><input id="tog-quota" type="checkbox" ${notifyPrefs.onQuota ? 'checked' : ''} /></label>
      <label class="toggle-row"><span>${t('⚡ 额度恢复或提前重置', '⚡ Quota back or reset early')}</span><input id="tog-quota-rec" type="checkbox" ${notifyPrefs.onQuotaRecovery ? 'checked' : ''} /></label>

      <div class="set-head">${t('她们怎么称呼你', 'What they call you')}</div>
      <input id="set-callname" class="set-url" type="text" maxlength="${CALLNAME_MAX}" aria-label="${t('她们怎么称呼你', 'What they call you')}" placeholder="${t('不填就随她们叫', 'Leave empty and they decide')}" value="${esc(callName)}" />

      <div class="set-head">${t('语言', 'Language')}</div>
      <div class="set-lang">
        ${(['zh', 'en'] as Lang[]).map((l) => `<button class="act-chip${l === lang ? ' active' : ''}" data-lang="${l}" aria-pressed="${l === lang}">${l === 'zh' ? '中文' : 'English'}</button>`).join('')}
      </div>

      <div style="display:flex;gap:8px;margin-top:2px;">
        <button id="btn-clear-cache" class="act-chip" style="flex:1;">${t('🧹 清理本地缓存', '🧹 Clear local cache')}</button>
      </div>
      <div class="set-version">Agentun ${version}</div>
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
    showToast(t('已断开电脑', 'Signed out'));
    openSettingsModal();
  });

  document.getElementById('btn-scan')?.addEventListener('click', () => {
    void scanCode(appEl.querySelector<HTMLElement>('.game-viewport')!, (text) => text.startsWith('agentun://pair?') && parsePairingCode(text) !== null).then((code) => {
      const parsed = code && parsePairingCode(code);
      if (!parsed) return;
      (document.getElementById('set-url') as HTMLInputElement).value = parsed.relayUrl;
      (document.getElementById('set-token') as HTMLInputElement).value = parsed.mobileToken;
      document.getElementById('btn-set-save')!.click(); // 扫到就直接连
    });
  });

  document.getElementById('set-pair')?.addEventListener('input', (e) => {
    const parsed = parsePairingCode((e.target as HTMLInputElement).value);
    if (parsed) {
      (document.getElementById('set-url') as HTMLInputElement).value = parsed.relayUrl;
      (document.getElementById('set-token') as HTMLInputElement).value = parsed.mobileToken;
      showToast(t('✨ 配对码已识别，点电源键就能连接', '✨ Pairing code recognised. Tap the power button'));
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
        showToast(t('⚠️ 连不上电脑，请检查后重试', '⚠️ Could not connect, please check and retry'));
        if (modal.classList.contains('open')) openSettingsModal();
      }
    }, 8000);
  });

  document.getElementById('btn-edit-team')!.addEventListener('click', () => void editTeam(0));
  document.getElementById('btn-edit-host')!.addEventListener('click', () => void editTeam(1));
  const urlInput = document.getElementById('set-workbench-url') as HTMLInputElement;
  document.getElementById('set-own-url')!.addEventListener('change', (e) => {
    updateTeam({ host: (e.target as HTMLInputElement).checked ? 'custom' : null });
    openSettingsModal();
  });
  // 每次输入都保存：连接状态变化会重画这一页，没保存的字会丢
  urlInput.addEventListener('input', () => updateTeam({ customUrl: urlInput.value }));
  const nameInput = document.getElementById('set-callname') as HTMLInputElement;
  nameInput.addEventListener('input', () => {
    saveCallName(nameInput.value);
    syncTeam();
  });
  bindTools();
  body.querySelectorAll<HTMLButtonElement>('[data-lang]').forEach((b) =>
    b.addEventListener('click', () => {
      if (b.dataset.lang === lang) return;
      saveLang(b.dataset.lang as Lang);
      syncTeam();
      window.setTimeout(() => location.reload(), 150); // 场景里的文字也要换，重新进一次最稳
    })
  );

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
    showToast(t('🧹 已清理', '🧹 Cleared'));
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
  const badge = AGENT_PROFILES[activeDialogue.id];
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
    .map((q) => `<span class="dlg-dot" style="background:${AGENT_PROFILES[q.id].color};">${AGENT_PROFILES[q.id].icon}</span>`)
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
  const statusText = snap ? statusLabel(snap.status) : t('待机中', 'Standing by');
  const updatedText = snap?.updatedAt ? new Date(snap.updatedAt).toLocaleTimeString() : t('本地缓存', 'cached');

  // Refresh latest state on demand when opening peek monitor!
  relay?.requestPatrol();

  title.textContent = t(`🖥️ 偷看 ${profile.displayName} 的电脑屏幕`, `🖥️ ${profile.displayName}'s screen`);
  body.innerHTML = `
    <div class="monitor-frame">
      <div class="mon-top">
        <div class="mon-dots">
          <span style="background:#ff5f56;"></span>
          <span style="background:#ffbd2e;"></span>
          <span style="background:#27c93f;"></span>
        </div>
        <span style="color:${isLive ? '#7ee0a8' : '#f5b971'};font-weight:800;">
          ${isLive ? '● LIVE' : t('○ 演示', '○ Demo')} · ${esc(snap?.project ?? 'agentun')}
        </span>
      </div>
      <div style="color:#7ee0a8;font-weight:700;margin-bottom:4px;">[${esc(statusText)}] ${esc(updatedText)}</div>
      <div style="color:#f5f0e6;white-space:pre-wrap;">${esc(snap?.summary ?? t('还没连接电脑，现在看到的是演示 ✨', 'Not connected yet. This is a demo ✨'))}</div>
      <div style="color:#8da095;font-size:11px;margin-top:8px;">${t('依据', 'From')}：${esc(snap?.evidence ?? t('演示', 'demo'))}</div>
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
  const badge = AGENT_PROFILES[id];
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

  title.innerHTML = `${badge.icon} ${profile.displayName} <span class="mode-badge ${isManual ? 'manual' : 'auto'}">${isManual ? t('手动', 'Manual') : t('自动同步', 'Auto')}</span>`;
  body.innerHTML = `
    <div style="font-size:11px;font-weight:800;color:#7a6656;margin-bottom:6px;">${t('在工位上', 'At the desk')}</div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-bottom:10px;">
      <button class="${cls('typing')}" data-act="typing">${t('⌨️ 干活', '⌨️ Work')}</button>
      <button class="${cls('gaming')}" data-act="gaming">${t('🎮 打游戏', '🎮 Games')}</button>
      <button class="${cls('reading')}" data-act="reading">${t('📖 看书', '📖 Read')}</button>
      <button class="${cls('sleep')}" data-act="sleep">${t('💤 睡觉', '💤 Sleep')}</button>
    </div>

    <div style="font-size:11px;font-weight:800;color:#7a6656;margin-bottom:6px;">${t('起身走走', 'Get up')}</div>
    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:8px;">
      <button class="${cls('to_coffee')}" data-routine="to_coffee">${t('☕ 接咖啡', '☕ Coffee')}</button>
      <button class="${cls('to_bookshelf')}" data-routine="to_bookshelf">${t('📚 拿书', '📚 Books')}</button>
      <button class="${cls('to_sofa')}" data-routine="to_sofa">${t('🛋️ 躺沙发', '🛋️ Sofa')}</button>
      <button class="${cls('to_treadmill')}" data-routine="to_treadmill">${t('🏃 跑步机', '🏃 Run')}</button>
    </div>

    <div style="margin-top:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
      <button class="act-chip primary" data-act="peek">${t('🖥️ 偷看屏幕', '🖥️ Peek')}</button>
      <button class="act-chip primary" data-act="auto">${t('🔄 恢复自动', '🔄 Auto')}</button>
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
        enqueueDialogue(id, t('已恢复自动同步 ✨', 'Back in sync ✨'), 'high');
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

function render(): void {
  appEl.innerHTML = `
    <div class="game-viewport">
      <div class="splash-screen" id="splash">
        <img class="splash-logo" src="./assets/agentun-logo.jpg" alt="agentun" />
        <div class="splash-title">Agentun</div>
        <div class="splash-sub" id="splash-sub">${t('正在推开工作室的门…', 'Opening the studio door…')}</div>
        <div class="splash-bar-wrap"><div class="splash-bar" id="splash-bar"></div></div>
      </div>

      <div id="scene-host" class="scene-canvas-host"></div>

      <!-- Top-Left Settings & Quota Gear Button -->
      <button class="settings-fab" id="btn-settings" title="${t('设置', 'Settings')}" aria-label="${t('设置', 'Settings')}">⚙️</button>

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
        <button class="done-btn" type="button">${t('查看结果', 'See result')} ›</button>
      </div>

      <!-- Boss Megaphone Broadcast Overlay -->
      <div class="megaphone-banner" id="megaphone-banner">
        <div class="mega-ico">📢</div>
        <div class="mega-content">
          <div class="mega-label">${esc(addressed(t('老大语音广播', 'Studio intercom')))}</div>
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

      <div class="demo-bar" id="demo-bar" hidden>
        <span>${t('还没连接电脑，现在看到的是演示', 'Not connected yet. This is a demo')}</span>
        <button id="btn-connect">${t('连接电脑', 'Connect')}</button>
      </div>

      <button class="ask-bar" id="ask-bar" hidden>
        <b>${t('✋ 等你批准', '✋ Needs your approval')}</b><span id="ask-text"></span>
      </button>

      <div class="hud-bottom" style="justify-content: flex-end;">
        <button class="fab-btn" id="btn-remote">
          <span class="ico">⚡</span>
          <span class="lbl" id="btn-remote-label"></span>
        </button>
      </div>

      <!-- Settings & Quota Modal -->
      <div class="drawer-backdrop" id="settings-modal">
        <div class="drawer-sheet">
          <div class="drawer-header">
            <h3>${t('设置', 'Settings')}</h3>
            <button class="close-btn" id="btn-close-settings">✕</button>
          </div>
          <div id="settings-body"></div>
        </div>
      </div>

      <!-- Peek Screen Modal -->
      <div class="drawer-backdrop" id="peek-modal">
        <div class="drawer-sheet">
          <div class="drawer-header">
            <h3 id="peek-title">🖥️</h3>
            <button class="close-btn" id="btn-close-peek">✕</button>
          </div>
          <div id="peek-body"></div>
        </div>
      </div>

      <section class="chat-panel" id="chat-panel" aria-label="${t('主控', 'Control')}" inert></section>
    </div>
  `;

  const peekModal = document.getElementById('peek-modal')!;
  document.getElementById('btn-remote')!.addEventListener('click', () => void openHost());
  document.getElementById('btn-connect')!.addEventListener('click', () => openConnect());
  document.getElementById('ask-bar')!.addEventListener('click', () => {
    const waiting = chat.firstWaiting();
    if (waiting) chat.open(waiting.host, waiting.conversationId);
    refreshHud();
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
    void openHost();
  });
  document.getElementById('btn-close-peek')!.addEventListener('click', () => peekModal.classList.remove('open'));
  peekModal.addEventListener('click', (e) => {
    if (performance.now() - modalOpenedAt < 350) return;
    if (e.target === peekModal) peekModal.classList.remove('open');
  });
}

/** 正开着和她的对话，或者等批准的横幅已经在显示时，不再弹提示条盖住内容 */
function chatting(id: AgentId): boolean {
  const host = id === 'gpt' ? 'codex' : id === 'claude' ? 'claude-code' : null;
  return host !== null && ((chat.isOpen() && hostOf(team) === host) || chat.firstWaiting()?.host === host);
}

function openConnect(): void {
  openSettingsModal();
  // 不用 scrollIntoView：它会连外层画面一起顶上去
  const box = document.querySelector<HTMLElement>('.settings-scroll');
  const card = document.querySelector<HTMLElement>('.vpn-card');
  if (box && card) box.scrollTop += card.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
}

async function bootstrap(): Promise<void> {
  // 第一次打开先设置。放在画主界面之前：在这里切换语言，后面的文字才都是对的
  if (loaded.firstRun) {
    appEl.innerHTML = '<div class="game-viewport"></div>';
    const picked = await runSetup(appEl.querySelector<HTMLElement>('.game-viewport')!, team, { step: 0, firstRun: true });
    // “先逛逛”不算选过，下次打开还会再问
    if (picked?.skipped) team = { ...team, members: picked.members };
    else if (picked) updateTeam({ members: picked.members, host: picked.host });
  }
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  render();
  chat = new ChatPanel(document.getElementById('chat-panel')!, {
    send: (msg) => relay?.send(msg) ?? false,
    online: () => isRelayOnline,
    available: (h) => latestState?.captains?.[h]?.available ?? null,
    connect: openConnect,
    toast: showToast,
    onSent: (host) => scene.broadcastBossCommand([host === 'codex' ? 'gpt' : 'claude']),
  });
  // 聊天界面开关、批准处理完，工作室里的提醒跟着变
  new MutationObserver(refreshHud).observe(document.getElementById('chat-panel')!, { attributes: true, attributeFilter: ['class'] });
  refreshHud();
  const bar = document.getElementById('splash-bar');
  const sub = document.getElementById('splash-sub');
  const splash = document.getElementById('splash');
  const startedAt = performance.now();

  if (bar) bar.style.width = '20%';
  if (sub) sub.textContent = t('正在布置阳光工作室…', 'Letting the sunshine in…');
  try {
    scene = new OfficeScene(document.getElementById('scene-host')!, {
      onPeekMonitor: (id) => openPeekModal(id),
      onInteractSister: (id) => openInteractModal(id),
      onDialogue: (id, text, priority) => enqueueDialogue(id, text, priority),
    });
    if (bar) bar.style.width = '55%';
    await scene.init(team.members);
    if (bar) bar.style.width = '92%';
    if (sub) sub.textContent = t('正在唤醒伙伴和橘猫…', 'Waking everyone up, the cat too…');
    // Wait 2 animation frames so PixiJS finishes first GPU paint before fading splash out!
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    if (bar) bar.style.width = '100%';
    if (sub) sub.textContent = addressed(t('欢迎回来，老大 ✨', 'Welcome back, boss ✨'));
  } catch (err) {
    if (sub) sub.textContent = t('部分画面没加载出来，先进去看看…', 'Some art did not load, going in anyway…');
    showToast(t('⚠️ 部分画面没加载出来', '⚠️ Some art did not load'));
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
      scene.setDemo(!state.desktopOnline);
      team.members.forEach((id) => {
        const nextSnap = state.agents[id];
        if (!nextSnap || nextSnap.status === 'unknown') return;
        const prevStatus = prev?.agents?.[id]?.status;
        const pName = AGENT_PROFILES[id].displayName;
        if (prevStatus === 'quota_exhausted' && nextSnap.status !== 'quota_exhausted') {
          if (notifyPrefs.onQuotaRecovery) {
            showToast(t(`⚡ ${pName} 额度已恢复，可以继续干活啦 ✨`, `⚡ ${pName} has quota again ✨`));
            sendSystemNotification(t(`⚡ ${pName} 额度已恢复`, `⚡ ${pName} has quota again`), t('可以继续干活啦 ✨', 'Ready to work ✨'));
            enqueueDialogue(id, addressed(t('老大！我的额度恢复啦，随时可以开工 ✨', 'Boss! My quota is back, ready when you are ✨'), id), 'high');
            try {
              navigator.vibrate?.(45);
            } catch {
              // ignore
            }
          }
        } else if (prevStatus && prevStatus !== 'quota_exhausted' && nextSnap.status === 'quota_exhausted') {
          if (notifyPrefs.onQuota) {
            showToast(t(`🔴 ${pName} 额度已用完`, `🔴 ${pName} is out of quota`));
            sendSystemNotification(
              t(`🔴 ${pName} 额度已用完`, `🔴 ${pName} is out of quota`),
              blockedUntil(nextSnap.quota) ? t(`预计 ${blockedUntil(nextSnap.quota)} 恢复`, `Back ${blockedUntil(nextSnap.quota)}`) : t('等待重置', 'Waiting for reset')
            );
          }
        } else if (prevStatus && prevStatus !== 'waiting_approval' && nextSnap.status === 'waiting_approval') {
          if (notifyPrefs.onApproval && !chatting(id)) {
            showToast(t(`✋ ${pName} 正在等你批准`, `✋ ${pName} needs your approval`));
            sendSystemNotification(t(`✋ ${pName} 正在等你批准`, `✋ ${pName} needs your approval`), nextSnap.summary || t('打开主控看看', 'Open the control to check'));
          }
        }
        if (prevStatus && prevStatus !== 'working' && nextSnap.status === 'working') {
          newlyWorking.push(id);
        } else if (prevStatus === 'working' && nextSnap.status === 'done') {
          scene.celebrateTaskDone(id);
          // 主控里的那位干完才弹大横幅，其他人只在画面里庆祝
          if (toolOf(team, id) === hostOf(team) && !chatting(id)) showDoneBanner(id, nextSnap.summary);
        } else {
          scene.setAgentState(id, mapStatusToAnim(nextSnap.status), true);
        }
      });
      if (newlyWorking.length > 0) {
        scene.broadcastBossCommand(newlyWorking);
      }
    },
    (msg, agentId, kind) => {
      if (kind === 'quota_reset') {
        if (!notifyPrefs.onQuotaRecovery) return;
        if (agentId && team.members.includes(agentId)) {
          enqueueDialogue(agentId, addressed(t('老大快看，我的额度提前重置了！白捡的，快来派活 🎁', 'Boss, look! My quota was reset early. Free work time 🎁'), agentId), 'high');
          return; // 她自己说就够了，不再叠一条提示
        }
      }
      if (!agentId || !chatting(agentId)) showToast(msg);
    },
    (connState) => {
      const wasOnline = isRelayOnline;
      isRelayOnline = connState === 'online';
      if (isRelayOnline !== wasOnline) {
        scene.setDemo(!isRelayOnline);
        if (isRelayOnline) syncTeam();
        const host = hostOf(team);
        if (isChatHost(host)) chat.setHost(host);
        refreshHud();
      }
      if (isRelayOnline) {
        isConnecting = false;
        isAuthExpired = false;
        if (connectTimeoutTimer) {
          window.clearTimeout(connectTimeoutTimer);
          connectTimeoutTimer = null;
        }
        if (!wasOnline) showToast(t('🟢 连上电脑了！', '🟢 Connected!'));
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
    {
      onList: (host, items, projects) => chat.onList(host, items, projects),
      onUpdate: (view) => {
        chat.onUpdate(view);
        refreshHud();
      },
      onError: (requestId, message) => chat.onError(requestId, message),
    }
  );

  try {
    const cached = localStorage.getItem(STATE_CACHE_KEY);
    if (cached) {
      latestState = JSON.parse(cached) as MonitorState;
      applySnapshots();
    }
  } catch {
    // ignore
  }

  try {
    void CapApp.addListener('backButton', () => {
      // 设置团队的界面自己处理返回
      if (!document.dispatchEvent(new Event('agentun-back', { cancelable: true }))) return;
      const settingsM = document.getElementById('settings-modal');
      const peek = document.getElementById('peek-modal');
      if (settingsM?.classList.contains('open')) {
        settingsM.classList.remove('open');
      } else if (peek?.classList.contains('open')) {
        peek.classList.remove('open');
      } else if (chat.isOpen()) {
        chat.back();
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
      showToast(`${notif.title ?? t('工作室提醒', 'Studio')} ${notif.body ?? ''}`.trim());
    }).catch(() => {});
  } catch {
    // Web browser environment
  }
}

bootstrap();
