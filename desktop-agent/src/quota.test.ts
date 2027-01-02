import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AgentId, AgentSnapshot, AgentStatus } from './logScanner.ts';
import {
  QuotaWatcher,
  applyQuota,
  parseAgyUsage,
  parseClaudeUsage,
  queryClaude,
  queryCodexAppServer,
  readCodexQuotaFromLogs,
  type AgentQuota,
} from './quota.ts';

const NOW = Date.parse('2027-01-01T20:00:00Z');
const at = (min: number) => new Date(NOW + min * 60_000).toISOString();
const NAMES = { gemini: 'Gemini', claude: 'Claude', gpt: 'GPT', deepseek: 'DeepSeek' };
const quota = (five: number, resetMin = 60, weekly = 10): AgentQuota => ({
  capturedAt: at(0),
  windows: [
    { key: 'five_hour', usedPercent: five, resetsAt: at(resetMin), windowMinutes: 300 },
    { key: 'weekly', usedPercent: weekly, resetsAt: at(5000), windowMinutes: 10080 },
  ],
});

// 结构取自 Claude Code 2.1.358 的真实输出
const claudeOutput = (numTurns = 0) =>
  [
    { type: 'system', subtype: 'init' },
    {
      type: 'assistant',
      timestamp: '2027-01-01T20:01:46.969Z',
      usage_report: {
        rate_limits: {
          limits: [
            { kind: 'session', group: 'session', percent: 30, resets_at: '2027-01-01T21:40:00+00:00' },
            { kind: 'weekly_all', group: 'weekly', percent: 32, resets_at: '2027-01-04T01:00:00+00:00' },
            { kind: 'weekly_model', group: 'weekly', percent: 99, resets_at: '2027-01-04T01:00:00+00:00' },
          ],
        },
      },
    },
    { type: 'result', num_turns: numTurns, total_cost_usd: 0 },
  ]
    .map((e) => JSON.stringify(e))
    .join('\n');

test('parses Claude /usage and flags accidental prompts', () => {
  const { quota: q, spentTokens } = parseClaudeUsage(claudeOutput());
  assert.equal(spentTokens, false);
  assert.deepEqual(q!.windows.map((w) => [w.key, w.usedPercent, w.resetsAt]), [
    ['five_hour', 30, '2027-01-01T21:40:00.000Z'],
    ['weekly', 32, '2027-01-04T01:00:00.000Z'],
  ]);
  assert.equal(parseClaudeUsage(claudeOutput(1)).spentTokens, true);
  assert.equal(parseClaudeUsage('not json\n{"type":"assistant"}').quota, null);
});

test('parses agy usage as used percent and ignores third-party models', () => {
  const bucket = (id: string, window: string, remaining_fraction: number, reset_time?: string) => ({ id, window, remaining_fraction, reset_time });
  // 结构取自 agy 1.6.7 的真实输出
  const out = JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          { name: 'Gemini Models', buckets: [bucket('gemini-weekly', 'weekly', 0.23170303, '2027-01-03T17:22:32Z'), bucket('gemini-5h', '5h', 0.843274, '2027-01-01T21:53:56Z')] },
          { name: 'Claude and GPT models', buckets: [bucket('3p-weekly', 'weekly', 1), bucket('3p-5h', '5h', 1)] },
        ],
      },
    },
  });
  assert.deepEqual(parseAgyUsage(out, at(0))!.windows.map((w) => [w.key, w.usedPercent, w.resetsAt]), [
    ['five_hour', 15.7, '2027-01-01T21:53:56.000Z'],
    ['weekly', 76.8, '2027-01-03T17:22:32.000Z'],
  ]);
  assert.equal(parseAgyUsage('Please sign in'), null);
  assert.equal(parseAgyUsage('{"status":"ERROR"}'), null);
});

test('reads the newest Codex limits and skips the empty premium record', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'codex-'));
  const line = (timestamp: string, rate_limits: object) =>
    JSON.stringify({ timestamp, type: 'event_msg', payload: { type: 'token_count', rate_limits } });
  try {
    const day = path.join(dir, '2027', '01', '01');
    mkdirSync(day, { recursive: true });
    const limits = (p: number) => ({
      limit_id: 'codex',
      primary: { used_percent: p, window_minutes: 300, resets_at: NOW / 1000 + 600 },
      secondary: { used_percent: 31, window_minutes: 10080, resets_at: NOW / 1000 + 9000 },
    });
    writeFileSync(path.join(day, 'a.jsonl'), line(at(-30), limits(55)) + '\n');
    writeFileSync(
      path.join(day, 'b.jsonl'),
      [line(at(-10), limits(100)), line(at(-9), { limit_id: 'premium', primary: null, secondary: null })].join('\n')
    );
    const q = readCodexQuotaFromLogs(dir)!;
    assert.equal(q.capturedAt, at(-10));
    assert.deepEqual(q.windows.map((w) => w.usedPercent), [100, 31]);
    assert.equal(readCodexQuotaFromLogs(path.join(dir, 'missing')), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('quota corrects the exhausted status both ways', () => {
  const agents = (status: AgentStatus) => {
    const snap = (id: AgentId): AgentSnapshot => ({
      id, name: id, status, summary: '', project: '-', updatedAt: at(-90), confidence: 'low', evidence: 'log',
    });
    return { gemini: snap('gemini'), claude: snap('claude'), gpt: snap('gpt'), deepseek: snap('deepseek') };
  };
  const blocked = agents('sleeping');
  applyQuota(blocked, { gpt: quota(100) }, NOW);
  assert.equal(blocked.gpt.status, 'quota_exhausted');
  assert.equal(blocked.claude.quota, undefined);

  const recovered = agents('quota_exhausted');
  applyQuota(recovered, { gpt: quota(100, -5) }, NOW);
  assert.equal(recovered.gpt.status, 'slacking');
  assert.deepEqual([recovered.gpt.quota!.windows[0].usedPercent, recovered.gpt.quota!.windows[0].resetsAt], [0, null]);

  const working = agents('working');
  applyQuota(working, { gpt: quota(100) }, NOW);
  assert.equal(working.gpt.status, 'working');
});

test('alerts once at 80% and once on recovery, never on first read', () => {
  const w = new QuotaWatcher();
  assert.equal(w.check({ claude: quota(85) }, NAMES, NOW).length, 0);
  const fresh = new QuotaWatcher();
  fresh.check({ claude: quota(50) }, NAMES, NOW);
  assert.match(fresh.check({ claude: quota(81) }, NAMES, NOW)[0].title, /Claude 5 小时额度已用 81%/);
  assert.equal(fresh.check({ claude: quota(90) }, NAMES, NOW).length, 0);
  assert.equal(fresh.check({ claude: quota(100) }, NAMES, NOW).length, 0);
  // 到点后不需要新数据也会提醒恢复
  const back = fresh.check({ claude: quota(100) }, NAMES, NOW + 61 * 60_000);
  assert.deepEqual(back.map((a) => a.title), ['⚡ Claude 5 小时额度已恢复']);
  assert.equal(fresh.check({ claude: quota(100) }, NAMES, NOW + 62 * 60_000).length, 0);
});

test('Codex app-server handshake, and missing programs fail quietly', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'codexjs-'));
  const js = path.join(dir, 'codex.mjs');
  writeFileSync(
    js,
    `import rl from 'node:readline';
     let ready = false;
     rl.createInterface({ input: process.stdin }).on('line', (l) => {
       const m = JSON.parse(l);
       if (m.method === 'initialize') console.log(JSON.stringify({ id: m.id, result: {} }));
       if (m.method === 'initialized') ready = true;
       if (m.method === 'account/rateLimits/read' && ready) console.log(JSON.stringify({ id: m.id, result: { rateLimits: {
         primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1798900000 },
         secondary: { usedPercent: 34, windowDurationMins: 10080, resetsAt: 1799370691 } } } }));
     });`
  );
  try {
    const q = await queryCodexAppServer(js);
    assert.deepEqual(q!.windows.map((w) => [w.key, w.usedPercent]), [['five_hour', 12], ['weekly', 34]]);
    assert.equal(await queryCodexAppServer(path.join(dir, 'nope.js')), null);
    assert.equal((await queryClaude(path.join(dir, 'nope.exe'))).quota, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
