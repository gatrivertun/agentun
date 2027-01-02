// IDE Hook → desktop-agent 轻量桥接。任何失败都静默并以 0 退出，绝不阻断 IDE。
// 用法: node notify-hook.mjs --workbench cursor|vscode|windsurf|kiro|cline|workbuddy|antigravity|claude-code|codex
//       [--event agentStop]  stdin 不带事件名时由配置指明（Kiro IDE、Cline 包装脚本）
//       [--kind done]        直接指定类型，用于手动测试
// 不转发提示词或回复正文，只发送事件类型、会话 ID 和项目目录名。
// Trae 暂不支持：尚未核实其是否提供可用的生命周期 Hook。
import http from 'node:http';

const STDIN_TIMEOUT_MS = 500;
const HARD_TIMEOUT_MS = 1500;

const exit = () => process.exit(0);
process.on('uncaughtException', exit);
process.on('unhandledRejection', exit);
setTimeout(exit, HARD_TIMEOUT_MS);

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    const chunks = [];
    const finish = () => resolve(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
    setTimeout(finish, STDIN_TIMEOUT_MS);
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', finish);
    process.stdin.on('error', finish);
  });
}

function detectKind(eventName, input) {
  switch (eventName.toLowerCase()) {
    case 'beforesubmitprompt':
    case 'userpromptsubmit':
    case 'pre_user_prompt': // Windsurf
    case 'promptsubmit': // Kiro IDE
    case 'taskstart': // Cline
    case 'taskresume':
      return 'working';
    case 'post_cascade_response': // Windsurf
    case 'agentstop': // Kiro IDE
    case 'taskcomplete': // Cline
      return 'done';
    case 'posttooluse': // WorkBuddy：批准后继续干活
      return 'working';
    case 'permissionrequest': // WorkBuddy
      return 'waiting_approval';
    case 'taskcancel': // Cline
      return 'stopped';
    case 'stop':
      if (input.status === 'aborted') return 'stopped';
      if (input.status === 'error') return 'error';
      return 'done';
    default:
      return undefined;
  }
}

const SUMMARIES = {
  working: '开始处理新任务',
  done: '本轮任务已完成',
  stopped: '任务已手动中止',
  error: '任务异常结束',
  waiting_approval: '等待你确认操作',
  quota_exhausted: '额度已达上限',
};

const raw = await readStdin();
let input = {};
try {
  input = JSON.parse(raw) ?? {};
} catch {
  // 没有有效 stdin 时，仍允许用 --kind 手动触发
}

const workbenchId = arg('workbench');

// 明确放行。Cline 用 cancel 字段；Kiro 会把 stdout 加进对话上下文、Windsurf 不读取 stdout，所以都不输出
if (workbenchId === 'cline') process.stdout.write('{"cancel":false}\n');
else if (workbenchId !== 'kiro' && workbenchId !== 'windsurf') process.stdout.write('{"continue":true}\n');

// 依次为 Cursor·Kiro CLI / VS Code / Windsurf / Cline 的字段名
const eventName = String(
  input.hook_event_name ?? input.hookEventName ?? input.agent_action_name ?? input.hookName ?? arg('event') ?? ''
);
const kind = arg('kind') ?? detectKind(eventName, input);
if (!workbenchId || !kind) {
  process.exitCode = 0;
  setImmediate(exit);
} else {
  const sessionId = String(
    input.conversation_id ?? input.session_id ?? input.sessionId ?? input.trajectory_id ?? input.taskId ?? ''
  );
  // Cline 的时间戳是毫秒数字符串
  const ts = input.timestamp ?? Date.now();
  const parsedAt = new Date(/^\d+$/.test(String(ts)) ? Number(ts) : ts);
  const occurredAt = (Number.isNaN(parsedAt.getTime()) ? new Date() : parsedAt).toISOString();
  // Windsurf / Kiro IDE 的输入不带目录，假定 Hook 在工作区根目录运行
  const fallbackRoot = workbenchId === 'windsurf' || workbenchId === 'kiro' ? process.cwd() : '';
  const root = String(input.workspace_roots?.[0] ?? input.workspaceRoots?.[0] ?? input.cwd ?? fallbackRoot);
  const body = JSON.stringify({
    // 有轮次 ID 时重复触发可去重；否则以事件时间区分每一轮
    eventId: [workbenchId, sessionId, input.generation_id ?? input.execution_id ?? occurredAt, kind].join(':'),
    workbenchId,
    sessionId,
    kind,
    project: root.split(/[\\/]/).filter(Boolean).pop() ?? '',
    summary: SUMMARIES[kind] ?? '',
    occurredAt,
    source: `${workbenchId}-hook${eventName ? `:${eventName}` : ''}`,
  });
  const req = http.request(
    {
      host: '127.0.0.1',
      port: Number(process.env.TUNSAGENT_HOOK_PORT) || 43120,
      path: '/hook',
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    },
    (res) => {
      res.resume();
      res.on('end', exit);
    }
  );
  req.on('error', exit);
  req.end(body);
}
