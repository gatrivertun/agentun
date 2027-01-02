import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HookEventStore, parseHookEvent, startHookServer, toAgentEvent, type HookEvent } from './hookEvents.ts';
import type { AgentId, AgentSnapshot, AgentStatus } from './logScanner.ts';

const NOW = Date.parse('2026-01-01T12:00:00Z');
const BRIDGE = fileURLToPath(new URL('../hooks/notify-hook.mjs', import.meta.url));
const INSTALLER = fileURLToPath(new URL('../hooks/install-hooks.ps1', import.meta.url));
const WINDOWS_ONLY = { skip: process.platform !== 'win32' };

function event(over: Partial<HookEvent> = {}): HookEvent {
  return parseHookEvent(
    {
      eventId: 'e1',
      workbenchId: 'cursor',
      sessionId: 's1',
      kind: 'done',
      project: 'demo',
      summary: 'ok',
      occurredAt: new Date(NOW).toISOString(),
      source: 'test',
      ...over,
    },
    NOW
  )!;
}

function agents(status: AgentStatus, updatedAt: number): Record<AgentId, AgentSnapshot> {
  const snap = (id: AgentId): AgentSnapshot => ({
    id,
    name: id,
    status,
    summary: '',
    project: '-',
    updatedAt: new Date(updatedAt).toISOString(),
    confidence: 'low',
    evidence: 'log',
  });
  return { gemini: snap('gemini'), claude: snap('claude'), gpt: snap('gpt'), deepseek: snap('deepseek') };
}

interface RunResult {
  code: number | null;
  out: string;
}

function run(command: string, args: string[], input = '', port = 1, cwd?: string): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env: { ...process.env, TUNSAGENT_HOOK_PORT: String(port) } });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

function runBridge(port: number, input: string, workbench = 'cursor', extra: string[] = [], cwd?: string): Promise<RunResult> {
  return run(process.execPath, [BRIDGE, '--workbench', workbench, ...extra], input, port, cwd);
}

const POWERSHELL = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];

function runInstaller(...args: string[]): Promise<RunResult> {
  return run('powershell.exe', [...POWERSHELL, INSTALLER, ...args]);
}

async function withServer(fn: (port: number, received: HookEvent[]) => Promise<void>): Promise<void> {
  const received: HookEvent[] = [];
  const server = startHookServer(new HookEventStore(), (ev) => received.push(ev), 0);
  await once(server, 'listening');
  try {
    await fn((server.address() as AddressInfo).port, received);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  // 目录名含中文和空格，覆盖 PowerShell 5.1 的编码与引号问题
  const dir = mkdtempSync(path.join(tmpdir(), 'tunsagent 测试-'));
  try {
    await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('rejects malformed events and clamps future timestamps', () => {
  assert.equal(parseHookEvent(null), null);
  assert.equal(parseHookEvent({ eventId: 'x', workbenchId: 'toString', kind: 'done' }), null);
  assert.equal(parseHookEvent({ eventId: 'x', workbenchId: 'cursor', kind: 'nope' }), null);
  assert.equal(event({ occurredAt: '2099-01-01T00:00:00Z' }).occurredAt, new Date(NOW).toISOString());
});

test('deduplicates by eventId and ignores out-of-order state', () => {
  const store = new HookEventStore();
  assert.equal(store.accept(event()), true);
  assert.equal(store.accept(event()), false);
  store.accept(event({ eventId: 'old', kind: 'working', occurredAt: new Date(NOW - 1000).toISOString() }));
  const a = agents('sleeping', NOW - 3_600_000);
  store.overlay(a, NOW);
  assert.equal(a.gemini.status, 'done');
  assert.equal(a.claude.status, 'sleeping');
});

test('overlay yields to newer logs, a running Antigravity, and expiry', () => {
  const store = new HookEventStore();
  store.accept(event());
  const newer = agents('sleeping', NOW + 10_000);
  store.overlay(newer, NOW + 10_000);
  assert.equal(newer.gemini.status, 'sleeping');
  const running = agents('working', NOW - 60_000);
  store.overlay(running, NOW);
  assert.equal(running.gemini.evidence, 'log');
  const expired = agents('sleeping', NOW - 60_000);
  store.overlay(expired, NOW + 16 * 60_000);
  assert.equal(expired.gemini.status, 'sleeping');
});

test('only notable kinds become agent_event', () => {
  assert.equal(toAgentEvent(event({ kind: 'working' })), null);
  assert.equal(toAgentEvent(event({ kind: 'stopped' })), null);
  const msg = toAgentEvent(event())!;
  assert.equal(msg.type, 'agent_event');
  assert.equal(msg.eventId, 'e1');
});

test('bridge delivers once, server rejects browser requests, offline never fails', async () => {
  const received: HookEvent[] = [];
  const server = startHookServer(new HookEventStore(), (ev) => received.push(ev), 0);
  await once(server, 'listening');
  const port = (server.address() as AddressInfo).port;
  const payload = JSON.stringify({
    hook_event_name: 'stop',
    conversation_id: 'c1',
    generation_id: 'g1',
    status: 'completed',
    workspace_roots: ['/d:/项目/演示'],
  });
  try {
    for (let i = 0; i < 2; i++) {
      const r = await runBridge(port, payload);
      assert.equal(r.code, 0);
      assert.deepEqual(JSON.parse(r.out), { continue: true });
    }
    assert.equal(received.length, 1);
    assert.equal(received[0].kind, 'done');
    assert.equal(received[0].project, '演示');

    await runBridge(
      port,
      JSON.stringify({ hookEventName: 'UserPromptSubmit', sessionId: 'v1', cwd: 'D:\\work\\app', timestamp: new Date().toISOString() }),
      'vscode'
    );
    assert.equal(received[1].kind, 'working');
    assert.equal(received[1].sessionId, 'v1');
    assert.equal(received[1].project, 'app');

    const res = await fetch(`http://127.0.0.1:${port}/hook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify(event({ eventId: 'evil' })),
    });
    assert.equal(res.status, 403);
    assert.equal(received.length, 2);
  } finally {
    await new Promise((r) => server.close(r));
  }
  assert.equal((await runBridge(port, payload)).code, 0);
  assert.equal((await runBridge(port, 'not json')).code, 0);
});

test('same-kind events without a turn id are deduplicated only within a short window', () => {
  const store = new HookEventStore();
  const at = (ms: number) => new Date(NOW - 60_000 + ms).toISOString();
  const kiro = (eventId: string, ms: number, over: Partial<HookEvent> = {}) =>
    store.accept(event({ eventId, workbenchId: 'kiro', occurredAt: at(ms), ...over }));
  assert.equal(kiro('a', 0), true);
  assert.equal(kiro('b', 1_000), false);
  assert.equal(kiro('c', 1_000, { sessionId: 's2' }), true);
  assert.equal(kiro('d', 1_500, { kind: 'working' }), true);
  assert.equal(kiro('e', 2_000), true); // 中间开过工，是新的一轮
  assert.equal(kiro('f', 10_000), true);
});

// 以下载荷按已知字段格式模拟，并非从真实 IDE 抓取
test('Windsurf payloads: parsed, deduplicated by execution_id, prompt not forwarded', async () => {
  await withTempDir((dir) =>
    withServer(async (port, received) => {
      const payload = (action: string, execution: string, info: object) =>
        JSON.stringify({
          agent_action_name: action,
          trajectory_id: 't1',
          execution_id: execution,
          timestamp: new Date().toISOString(),
          tool_info: info,
        });
      const start = await runBridge(port, payload('pre_user_prompt', 'x1', { user_prompt: 'SECRET' }), 'windsurf', [], dir);
      assert.deepEqual(start, { code: 0, out: '' });
      await runBridge(port, payload('post_cascade_response', 'x1', { response: 'SECRET' }), 'windsurf', [], dir);
      await runBridge(port, payload('post_cascade_response', 'x1', { response: 'SECRET' }), 'windsurf', [], dir);
      assert.deepEqual(received.map((e) => e.kind), ['working', 'done']);
      assert.equal(received[1].eventId, 'windsurf:t1:x1:done');
      assert.equal(received[1].project, path.basename(dir));
      assert.ok(!JSON.stringify(received).includes('SECRET'));
      assert.equal(toAgentEvent(received[1])!.title, '✨ Windsurf 任务完成！');
    })
  );
});

test('Kiro payloads: CLI stdin and IDE --event both work, stdout stays empty', async () => {
  await withTempDir((dir) =>
    withServer(async (port, received) => {
      const cli = (name: string) => JSON.stringify({ hook_event_name: name, cwd: 'D:\\work\\kiro-app', session_id: 'k1', prompt: 'SECRET' });
      assert.deepEqual(await runBridge(port, cli('userPromptSubmit'), 'kiro'), { code: 0, out: '' });
      await runBridge(port, cli('stop'), 'kiro');
      await runBridge(port, cli('stop'), 'kiro');
      assert.deepEqual(received.map((e) => [e.kind, e.project]), [['working', 'kiro-app'], ['done', 'kiro-app']]);
      assert.ok(!JSON.stringify(received).includes('SECRET'));

      await runBridge(port, '', 'kiro', ['--event', 'promptSubmit'], dir);
      await runBridge(port, '', 'kiro', ['--event', 'agentStop'], dir);
      assert.deepEqual(received.slice(2).map((e) => [e.kind, e.project]), [
        ['working', path.basename(dir)],
        ['done', path.basename(dir)],
      ]);
    })
  );
});

test('Cline payloads: string timestamps, workspaceRoots, cancel output and duplicates', async () => {
  await withServer(async (port, received) => {
    const now = Date.now();
    const payload = (hookName: string, offset: number) =>
      JSON.stringify({ clineVersion: '3.x', hookName, timestamp: String(now + offset), taskId: 'c1', workspaceRoots: ['D:\\work\\演示'] });
    const start = await runBridge(port, payload('TaskStart', -3000), 'cline');
    assert.equal(start.code, 0);
    assert.deepEqual(JSON.parse(start.out), { cancel: false });
    await runBridge(port, payload('TaskComplete', -2000), 'cline');
    await runBridge(port, payload('TaskComplete', -2000), 'cline');
    await runBridge(port, payload('TaskCancel', -1000), 'cline');
    assert.deepEqual(received.map((e) => e.kind), ['working', 'done', 'stopped']);
    assert.equal(received[1].project, '演示');
    assert.equal(received[1].occurredAt, new Date(now - 2000).toISOString());
    assert.equal(toAgentEvent(received[2]), null);
  });
});

test('WorkBuddy payloads: approval shows as waiting until the next tool runs', async () => {
  await withTempDir((dir) =>
    withServer(async (port, received) => {
      for (const name of ['UserPromptSubmit', 'PermissionRequest', 'PostToolUse', 'Stop']) {
        const payload = { hook_event_name: name, session_id: 's', cwd: 'C:\\me\\shop', prompt: 'SECRET', tool_input: { command: 'SECRET' } };
        await runBridge(port, JSON.stringify(payload), 'workbuddy', [], dir);
      }
      assert.deepEqual(received.map((e) => e.kind), ['working', 'waiting_approval', 'working', 'done']);
      assert.equal(received[0].project, 'shop');
      assert.ok(!JSON.stringify(received).includes('SECRET'));
      assert.equal(toAgentEvent(received[1])!.agentId, 'deepseek');
    })
  );
});

test('broken input never blocks Windsurf / Kiro / Cline and sends nothing', async () => {
  await withServer(async (port, received) => {
    for (const workbench of ['windsurf', 'kiro', 'cline']) {
      for (const input of ['', '{"hookName":"TaskComp', 'null', '[]', '42', '{"timestamp":{}}']) {
        const r = await runBridge(port, input, workbench);
        assert.equal(r.code, 0, `${workbench} ${input}`);
        assert.equal(r.out.trim(), workbench === 'cline' ? '{"cancel":false}' : '');
      }
    }
    assert.equal(received.length, 0);
  });
});

test('installer: WhatIf, merge, backup, idempotence and uninstall keep user hooks', WINDOWS_ONLY, async () => {
  await withTempDir(async (dir) => {
    const cases = [
      ['Cursor', 'CursorFile', 'stop'],
      ['VSCode', 'VSCodeFile', 'Stop'],
      ['Windsurf', 'WindsurfFile', 'post_cascade_response'],
      ['WorkBuddy', 'WorkBuddyFile', 'Stop'],
    ];
    for (const [target, param, sharedEvent] of cases) {
      const sub = path.join(dir, target);
      mkdirSync(sub);
      const file = path.join(sub, 'hooks.json');
      const install = (...extra: string[]) => runInstaller('-Target', target, `-${param}`, file, ...extra);
      const read = () => JSON.parse(readFileSync(file, 'utf8'));
      const mine = target === 'WorkBuddy' ? { hooks: [{ type: 'command', command: 'mine' }] } : { command: 'mine' };
      const original = { custom: '保留', hooks: { [sharedEvent]: [mine], userOnly: [mine] } };
      const text = JSON.stringify(original);
      writeFileSync(file, text);

      assert.equal((await install('-WhatIf')).code, 0);
      assert.equal(readFileSync(file, 'utf8'), text);
      assert.deepEqual(readdirSync(sub), ['hooks.json']);

      const r = await install();
      assert.equal(r.code, 0, r.out);
      const merged = read();
      assert.equal(merged.custom, '保留');
      assert.ok(JSON.stringify(merged).includes('notify-hook.mjs'));
      assert.ok(!JSON.stringify(merged).includes('__NOTIFY_HOOK__'));
      const backup = readdirSync(sub).find((f) => f.includes('.bak-'))!;
      assert.equal(readFileSync(path.join(sub, backup), 'utf8'), text);

      const installed = readFileSync(file, 'utf8');
      assert.equal((await install()).code, 0);
      assert.equal(readFileSync(file, 'utf8'), installed);

      assert.equal((await install('-Uninstall')).code, 0);
      const { version: _version, ...rest } = read(); // Cursor 模板会补 version，属于无害保留
      assert.deepEqual(rest, original);

      writeFileSync(file, '{ broken');
      assert.equal((await install()).code, 1);
      assert.equal(readFileSync(file, 'utf8'), '{ broken');

      rmSync(file);
      assert.equal((await install()).code, 0);
      assert.equal((await install('-Uninstall')).code, 0);
      assert.ok(!readdirSync(sub).includes('hooks.json'));
    }
  });
});

test('installer: Kiro workspace / agent files and runnable Cline scripts', WINDOWS_ONLY, async () => {
  await withTempDir(async (dir) => {
    const agentFile = path.join(dir, 'agent.json');
    const agent = { name: 'demo', hooks: { stop: [{ command: 'mine' }] } };
    writeFileSync(agentFile, JSON.stringify(agent));
    const kiro = (...extra: string[]) =>
      runInstaller('-Target', 'Kiro', '-KiroWorkspace', dir, '-KiroAgentFile', agentFile, ...extra);
    const r = await kiro();
    assert.equal(r.code, 0, r.out);
    const kiroDir = path.join(dir, '.kiro', 'hooks');
    assert.deepEqual(readdirSync(kiroDir).sort(), ['tunsagent-prompt.kiro.hook', 'tunsagent-stop.kiro.hook']);
    const hook = JSON.parse(readFileSync(path.join(kiroDir, 'tunsagent-stop.kiro.hook'), 'utf8'));
    assert.equal(hook.when.type, 'agentStop');
    assert.equal(JSON.parse(readFileSync(agentFile, 'utf8')).hooks.stop.length, 2);
    assert.equal((await kiro('-Uninstall')).code, 0);
    assert.deepEqual(JSON.parse(readFileSync(agentFile, 'utf8')), agent);
    assert.ok(readdirSync(kiroDir).every((f) => f.includes('.bak-')));

    const clineDir = path.join(dir, 'Cline');
    mkdirSync(clineDir);
    writeFileSync(path.join(clineDir, 'TaskCancel.ps1'), '# mine');
    const cline = (...extra: string[]) => runInstaller('-Target', 'Cline', '-ClineHooksDir', clineDir, ...extra);
    assert.equal((await cline()).code, 1); // 已有用户脚本时报告失败，但其余事件照装
    assert.equal(readFileSync(path.join(clineDir, 'TaskCancel.ps1'), 'utf8'), '# mine');
    await withServer(async (port, received) => {
      const input = JSON.stringify({ hookName: 'TaskComplete', taskId: 'c9', workspaceRoots: ['D:\\work\\演示'] });
      const ran = await run('powershell.exe', [...POWERSHELL, path.join(clineDir, 'TaskComplete.ps1')], input, port);
      assert.equal(ran.code, 0);
      assert.deepEqual(JSON.parse(ran.out), { cancel: false });
      assert.deepEqual(received.map((e) => [e.kind, e.project]), [['done', '演示']]);
    });
    assert.equal((await cline('-Uninstall')).code, 0);
    assert.deepEqual(readdirSync(clineDir).filter((f) => f.endsWith('.ps1')), ['TaskCancel.ps1']);
  });
});
