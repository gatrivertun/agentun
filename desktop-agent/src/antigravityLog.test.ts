import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TurnWatcher, analyzeTurn, antigravitySnapshot, scanConversations, turnState } from './antigravityLog.ts';

// 事件结构取自真实 transcript.jsonl，正文为虚构
const T0 = Date.parse('2026-01-01T12:00:00Z');
const CONV = '11111111-2222-3333-4444-555555555555';
const SUB = '99999999-2222-3333-4444-555555555555';
const TASK = `${CONV}/task-7`;
const MIN = 60_000;

let step = 0;
const ev = (sec: number, type: string, over: Record<string, unknown> = {}) => ({
  step_index: step++,
  source: type === 'USER_INPUT' ? 'USER_EXPLICIT' : type === 'SYSTEM_MESSAGE' ? 'SYSTEM' : 'MODEL',
  type,
  status: 'DONE',
  created_at: new Date(T0 + sec * 1000).toISOString(),
  ...over,
});
const user = (s: number) => ev(s, 'USER_INPUT', { content: 'hi' });
const reply = (s: number) => ev(s, 'PLANNER_RESPONSE', { content: 'ok' });
const call = (s: number) => ev(s, 'PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command', args: {} }] });
const started = (s: number, desc = 'build') =>
  ev(s, 'GENERIC', {
    status: 'RUNNING',
    content: `Tool is running as a background task with task id: ${TASK}\nTask Description: ${desc}`,
  });
const message = (s: number, sender: string, content: string) =>
  ev(s, 'SYSTEM_MESSAGE', { content: `<SYSTEM_MESSAGE>\n[Message] sender=${sender} priority=X content=${content}` });

const stateAt = (events: ReturnType<typeof ev>[], sec: number) =>
  turnState(analyzeTurn(events), Date.parse(events.at(-1)!.created_at), T0 + sec * 1000);

test('a tool call or long silent tool is never done', () => {
  const events = [user(0), call(1)];
  assert.equal(stateAt(events, 5), 'working');
  assert.equal(stateAt(events, 5 * 60), 'working');
  assert.equal(stateAt(events, 20 * 60), 'idle');
});

test('final reply is done only after settling', () => {
  const events = [user(0), reply(10)];
  assert.equal(stateAt(events, 15), 'working');
  assert.equal(stateAt(events, 26), 'done');
});

test('a reply while a background task runs is not the end of the turn', () => {
  const events = [user(0), call(1), started(2), reply(5)];
  assert.equal(stateAt(events, 10 * 60), 'working');
  events.push(message(600, TASK, 'Background command is still running after 600s'), reply(601));
  assert.equal(stateAt(events, 20 * 60), 'working');
  events.push(message(1300, TASK, `Task id "${TASK}" finished with result:`), reply(1305));
  assert.equal(stateAt(events, 1330), 'done');
});

test('cancelled or finished via manage_task, and abandoned tasks, release the turn', () => {
  const head = [user(0), call(1), started(2)];
  assert.equal(stateAt([...head, ev(3, 'GENERIC', { content: `Task "${TASK}" cancelled.` }), reply(4)], 30), 'done');
  assert.equal(stateAt([...head, ev(3, 'GENERIC', { content: `Task: ${TASK}\nStatus: DONE` }), reply(4)], 30), 'done');
  assert.equal(stateAt([...head, reply(4)], 61 * 60), 'done'); // 常驻 dev server
});

test('timers wait for their own duration; subagents wait for their message', () => {
  const timer = [user(0), call(1), started(2, 'Timer: 5m, Prompt: check'), reply(4)];
  assert.equal(stateAt(timer, 5 * 60), 'working');
  assert.equal(stateAt(timer, 7 * 60), 'done');
  const sub = [user(0), call(1), ev(2, 'GENERIC', { content: `Created the following subagent: {"conversationId": "${SUB}"}` }), reply(3)];
  assert.equal(stateAt(sub, 60), 'working');
  assert.equal(stateAt([...sub, message(90, SUB, 'result'), reply(95)], 120), 'done');
});

test('user cancel is idle, not done', () => {
  assert.equal(stateAt([user(0), ev(3, 'PLANNER_RESPONSE', { status: 'CANCELED' })], 60), 'idle');
});

test('scan ignores subagents and the watcher reports each turn once', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'agy-'));
  const write = (id: string, events: object[], sec: number) => {
    const logs = path.join(dir, 'brain', id, '.system_generated', 'logs');
    mkdirSync(logs, { recursive: true });
    const file = path.join(logs, 'transcript.jsonl');
    writeFileSync(file, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    utimesSync(file, new Date(T0 + sec * 1000), new Date(T0 + sec * 1000));
  };
  const scan = (sec: number) => scanConversations(dir, T0 + sec * 1000);
  try {
    const watcher = new TurnWatcher();
    const events = [user(0), reply(10)];
    write(CONV, events, 10);
    assert.deepEqual(watcher.finished(scan(60)), []); // 启动前已结束

    events.push(user(100), call(101), started(102), reply(103));
    write(CONV, events, 103);
    write(SUB, [message(104, CONV, 'go'), reply(110)], 110);
    assert.deepEqual(scan(150).map((c) => c.id), [CONV]);
    assert.deepEqual(watcher.finished(scan(150)), []);
    assert.equal(antigravitySnapshot(scan(150), T0 + 150_000).status, 'working');

    events.push(message(200, TASK, `Task id "${TASK}" finished with result:`), reply(205));
    write(CONV, events, 205);
    assert.equal(watcher.finished(scan(230)).length, 1);
    assert.equal(watcher.finished(scan(245)).length, 0);
    assert.equal(antigravitySnapshot(scan(245), T0 + 245_000).status, 'done');
    assert.equal(antigravitySnapshot(scan(30 * 60), T0 + 30 * MIN).status, 'sleeping');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
