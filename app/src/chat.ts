import { hostLabel, HOSTS, type HostId } from './team';
import { lang, t } from './i18n';

export type ChatHost = 'claude-code' | 'codex';
export const isChatHost = (h: HostId): h is ChatHost => HOSTS[h].mode === 'chat';

export interface ChatMessage {
  role: 'user' | 'assistant' | 'tool';
  text: string;
  timestamp?: string;
}
export interface Approval {
  id: string;
  tool: string;
  detail: string;
  cwd: string;
  expiresAt: string;
}
export interface Conversation {
  id: string;
  title: string;
  project: string;
  cwd: string;
  updatedAt: string | null;
  running: boolean;
}
export interface Project {
  cwd: string;
  name: string;
}
export interface ChatView {
  host: ChatHost;
  conversationId: string;
  requestId: string | null;
  messages: ChatMessage[];
  live: ChatMessage[];
  running: boolean;
  approvals: Approval[];
  error: string | null;
}

export interface ChatDeps {
  send: (msg: Record<string, unknown>) => boolean;
  online: () => boolean;
  /** 电脑上有没有装；null 表示电脑端版本太旧，不支持 */
  available: (h: ChatHost) => boolean | null;
  connect: () => void;
  toast: (msg: string) => void;
  onSent: (host: ChatHost, text: string) => void;
}

const esc = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function renderMarkdown(raw: string): string {
  // 先把代码块拿出来，免得里面的符号被当成格式
  const blocks: string[] = [];
  const text = esc(raw).replace(/```[^\n`]*\n?([\s\S]*?)(?:```|$)/g, (_m, code: string) => `\u0000${blocks.push(`<pre><code>${code.replace(/\n$/, '')}</code></pre>`) - 1}\u0000`);
  return text
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/^#{1,6} (.+)$/gm, '<strong class="chat-h">$1</strong>')
    .replace(/^\s*[-*] (.+)$/gm, '<span class="chat-li">$1</span>')
    .replace(/\n{2,}/g, '<br><br>')
    .replace(/\n/g, '<br>')
    .replace(/(<\/span>)<br>/g, '$1')
    .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => blocks[Number(i)]);
}

function ago(iso: string | null): string {
  const min = iso ? Math.floor((Date.now() - Date.parse(iso)) / 60_000) : NaN;
  if (!Number.isFinite(min)) return '';
  if (min < 1) return t('刚刚', 'now');
  if (min < 60) return t(`${min} 分钟前`, `${min} min ago`);
  if (min < 1440) return t(`${Math.floor(min / 60)} 小时前`, `${Math.floor(min / 60)} h ago`);
  return new Date(iso!).toLocaleDateString(lang === 'en' ? 'en-GB' : 'zh-CN', { month: 'short', day: 'numeric' });
}

/** 把工具名说成人话；不认识的原样显示 */
function toolName(name: string): string {
  if (/^(Bash|PowerShell)$/.test(name)) return t('运行命令', 'Run a command');
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name)) return t('修改文件', 'Change a file');
  if (/^Web/.test(name)) return t('上网查资料', 'Look something up online');
  return name;
}
function toolLine(text: string): string {
  const [name, ...rest] = text.split('\n')[0].split(' · ');
  return rest.length ? `${toolName(name)} · ${rest.join(' · ')}` : text;
}

const uuid = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

/** 主控对话：列表 → 对话。电脑发来的是完整的当前状态，这里只负责显示。 */
export class ChatPanel {
  private el: HTMLElement;
  private deps: ChatDeps;
  private host: ChatHost = 'claude-code';
  private screen: 'list' | 'chat' = 'list';
  private conversations: Partial<Record<ChatHost, Conversation[]>> = {};
  private projects: Partial<Record<ChatHost, Project[]>> = {};
  private chat: ChatView | null = null;
  private title = '';
  private cwd = '';
  /** 已发出、电脑还没确认的那句话 */
  private pending: { requestId: string; text: string } | null = null;
  private pendingTimer = 0;
  private answered = new Set<string>();
  /** 有人等批准但没开着对话时，用来在工作室里提醒 */
  private waiting = new Map<string, ChatView>();
  private sig = '';

  constructor(el: HTMLElement, deps: ChatDeps) {
    this.el = el;
    this.deps = deps;
    el.addEventListener('click', (e) => this.click(e));
  }

  isOpen(): boolean {
    return this.el.classList.contains('open');
  }

  open(host: ChatHost, conversationId = ''): void {
    this.host = host;
    this.el.classList.add('open');
    this.el.inert = false;
    if (conversationId) this.openChat(conversationId);
    else this.showList();
  }

  close(): void {
    this.el.classList.remove('open');
    this.el.inert = true;
  }

  /** 返回键：对话 → 列表 → 关闭 */
  back(): void {
    if (this.screen === 'chat') this.showList();
    else this.close();
  }

  /** 连上或断开时刷新；重连后要重新问一遍，断线期间的变化不会补发 */
  refresh(): void {
    if (this.deps.online()) {
      this.deps.send({ type: 'chat_list', host: this.host, requestId: uuid() });
      if (this.chat?.conversationId) this.request(this.chat.conversationId);
    }
    if (this.isOpen() && this.screen === 'list') this.renderList();
    if (this.isOpen() && this.screen === 'chat') this.renderChat();
  }

  setHost(host: ChatHost): void {
    this.host = host;
    this.refresh();
  }

  firstWaiting(): ChatView | null {
    return this.waiting.values().next().value ?? null;
  }

  // ---------- 电脑发来的消息 ----------

  onList(host: ChatHost, items: Conversation[], projects: Project[]): void {
    this.projects[host] = projects;
    this.conversations[host] = items;
    // 重连后把正在进行的对话也要回来，等批准的才不会漏掉
    for (const c of items) if (c.running) this.deps.send({ type: 'chat_open', host, conversationId: c.id, requestId: uuid() });
    if (this.isOpen() && this.screen === 'list' && host === this.host) this.renderList();
  }

  onUpdate(view: ChatView): void {
    const key = `${view.host}:${view.conversationId}`;
    const open = view.approvals.filter((a) => !this.answered.has(a.id));
    if (open.length) this.waiting.set(key, { ...view, approvals: open });
    else this.waiting.delete(key);
    const list = this.conversations[view.host]?.find((c) => c.id === view.conversationId);
    if (list) list.running = view.running;

    const mine = this.pending !== null && view.requestId === this.pending.requestId;
    const same = this.chat?.conversationId === view.conversationId && this.chat.host === view.host;
    if (!mine && !same) return;
    if (mine) this.settle();
    this.chat = view;
    if (this.isOpen() && this.screen === 'chat') this.renderChat();
  }

  onError(requestId: string | null, message: string): void {
    if (this.pending && requestId === this.pending.requestId) {
      const { text } = this.pending;
      this.settle();
      const box = this.el.querySelector<HTMLTextAreaElement>('textarea');
      if (box && !box.value) {
        box.value = text; // 没发出去的话还给用户，不用重打
        this.resize(box);
      }
      if (this.screen === 'chat') this.renderChat(message);
      return;
    }
    this.deps.toast(message);
  }

  private settle(): void {
    window.clearTimeout(this.pendingTimer);
    this.pending = null;
  }

  // ---------- 操作 ----------

  private request(id: string): void {
    this.deps.send({ type: 'chat_open', host: this.host, conversationId: id, requestId: uuid() });
  }

  private showList(): void {
    this.screen = 'list';
    this.settle();
    this.chat = null;
    if (this.deps.online()) this.deps.send({ type: 'chat_list', host: this.host, requestId: uuid() });
    this.renderList();
  }

  private openChat(id: string): void {
    const conv = this.conversations[this.host]?.find((c) => c.id === id);
    this.settle();
    this.title = conv?.title ?? hostLabel(this.host);
    this.cwd = conv?.cwd ?? '';
    this.chat = { host: this.host, conversationId: id, requestId: null, messages: [], live: [], running: conv?.running ?? false, approvals: [], error: null };
    this.request(id);
    this.buildChat();
  }

  private newChat(cwd: string): void {
    this.settle();
    this.title = t('新对话', 'New chat');
    this.cwd = cwd;
    this.chat = null;
    this.buildChat();
    this.el.querySelector('textarea')?.focus();
  }

  private submit(): void {
    const box = this.el.querySelector<HTMLTextAreaElement>('textarea');
    const text = box?.value.trim() ?? '';
    if (!box || !text || this.pending || this.chat?.running) return;
    const requestId = uuid();
    const ok = this.deps.send({ type: 'chat_send', host: this.host, conversationId: this.chat?.conversationId ?? '', cwd: this.cwd, text, requestId });
    if (!ok) return this.deps.toast(t('还没连上电脑，这句没发出去', 'Not connected yet, so this was not sent'));
    this.pending = { requestId, text };
    this.pendingTimer = window.setTimeout(() => this.onError(requestId, t('电脑没有回应，看看电脑端还开着吗', 'No answer. Is the desktop app still running?')), 45_000);
    box.value = '';
    this.resize(box);
    this.renderChat();
    this.deps.onSent(this.host, text);
  }

  private click(e: Event): void {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-chat]');
    if (!b) return;
    const act = b.dataset.chat!;
    if (act === 'close') this.close();
    else if (act === 'back') this.showList();
    else if (act === 'connect') {
      this.close();
      this.deps.connect();
    } else if (act === 'open') this.openChat(b.dataset.id!);
    else if (act === 'new') this.newChat(b.dataset.cwd ?? '');
    else if (act === 'send') this.submit();
    else if (act === 'stop' && this.chat) this.deps.send({ type: 'chat_stop', host: this.host, conversationId: this.chat.conversationId });
    else if (act === 'copy') {
      const text = this.all()[Number(b.dataset.i)]?.text ?? '';
      void navigator.clipboard?.writeText(text).then(() => this.deps.toast(t('已复制', 'Copied')));
    } else if (act === 'allow' || act === 'deny') this.answer(b.dataset.id!, act === 'allow');
  }

  private answer(id: string, allow: boolean): void {
    if (this.answered.has(id)) return;
    if (!this.deps.send({ type: 'chat_approve', approvalId: id, allow, requestId: uuid() })) {
      return this.deps.toast(t('还没连上电脑，先别走开', 'Not connected. Try again in a moment'));
    }
    this.answered.add(id);
    for (const [key, v] of this.waiting) {
      v.approvals = v.approvals.filter((a) => a.id !== id);
      if (!v.approvals.length) this.waiting.delete(key);
    }
    this.renderChat();
  }

  // ---------- 显示 ----------

  private bar(title: string, back: boolean): string {
    return `<header class="chat-bar">
      ${back ? `<button class="chat-icon" data-chat="back" aria-label="${t('返回', 'Back')}">←</button>` : ''}
      <h3>${esc(title)}</h3>
      <button class="chat-icon" data-chat="close" aria-label="${t('回到工作室', 'Back to the studio')}">✕</button>
    </header>`;
  }

  /** 还不能聊天时说明原因和下一步 */
  private blocker(): string {
    const label = hostLabel(this.host);
    if (!this.deps.online()) {
      return `<div class="chat-empty"><p>${t(`连接电脑后，就能在这里给 ${label} 派活。`, `Connect your computer to give ${label} tasks from here.`)}</p>
        <button class="setup-go" data-chat="connect">${t('连接电脑', 'Connect computer')}</button></div>`;
    }
    const has = this.deps.available(this.host);
    if (has === null) return `<div class="chat-empty"><p>${t('电脑端是旧版本，更新后才能在手机上聊天。', 'Update the desktop app on your computer to chat from the phone.')}</p></div>`;
    if (!has) return `<div class="chat-empty"><p>${t(`电脑上没找到 ${label}。装好并登录后再来。`, `${label} was not found on your computer. Install it and sign in first.`)}</p></div>`;
    return '';
  }

  private renderList(): void {
    const items = this.conversations[this.host];
    const blocked = this.blocker();
    const projects = this.projects[this.host] ?? [];
    this.el.innerHTML = `${this.bar(hostLabel(this.host), false)}
      <div class="chat-scroll">${
        blocked ||
        (!items
          ? `<div class="chat-empty"><p>${t('正在读取电脑上的对话…', 'Loading chats from your computer…')}</p></div>`
          : !items.length && !projects.length
            ? `<div class="chat-empty"><p>${t(`先在电脑上用 ${hostLabel(this.host)} 打开一个项目，之后就能从手机接着聊。`, `Open a project in ${hostLabel(this.host)} on your computer once, then continue from here.`)}</p></div>`
            : `<h4>${t('在哪个项目里开始新对话', 'Start a new chat in')}</h4>
               <div class="chat-projects">${projects.map(({ cwd, name }) => `<button data-chat="new" data-cwd="${esc(cwd)}">＋ ${esc(name)}</button>`).join('')}</div>
               ${items.length ? `<h4>${t('接着聊', 'Continue')}</h4>` : ''}
               <div class="chat-list">${items
                 .map(
                   (c) => `<button data-chat="open" data-id="${esc(c.id)}"><b>${esc(c.title)}</b>
                     <span>${esc(c.project)} · ${c.running ? `<i>${t('进行中', 'Running')}</i>` : ago(c.updatedAt)}</span></button>`
                 )
                 .join('')}</div>`)
      }</div>`;
  }

  private buildChat(): void {
    this.screen = 'chat';
    this.sig = '';
    this.el.innerHTML = `${this.bar(this.title, true)}
      <div class="chat-scroll" id="chat-log" aria-live="polite"></div>
      <div class="chat-box"><textarea rows="1" aria-label="${t('消息', 'Message')}" placeholder="${t('说说要做什么…', 'What should I do?')}"></textarea><button id="chat-go"></button></div>`;
    const box = this.el.querySelector('textarea')!;
    box.addEventListener('input', () => this.resize(box));
    this.renderChat();
  }

  private resize(box: HTMLTextAreaElement): void {
    box.style.height = 'auto';
    box.style.height = `${Math.min(box.scrollHeight, 130)}px`;
  }

  private all(): ChatMessage[] {
    return [...(this.chat?.messages ?? []), ...(this.chat?.live ?? [])];
  }

  /** 只更新消息区，不动输入框，免得打字时键盘被收起 */
  private renderChat(sendError = ''): void {
    const log = this.el.querySelector<HTMLElement>('#chat-log');
    const go = this.el.querySelector<HTMLButtonElement>('#chat-go');
    if (!log || !go) return;
    const running = Boolean(this.chat?.running || this.pending);
    go.dataset.chat = this.chat?.running ? 'stop' : 'send';
    go.textContent = this.chat?.running ? '■' : '↑';
    go.setAttribute('aria-label', this.chat?.running ? t('停止', 'Stop') : t('发送', 'Send'));
    go.disabled = Boolean(this.pending);

    const approvals = (this.chat?.approvals ?? []).filter((a) => !this.answered.has(a.id));
    const error = sendError || this.chat?.error || '';
    const sig = JSON.stringify([this.chat?.conversationId, this.all().length, this.chat?.live, running, approvals.map((a) => a.id), error, this.pending, this.deps.online()]);
    if (sig === this.sig) return;
    const atBottom = this.sig === '' || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    this.sig = sig;

    const parts: string[] = [];
    let tools: string[] = [];
    const flush = () => {
      if (!tools.length) return;
      const last = tools[tools.length - 1];
      parts.push(
        tools.length === 1
          ? `<div class="chat-tool">${esc(toolLine(last))}</div>`
          : `<details class="chat-tool"><summary>${t(`做了 ${tools.length} 步`, `${tools.length} steps`)}</summary>${tools.map((x) => `<div>${esc(toolLine(x))}</div>`).join('')}</details>`
      );
      tools = [];
    };
    this.all().forEach((m, i) => {
      if (m.role === 'tool') return void tools.push(m.text);
      flush();
      parts.push(
        m.role === 'user'
          ? `<div class="chat-me">${esc(m.text)}</div>`
          : `<div class="chat-ai">${renderMarkdown(m.text)}<button data-chat="copy" data-i="${i}">${t('复制', 'Copy')}</button></div>`
      );
    });
    flush();
    if (this.pending) parts.push(`<div class="chat-me">${esc(this.pending.text)}</div>`);
    for (const a of approvals) {
      parts.push(`<div class="chat-ask"><b>${t('要你批准', 'Needs your approval')} · ${esc(toolName(a.tool))}</b>
        <pre>${esc(a.detail)}</pre>
        ${a.detail.length >= 2000 ? `<small>${t('内容太长，只显示了开头。拿不准就拒绝，回电脑上看全文。', 'Too long to show in full. If unsure, decline and check on your computer.')}</small>` : ''}
        <small>${t('在', 'in')} ${esc(a.cwd)}</small>
        <div><button class="setup-ghost" data-chat="deny" data-id="${esc(a.id)}">${t('拒绝', 'Decline')}</button>
        <button class="setup-go" data-chat="allow" data-id="${esc(a.id)}">${t('同意这一次', 'Allow once')}</button></div></div>`);
    }
    if (running && !approvals.length) parts.push(`<div class="chat-busy">${t('正在干活…', 'Working…')}</div>`);
    if (error) parts.push(`<div class="chat-error">${esc(error)}</div>`);
    if (!parts.length) parts.push(this.blocker() || `<div class="chat-empty"><p>${this.chat ? t('正在读取…', 'Loading…') : t('直接说要做什么。它改文件、跑命令前，都会先来问你。', 'Say what you need. It asks you before changing files or running commands.')}</p></div>`);
    log.innerHTML = parts.join('');
    if (atBottom || approvals.length) log.scrollTop = log.scrollHeight;
  }
}
