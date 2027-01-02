import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseStructuredEvents, readTailLines } from './logScanner.ts';
import { t } from './lang.ts';

// 手机上的“主控”：在电脑本地启动官方命令行，用它自己的登录，不读取、不转发任何凭据。
// 改文件、跑命令一律先问手机；没人回应就拒绝。

export type CaptainHost = 'claude-code' | 'codex';
export const CAPTAIN_HOSTS: CaptainHost[] = ['claude-code', 'codex'];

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

export interface ChatView {
  host: CaptainHost;
  conversationId: string;
  requestId: string | null;
  messages: ChatMessage[];
  live: ChatMessage[];
  running: boolean;
  approvals: Approval[];
  error: string | null;
}

export const APPROVAL_TIMEOUT_MS = 10 * 60_000;
const MAX_TEXT = 6000;
const MAX_LIVE = 80;
const MAX_HISTORY = 40;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const clip = (s: string, n = MAX_TEXT) => (s.length > n ? `${s.slice(0, n)}…` : s);
const baseName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** 守护进程自己的密钥不交给 AI 的子进程 */
const PRIVATE_ENV = [
  'RELAY_WS_URL',
  'AGENT_TOKEN',
  'MOBILE_TOKEN',
  'DEEPSEEK_API_KEY',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_LS_ADDRESS',
];
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const key of Object.keys(out)) if (PRIVATE_ENV.includes(key.toUpperCase())) delete out[key];
  return out;
}

/** 把工具调用写成一眼能看懂的几行字，批准卡片和聊天记录共用。 */
export function describeTool(name: string, input: unknown): string {
  const o = isObj(input) ? input : {};
  const text = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : '');
  if (text('command')) return clip(text('command'), 2000);
  const file = text('file_path') || text('notebook_path') || text('path');
  if (file) {
    const body = text('new_string') || text('content') || text('new_source');
    return clip(body ? `${file}\n${body}` : file, 2000);
  }
  for (const k of ['url', 'query', 'pattern', 'description', 'prompt']) if (text(k)) return clip(text(k), 800);
  const json = JSON.stringify(input ?? {});
  return json === '{}' ? name : clip(json, 800);
}

/** 正在进行或刚结束的一轮对话 */
class Live {
  readonly host: CaptainHost;
  id: string;
  requestId: string | null;
  cwd: string;
  history: ChatMessage[];
  live: ChatMessage[] = [];
  running = true;
  error: string | null = null;
  approvals = new Map<string, { info: Approval; timer: NodeJS.Timeout; resolve: (allow: boolean, timedOut: boolean) => void }>();
  private notify: (l: Live) => void;

  constructor(host: CaptainHost, id: string, requestId: string | null, cwd: string, history: ChatMessage[], notify: (l: Live) => void) {
    this.host = host;
    this.id = id;
    this.requestId = requestId;
    this.cwd = cwd;
    this.history = history;
    this.notify = notify;
  }

  add(role: ChatMessage['role'], text: string): void {
    if (!text.trim()) return;
    this.live.push({ role, text: clip(text), timestamp: new Date().toISOString() });
    if (this.live.length > MAX_LIVE) this.live.splice(1, 1); // 保留第一条：用户这一轮的原话
    this.changed();
  }

  changed(): void {
    this.notify(this);
  }

  ask(tool: string, detail: string, timeoutMs = APPROVAL_TIMEOUT_MS): Promise<{ allow: boolean; timedOut: boolean }> {
    return new Promise((done) => {
      const id = randomUUID();
      const resolve = (allow: boolean, timedOut: boolean) => {
        const entry = this.approvals.get(id);
        if (!entry) return;
        clearTimeout(entry.timer);
        this.approvals.delete(id);
        this.changed();
        done({ allow, timedOut });
      };
      const timer = setTimeout(() => resolve(false, true), timeoutMs);
      timer.unref();
      this.approvals.set(id, {
        info: { id, tool, detail, cwd: this.cwd, expiresAt: new Date(Date.now() + timeoutMs).toISOString() },
        timer,
        resolve,
      });
      this.changed();
    });
  }

  finish(error: string | null = null): void {
    if (!this.running) return;
    this.running = false;
    this.error = error;
    for (const a of [...this.approvals.values()]) a.resolve(false, false);
    this.changed();
  }

  view(): ChatView {
    return {
      host: this.host,
      conversationId: this.id,
      requestId: this.requestId,
      messages: this.history,
      live: this.live,
      running: this.running,
      approvals: [...this.approvals.values()].map((a) => a.info),
      error: this.error,
    };
  }
}

// ---------- Claude Code ----------

interface ClaudeFile {
  id: string;
  file: string;
  mtimeMs: number;
}

function claudeFiles(root: string): ClaudeFile[] {
  const out: ClaudeFile[] = [];
  let projects: fs.Dirent[] = [];
  try {
    projects = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const p of projects) {
    if (!p.isDirectory()) continue;
    try {
      for (const name of fs.readdirSync(path.join(root, p.name))) {
        // agent-*.jsonl 是子任务，不是用户的对话
        if (!name.endsWith('.jsonl') || name.startsWith('agent-')) continue;
        const file = path.join(root, p.name, name);
        out.push({ id: name.slice(0, -6), file, mtimeMs: fs.statSync(file).mtimeMs });
      }
    } catch {
      // 目录刚被移走
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

const cleanUser = (s: string) =>
  s
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/^\[Request interrupted by user[^\]]*\]$/gm, '')
    .replace(/<(local-command-[a-z]+|command-[a-z]+)>[\s\S]*?<\/\1>/g, '')
    .trim();

export function parseClaudeTranscript(events: Obj[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const ev of events) {
    if (ev.isMeta || ev.isSidechain || (ev.type !== 'user' && ev.type !== 'assistant') || !isObj(ev.message)) continue;
    const timestamp = typeof ev.timestamp === 'string' ? ev.timestamp : undefined;
    const content = ev.message.content;
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content.filter(isObj) : [];
    for (const part of parts) {
      if (part.type === 'text') {
        const text = ev.type === 'user' ? cleanUser(String(part.text ?? '')) : String(part.text ?? '').trim();
        if (text) out.push({ role: ev.type, text: clip(text), timestamp });
      } else if (part.type === 'tool_use') {
        out.push({ role: 'tool', text: `${String(part.name)} · ${clip(describeTool(String(part.name), part.input), 300)}`, timestamp });
      }
    }
  }
  return out;
}

function readHead(file: string, bytes = 96 * 1024): Obj[] {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(bytes);
      const n = fs.readSync(fd, buf, 0, bytes, 0);
      const lines = buf.subarray(0, n).toString('utf8').split('\n');
      if (n === bytes) lines.pop();
      return parseStructuredEvents(lines);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}

export interface CaptainOptions {
  claudeBin: string;
  claudeDir: string;
  codexJs: string;
  /** 告诉主控可以把活派给谁 */
  helpers?: () => string;
  env?: NodeJS.ProcessEnv;
  approvalTimeoutMs?: number;
}

/** 正常退出要给命令行留时间写完会话记录 */
function killLater(child: ChildProcessWithoutNullStreams, ms = 4000): void {
  setTimeout(() => child.exitCode === null && child.kill(), ms).unref();
}

class ClaudeDriver {
  private opts: CaptainOptions;
  private children = new Map<Live, ChildProcessWithoutNullStreams>();
  private meta = new Map<string, { mtimeMs: number; title: string; cwd: string }>();

  constructor(opts: CaptainOptions) {
    this.opts = opts;
  }

  available(): boolean {
    return fs.existsSync(this.opts.claudeBin);
  }

  private info(f: ClaudeFile): { title: string; cwd: string } {
    const hit = this.meta.get(f.file);
    if (hit && hit.mtimeMs === f.mtimeMs) return hit;
    const head = readHead(f.file);
    const tail = parseStructuredEvents(readTailLines(f.file));
    const named = [...tail].reverse().find((e) => typeof e.customTitle === 'string' || typeof e.aiTitle === 'string');
    const first = parseClaudeTranscript(head).find((m) => m.role === 'user')?.text ?? '';
    const cwd = String([...tail].reverse().find((e) => typeof e.cwd === 'string')?.cwd ?? head.find((e) => typeof e.cwd === 'string')?.cwd ?? '');
    const info = { mtimeMs: f.mtimeMs, title: clip(String(named?.customTitle ?? named?.aiTitle ?? first).replace(/\s+/g, ' '), 60), cwd };
    this.meta.set(f.file, info);
    return info;
  }

  async list(limit: number): Promise<Conversation[]> {
    const out: Conversation[] = [];
    for (const f of claudeFiles(this.opts.claudeDir).slice(0, limit * 2)) {
      const { title, cwd } = this.info(f);
      if (!title || !cwd) continue;
      out.push({ id: f.id, title, project: baseName(cwd), cwd, updatedAt: new Date(f.mtimeMs).toISOString(), running: false });
      if (out.length >= limit) break;
    }
    return out;
  }

  async transcript(id: string): Promise<ChatMessage[]> {
    const f = claudeFiles(this.opts.claudeDir).find((x) => x.id === id);
    return f ? parseClaudeTranscript(parseStructuredEvents(readTailLines(f.file, 1024 * 1024))).slice(-MAX_HISTORY) : [];
  }

  async start(live: Live, text: string): Promise<void> {
    const args = [
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-prompt-tool',
      'stdio',
      // 固定用默认模式：不继承用户在电脑上设的“全部放行”
      '--permission-mode',
      'default',
      // 手机上没有选项卡片，让它直接用文字问
      '--disallowedTools',
      'AskUserQuestion',
    ];
    const helpers = this.opts.helpers?.();
    if (helpers) args.push('--append-system-prompt', helpers);
    if (live.id) args.push('--resume', live.id);

    const child = spawn(this.opts.claudeBin, args, { cwd: live.cwd, env: this.opts.env ?? childEnv(), windowsHide: true, stdio: 'pipe' });
    this.children.set(live, child);
    const send = (o: Obj) => child.stdin.writable && child.stdin.write(`${JSON.stringify(o)}\n`);
    let stderr = '';
    child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-600)));
    child.stdin.on('error', () => {});
    child.on('error', (err) => live.finish(err.message));
    child.on('exit', (code) => {
      this.children.delete(live);
      live.finish(live.running ? stderr.trim() || t(`Claude Code 意外退出（${code}）`, `Claude Code exited unexpectedly (${code})`) : null);
    });

    await new Promise<void>((ready, fail) => {
      child.once('error', fail);
      child.once('exit', () => fail(new Error(stderr.trim() || t('Claude Code 没能启动', 'Claude Code could not start'))));
      onLines(child, (msg) => {
        if (typeof msg.session_id === 'string' && !msg.parent_tool_use_id && !live.id) live.id = msg.session_id;
        if (msg.type === 'system' && msg.subtype === 'init') ready();
        else if (msg.type === 'assistant' && !msg.parent_tool_use_id) {
          for (const m of parseClaudeTranscript([msg])) live.add(m.role, m.text);
        } else if (msg.type === 'control_request' && isObj(msg.request)) {
          void this.control(live, msg, send);
        } else if (msg.type === 'control_cancel_request') {
          live.approvals.get(String(msg.request_id))?.resolve(false, false);
        } else if (msg.type === 'result') {
          ready();
          const failed = msg.is_error === true || (msg.subtype !== 'success' && msg.subtype !== undefined);
          live.finish(failed && !this.stopping.has(live) ? clip(String(msg.result ?? msg.subtype), 400) : null);
          child.stdin.end();
          killLater(child);
        }
      });
      send({ type: 'user', message: { role: 'user', content: text } });
    });
  }

  private async control(live: Live, msg: Obj, send: (o: Obj) => unknown): Promise<void> {
    const req = msg.request as Obj;
    const answer = (response: Obj) =>
      send({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response } });
    if (req.subtype !== 'can_use_tool') {
      send({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'unsupported' } });
      return;
    }
    const name = String(req.tool_name ?? '');
    const { allow, timedOut } = await live.ask(name, describeTool(name, req.input), this.opts.approvalTimeoutMs);
    if (allow) answer({ behavior: 'allow', updatedInput: req.input });
    else answer({ behavior: 'deny', message: timedOut ? 'The user did not respond on their phone in time.' : 'The user declined this on their phone.' });
  }

  private stopping = new WeakSet<Live>();
  stop(live: Live): void {
    const child = this.children.get(live);
    if (!child) return live.finish();
    this.stopping.add(live);
    child.stdin.write(`${JSON.stringify({ type: 'control_request', request_id: randomUUID(), request: { subtype: 'interrupt' } })}\n`);
    killLater(child, 5000);
    setTimeout(() => live.finish(), 5200).unref();
  }

  dispose(): void {
    for (const child of this.children.values()) child.kill();
  }
}

function onLines(child: ChildProcessWithoutNullStreams, handle: (msg: Obj) => void): void {
  let buffer = '';
  child.stdout.setEncoding('utf8'); // 避免中文在两块数据之间被切断
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      try {
        const msg = JSON.parse(line);
        if (isObj(msg)) handle(msg);
      } catch {
        // 非 JSON 的提示行
      }
    }
  });
}

// ---------- Codex ----------

const CODEX_IDLE_MS = 10 * 60_000;

function codexItem(item: Obj): ChatMessage | null {
  const at = Number(item.startedAtMs ?? NaN);
  const timestamp = Number.isFinite(at) ? new Date(at).toISOString() : undefined;
  if (item.type === 'userMessage' && Array.isArray(item.content)) {
    const text = item.content.filter(isObj).map((c) => (c.type === 'text' ? String(c.text ?? '') : '')).join('\n').trim();
    return text ? { role: 'user', text: clip(text), timestamp } : null;
  }
  if (item.type === 'agentMessage') return { role: 'assistant', text: clip(String(item.text ?? '')), timestamp };
  if (item.type === 'commandExecution') return { role: 'tool', text: `${t('命令', 'Command')} · ${clip(String(item.command ?? ''), 300)}`, timestamp };
  if (item.type === 'fileChange') return { role: 'tool', text: `${t('改文件', 'Edit')} · ${clip(changeList(item.changes), 300)}`, timestamp };
  return null;
}

function changeList(changes: unknown, withDiff = false): string {
  if (!Array.isArray(changes)) return '';
  return changes
    .filter(isObj)
    .map((c) => (withDiff && c.diff ? `${String(c.path)}\n${String(c.diff)}` : String(c.path)))
    .join('\n');
}

class CodexDriver {
  private opts: CaptainOptions;
  private child: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<void> | null = null;
  private nextId = 1;
  private waiting = new Map<number, { resolve: (v: Obj) => void; reject: (e: Error) => void }>();
  private lives = new Map<string, { live: Live; turnId: string; items: Map<string, Obj> }>();
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(opts: CaptainOptions) {
    this.opts = opts;
  }

  available(): boolean {
    return fs.existsSync(this.opts.codexJs);
  }

  private write(o: Obj): void {
    if (this.child?.stdin.writable) this.child.stdin.write(`${JSON.stringify(o)}\n`);
  }

  private request(method: string, params: Obj, timeoutMs = 30_000): Promise<Obj> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(t('Codex 没有回应', 'Codex did not respond')));
      }, timeoutMs);
      timer.unref();
      this.waiting.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.write({ id, method, params });
    });
  }

  private async call(method: string, params: Obj): Promise<Obj> {
    await this.ensure();
    this.touch();
    return this.request(method, params);
  }

  /** 没活的时候不占着一个后台进程 */
  private touch(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => (this.lives.size ? this.touch() : this.child?.stdin.end()), CODEX_IDLE_MS);
    this.idleTimer.unref();
  }

  private ensure(): Promise<void> {
    if (this.child && this.child.exitCode === null && this.starting) return this.starting;
    const child = spawn(process.execPath, [this.opts.codexJs, 'app-server'], {
      env: this.opts.env ?? childEnv(),
      windowsHide: true,
      stdio: 'pipe',
    });
    this.child = child;
    child.stderr.resume();
    child.stdin.on('error', () => {});
    const gone = (why: string) => {
      if (this.child !== child) return;
      this.child = null;
      this.starting = null;
      for (const w of this.waiting.values()) w.reject(new Error(why));
      this.waiting.clear();
      for (const { live } of this.lives.values()) live.finish(why);
      this.lives.clear();
    };
    child.on('error', (err) => gone(err.message));
    child.on('exit', () => gone(t('Codex 已退出', 'Codex has exited')));
    onLines(child, (msg) => this.receive(msg));
    this.starting = this.request('initialize', { clientInfo: { name: 'agentun', title: 'Agentun', version: '1.0.0' } }).then(() =>
      this.write({ method: 'initialized' })
    );
    return this.starting;
  }

  private receive(msg: Obj): void {
    if (typeof msg.method !== 'string') {
      const w = this.waiting.get(Number(msg.id));
      this.waiting.delete(Number(msg.id));
      if (isObj(msg.error)) w?.reject(new Error(String(msg.error.message ?? 'Codex error')));
      else w?.resolve(isObj(msg.result) ? msg.result : {});
      return;
    }
    const params = isObj(msg.params) ? msg.params : {};
    const entry = this.lives.get(String(params.threadId ?? ''));
    if (msg.id !== undefined) {
      void this.serverRequest(msg, params, entry);
      return;
    }
    if (!entry) return;
    const item = isObj(params.item) ? params.item : null;
    if (item) entry.items.set(String(item.id), item);
    // 命令在开始时就显示，文字等写完再显示
    if (item && ((msg.method === 'item/started') === (item.type === 'commandExecution' || item.type === 'fileChange'))) {
      const m = codexItem(item);
      if (m && m.role !== 'user') entry.live.add(m.role, m.text);
    }
    if (msg.method === 'turn/started' && isObj(params.turn)) entry.turnId = String(params.turn.id);
    if (msg.method === 'turn/completed' && isObj(params.turn)) {
      this.lives.delete(String(params.threadId));
      const err = isObj(params.turn.error) ? String(params.turn.error.message ?? '') : '';
      entry.live.finish(params.turn.status === 'failed' ? clip(err || t('这一轮失败了', 'The turn failed'), 400) : null);
    }
  }

  private async serverRequest(msg: Obj, params: Obj, entry: { live: Live; items: Map<string, Obj> } | undefined): Promise<void> {
    const command = msg.method === 'item/commandExecution/requestApproval';
    const file = msg.method === 'item/fileChange/requestApproval';
    if (!entry || (!command && !file)) {
      if (command || file) this.write({ id: msg.id, result: { decision: 'decline' } });
      else this.write({ id: msg.id, error: { code: -32601, message: 'Not supported from the phone' } });
      return;
    }
    const item = entry.items.get(String(params.itemId));
    const reason = typeof params.reason === 'string' && params.reason ? `\n${params.reason}` : '';
    const detail = command ? String(params.command ?? item?.command ?? '') : changeList(item?.changes, true);
    const { allow } = await entry.live.ask(
      command ? t('运行命令', 'Run command') : t('修改文件', 'Edit files'),
      clip(detail + reason, 2000) || String(params.grantRoot ?? '-'),
      this.opts.approvalTimeoutMs
    );
    this.write({ id: msg.id, result: { decision: allow ? 'accept' : 'decline' } });
  }

  async list(limit: number): Promise<Conversation[]> {
    const res = await this.call('thread/list', { limit, sortKey: 'updated_at' });
    return (Array.isArray(res.data) ? res.data.filter(isObj) : []).map((th) => ({
      id: String(th.id),
      title: clip(String(th.name || th.preview || t('新对话', 'New chat')).replace(/\s+/g, ' '), 60),
      project: baseName(String(th.cwd ?? '')),
      cwd: String(th.cwd ?? ''),
      updatedAt: Number(th.updatedAt) ? new Date(Number(th.updatedAt) * 1000).toISOString() : null,
      running: false,
    }));
  }

  async transcript(id: string): Promise<ChatMessage[]> {
    const res = await this.call('thread/read', { threadId: id, includeTurns: true });
    const turns = isObj(res.thread) && Array.isArray(res.thread.turns) ? res.thread.turns.filter(isObj) : [];
    return turns
      .flatMap((turn) => (Array.isArray(turn.items) ? turn.items.filter(isObj) : []))
      .map(codexItem)
      .filter((m): m is ChatMessage => m !== null)
      .slice(-MAX_HISTORY);
  }

  async start(live: Live, text: string): Promise<void> {
    // untrusted：除了公认安全的只读命令，其余都要批准；不继承用户在电脑上设的“全部放行”
    const policy = { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write' };
    if (live.id) {
      await this.call('thread/resume', { threadId: live.id, cwd: live.cwd, ...policy });
    } else {
      const res = await this.call('thread/start', { cwd: live.cwd, ...policy, developerInstructions: this.opts.helpers?.() || null });
      live.id = String((res.thread as Obj).id);
    }
    this.lives.set(live.id, { live, turnId: '', items: new Map() });
    try {
      await this.call('turn/start', { threadId: live.id, input: [{ type: 'text', text }] });
    } catch (err) {
      this.lives.delete(live.id);
      throw err;
    }
  }

  stop(live: Live): void {
    const entry = this.lives.get(live.id);
    if (!entry) return live.finish();
    void this.call('turn/interrupt', { threadId: live.id, turnId: entry.turnId }).catch(() => {});
    setTimeout(() => {
      if (!live.running) return;
      this.lives.delete(live.id);
      live.finish();
    }, 5000).unref();
  }

  dispose(): void {
    this.child?.kill();
  }
}

// ---------- 对外 ----------

export class CaptainHub {
  private drivers: Record<CaptainHost, ClaudeDriver | CodexDriver>;
  private lives = new Map<string, Live>();
  private onChange: (view: ChatView) => void;
  /** 在这几个软件里用过的项目目录。手机只能从这里面选，不能指定任意路径 */
  private folders = new Set<string>();

  constructor(opts: CaptainOptions, onChange: (view: ChatView) => void) {
    this.drivers = { 'claude-code': new ClaudeDriver(opts), codex: new CodexDriver(opts) };
    this.onChange = onChange;
  }

  status(): Record<CaptainHost, { available: boolean }> {
    return {
      'claude-code': { available: this.drivers['claude-code'].available() },
      codex: { available: this.drivers.codex.available() },
    };
  }

  private key(host: CaptainHost, id: string): string {
    return `${host}:${id}`;
  }

  async list(host: CaptainHost, limit = 20): Promise<Conversation[]> {
    const convs = await this.drivers[host].list(limit);
    for (const c of convs) if (c.cwd) this.folders.add(c.cwd);
    return convs.map((c) => ({ ...c, running: this.lives.get(this.key(host, c.id))?.running ?? false }));
  }

  /** 可以开始新对话的项目：先列这个软件用过的，再补上另一个软件用过的 */
  async projects(host: CaptainHost): Promise<{ cwd: string; name: string }[]> {
    const hosts = [host, ...CAPTAIN_HOSTS.filter((h) => h !== host)];
    const found = new Set<string>();
    for (const h of hosts) {
      if (!this.drivers[h].available()) continue;
      const convs = await this.list(h).catch(() => []); // 一个软件读不到，不影响另一个
      for (const c of convs) if (c.cwd && fs.existsSync(c.cwd)) found.add(c.cwd);
    }
    return [...found].slice(0, 8).map((cwd) => ({ cwd, name: baseName(cwd) }));
  }

  async open(host: CaptainHost, id: string): Promise<ChatView> {
    const live = this.lives.get(this.key(host, id));
    if (live?.running) return live.view();
    return {
      host,
      conversationId: id,
      requestId: null,
      messages: await this.drivers[host].transcript(id),
      live: [],
      running: false,
      approvals: [],
      error: live?.error ?? null,
    };
  }

  async send(host: CaptainHost, req: { conversationId?: string; cwd?: string; text: string; requestId?: string | null }): Promise<ChatView> {
    const driver = this.drivers[host];
    if (!driver.available()) {
      throw new Error(host === 'codex' ? t('电脑上没找到 Codex', 'Codex was not found on your computer') : t('电脑上没找到 Claude Code', 'Claude Code was not found on your computer'));
    }
    const text = req.text.trim();
    if (!text) throw new Error(t('内容是空的', 'The message is empty'));
    const id = req.conversationId ?? '';
    if (id && this.lives.get(this.key(host, id))?.running) {
      throw new Error(t('它还在忙上一件事，等它做完或先点停止', 'It is still busy. Wait for it to finish or tap Stop first'));
    }

    const convs = await this.list(host, 40);
    const conv = id ? convs.find((c) => c.id === id) : undefined;
    if (id && !conv) throw new Error(t('找不到这段对话', 'This chat was not found'));
    const cwd = conv?.cwd ?? (req.cwd && this.folders.has(req.cwd) ? req.cwd : convs[0]?.cwd ?? (await this.projects(host))[0]?.cwd);
    if (!cwd) throw new Error(t('先在电脑上用它打开过一个项目，手机才知道在哪干活', 'Open a project with it on your computer once, so it knows where to work'));
    if (!fs.existsSync(cwd)) throw new Error(t(`项目目录不在了：${cwd}`, `The project folder is gone: ${cwd}`));

    const history = id ? await driver.transcript(id) : [];
    const live = new Live(host, id, req.requestId ?? null, cwd, history, (l) => l.id && this.onChange(l.view()));
    live.live.push({ role: 'user', text: clip(text), timestamp: new Date().toISOString() });
    if (id) this.lives.set(this.key(host, id), live);
    try {
      await driver.start(live, text);
    } catch (err) {
      live.finish(err instanceof Error ? err.message : String(err));
      throw err;
    }
    this.lives.set(this.key(host, live.id), live);
    if (this.lives.size > 30) {
      const old = [...this.lives].find(([, l]) => !l.running);
      if (old) this.lives.delete(old[0]);
    }
    return live.view();
  }

  /** 批准只能用一次；过期或已处理的返回 false */
  answer(approvalId: string, allow: boolean): boolean {
    for (const live of this.lives.values()) {
      const a = live.approvals.get(approvalId);
      if (!a) continue;
      a.resolve(allow, false);
      return true;
    }
    return false;
  }

  stop(host: CaptainHost, id: string): void {
    const live = this.lives.get(this.key(host, id));
    if (live?.running) this.drivers[host].stop(live);
  }

  /** 当前忙着的对话，用来更新角色状态 */
  active(host: CaptainHost): { project: string; waiting: Approval | null } | null {
    const running = [...this.lives.values()].filter((l) => l.host === host && l.running);
    if (!running.length) return null;
    const waiting = running.find((l) => l.approvals.size);
    const top = waiting ?? running[0];
    return { project: baseName(top.cwd), waiting: waiting ? [...waiting.approvals.values()][0].info : null };
  }

  dispose(): void {
    for (const d of Object.values(this.drivers)) d.dispose();
  }
}
